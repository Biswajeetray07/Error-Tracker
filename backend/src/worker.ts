// The worker process. Takes jobs off the Redis queues:
//   events -> stored in MongoDB, grouped into issues (+ alert records)
//   logs   -> stored in MongoDB
//   alerts -> sent to the project's Discord / Slack webhook
//   ai     -> AI root-cause analysis of new issues
//   agent  -> fix agent work: building a connected repo's knowledge (12b), preparing fix previews (12c),
//             applying a fix: commit, GitHub Actions, pull request (12d)
// Run it next to the API: npm run worker
//
// You can run several workers at once (more terminals / containers); the
// unique indexes + transactions keep the results correct.
import { Queue, UnrecoverableError, Worker } from "bullmq";
import { Redis } from "ioredis";
import { analyzeIssue, markAiFailed, markAiPending } from "./ai/analyze.js";
import { PermanentAiError } from "./ai/errors.js";
import { buildKnowledge, markKnowledgeFailed } from "./agent/knowledge.js";
import { markFixFailed, prepareFix } from "./agent/preview.js";
import { markApplyFailed, startApply, watchFix } from "./agent/apply.js";
import { trackFixes } from "./agent/track.js";
import { aiConfig, config } from "./config.js";
import { assertReplicaSet, connectDB, disconnectDB } from "./db.js";
import {
  AGENT_JOB_OPTIONS,
  AGENT_QUEUE,
  AI_JOB_OPTIONS,
  AI_QUEUE,
  ALERTS_QUEUE,
  EVENTS_QUEUE,
  LOGS_QUEUE,
  agentJobId,
  aiJobId,
  alertJobId,
  type AgentJobData,
  type AiJobData,
  type AlertJobData,
  type EventJobData,
  type LogsJobData,
} from "./jobs.js";
import { AlertModel, FixModel, IssueModel } from "./models/index.js";
import { Batcher } from "./processing/batcher.js";
import { processEvents, type ProcessOutcome, type ProcessResult } from "./processing/process-events.js";
import { processLogs } from "./processing/process-logs.js";
import { deliverAlert, type DeliveryResult } from "./alerts/deliver.js";
import { LivePublisher } from "./live/publisher.js";

/** An alert still "pending" after this long is queued again by the sweeper. */
const SWEEP_AFTER_MS = 30_000;
/** How often the fix tracker looks at fixes with a pull request (merged? confirmed in production?) */
const TRACK_FIXES_MS = 60_000;

async function main() {
  await connectDB();
  await assertReplicaSet();

  // Workers wait on Redis with blocking commands, so BullMQ requires
  // maxRetriesPerRequest: null (keep retrying instead of failing the command).
  const connection = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null });

  // --- Live updates (Phase 17): tell open dashboards what changed ----------------
  const live = new LivePublisher(config.REDIS_URL);
  /** The AI and the fix agent's jobs know the issue or the fix: find the project (and issue) to notify */
  const notifyIssue = (issueId: string, kind: "ai") =>
    IssueModel.findById(issueId, { projectId: 1 })
      .lean()
      .then((issue) => issue && live.notify(issue.projectId.toString(), issueId, kind))
      .catch(() => {});
  const notifyFix = (fixId: string) =>
    FixModel.findById(fixId, { projectId: 1, issueId: 1 })
      .lean()
      .then((fix) => fix && live.notify(fix.projectId.toString(), fix.issueId.toString(), "fix"))
      .catch(() => {});

  // --- Events ----------------------------------------------------------------
  // Jobs are collected into batches and each batch is written in one MongoDB
  // transaction. Concurrency = batch size, so a full batch can fill up.
  const batcher = new Batcher<EventJobData, ProcessResult>(
    processEvents,
    config.WORKER_BATCH_SIZE,
    config.WORKER_BATCH_WAIT_MS,
  );
  const eventsWorker = new Worker<EventJobData, ProcessResult>(
    EVENTS_QUEUE,
    (job) => batcher.add(job.data),
    { connection, concurrency: config.WORKER_BATCH_SIZE },
  );

  // --- Logs ------------------------------------------------------------------
  // Each job is already a batch (up to 500 lines), stored with one insertMany.
  const logsWorker = new Worker<LogsJobData, number>(
    LOGS_QUEUE,
    (job) => processLogs(job.id!, job.data),
    { connection, concurrency: 5 },
  );

  // --- Alerts ----------------------------------------------------------------
  const alertsQueue = new Queue<AlertJobData>(ALERTS_QUEUE, {
    connection,
    defaultJobOptions: {
      // Webhook down? Retry after 2s, 4s, 8s, 16s.
      attempts: 5,
      backoff: { type: "exponential", delay: 2000 },
      removeOnComplete: { age: 3600 },
      removeOnFail: { age: 7 * 24 * 3600 },
    },
  });

  async function queueAlert(alertId: string) {
    // Same alert id -> same job id -> BullMQ ignores a second add.
    await alertsQueue.add("alert", { alertId }, { jobId: alertJobId(alertId) });
  }

  const alertsWorker = new Worker<AlertJobData, DeliveryResult>(
    ALERTS_QUEUE,
    (job) => deliverAlert(job.data.alertId),
    { connection, concurrency: 5 },
  );

  // --- AI root-cause analysis (Phase 11) ----------------------------------------
  // One at a time: free AI tiers allow only a few requests per minute.
  const aiQueue = new Queue<AiJobData>(AI_QUEUE, { connection, defaultJobOptions: AI_JOB_OPTIONS });
  const aiEnabled = aiConfig.summaries || aiConfig.embeddings;

  async function queueAi(issueId: string) {
    await markAiPending(issueId);
    // Wait 5 s: the logs of the crashing request are sent every 2 s and should be stored first
    await aiQueue.add("analyze", { issueId, reason: "new_issue" }, { jobId: aiJobId(issueId, "new_issue"), delay: 5000 });
  }

  const aiWorker = new Worker<AiJobData, string>(
    AI_QUEUE,
    async (job) => {
      try {
        return await analyzeIssue(job.data.issueId);
      } catch (err) {
        // Wrong key, unknown model...: retrying cannot help
        if (err instanceof PermanentAiError) throw new UnrecoverableError(err.message);
        throw err;
      }
    },
    { connection, concurrency: 1 },
  );

  // --- Fix agent (Phase 12) ------------------------------------------------------
  // One job at a time: it calls GitHub, the LLM and Voyage, all rate-limited.
  // Apply's "watch" jobs queue themselves again while GitHub Actions runs.
  const agentQueue = new Queue<AgentJobData>(AGENT_QUEUE, { connection, defaultJobOptions: AGENT_JOB_OPTIONS });
  const agentWorker = new Worker<AgentJobData, string>(
    AGENT_QUEUE,
    async (job) => {
      try {
        if (job.data.task === "preview") {
          const fixId = job.data.fixId;
          return await prepareFix(fixId, (line) => console.log(`Fix ${fixId}: ${line}`));
        }
        if (job.data.task === "apply" || job.data.task === "watch") {
          const { fixId, projectId } = job.data;
          const log = (line: string) => console.log(`Fix ${fixId}: ${line}`);
          const step = job.data.task === "apply" ? await startApply(fixId, log) : await watchFix(fixId, log);
          if (!step.done) {
            await agentQueue.add("watch", { projectId, task: "watch", fixId }, { jobId: agentJobId(projectId, "watch"), delay: step.watchInMs });
          }
          return step.result;
        }
        const r = await buildKnowledge(job.data.projectId);
        return (
          `${r.files} files (${r.testFiles} tests), ${r.symbols} symbols, ${r.summaries} summaries, ${r.chunks} searchable; ` +
          `this build: ${r.fetched} read, ${r.summarised} summarised, ${r.embedded} embedded` +
          (r.warnings.length ? ` | ${r.warnings.join(" | ")}` : "")
        );
      } catch (err) {
        if (err instanceof PermanentAiError) throw new UnrecoverableError(err.message);
        throw err;
      }
    },
    { connection, concurrency: 1 },
  );

  // Outbox sweeper: alerts saved with their issue but never queued (e.g. the
  // worker crashed right after the transaction) are picked up here.
  let sweeping = false;
  const sweeper = setInterval(async () => {
    if (sweeping) return;
    sweeping = true;
    try {
      const stale = await AlertModel.find(
        { status: "pending", createdAt: { $lt: new Date(Date.now() - SWEEP_AFTER_MS) } },
        { _id: 1 },
      )
        .limit(100)
        .lean();
      for (const alert of stale) await queueAlert(alert._id.toString());
    } catch (err) {
      console.error(`Alert sweeper: ${err instanceof Error ? err.message : err}`);
    } finally {
      sweeping = false;
    }
  }, SWEEP_AFTER_MS);

  // Fix tracker (Phase 12d-2): PR merged or closed? Fix confirmed in production,
  // or did the crash come back? Its "fix_failed" alerts go out via the sweeper above.
  let tracking = false;
  const tracker = setInterval(async () => {
    if (tracking) return;
    tracking = true;
    try {
      await trackFixes((line) => console.log(line));
    } catch (err) {
      console.error(`Fix tracker: ${err instanceof Error ? err.message : err}`);
    } finally {
      tracking = false;
    }
  }, TRACK_FIXES_MS);

  // --- Progress output -----------------------------------------------------
  const counts: Record<ProcessOutcome | "failed", number> = {
    new_issue: 0,
    grouped: 0,
    regression: 0,
    duplicate: 0,
    failed: 0,
  };
  let lastTotal = 0;
  let logLines = 0;
  let lastLogLines = 0;

  eventsWorker.on("completed", (job, result) => {
    counts[result.outcome]++;
    if (result.outcome !== "duplicate") live.notify(job.data.projectId, result.issueId, result.outcome === "new_issue" ? "new" : "event");
    if (result.outcome === "new_issue") {
      console.log(`New issue ${result.issueId}`);
      if (aiEnabled) {
        queueAi(result.issueId).catch((err) => console.error(`Could not queue AI analysis: ${err.message}`));
      }
    }
    if (result.outcome === "regression") console.log(`Regression: issue ${result.issueId} reopened`);
    if (result.alertId) {
      // If this fails (Redis hiccup), the sweeper queues it within ~30 s.
      queueAlert(result.alertId).catch((err) =>
        console.error(`Could not queue alert ${result.alertId}: ${err.message}`),
      );
    }
  });

  eventsWorker.on("failed", (job, err) => {
    counts.failed++;
    const attempts = job ? `attempt ${job.attemptsMade}/${job.opts.attempts ?? 1}` : "";
    console.error(`Job ${job?.id ?? "?"} failed (${attempts}): ${err.message}`);
  });

  logsWorker.on("completed", (_job, stored) => {
    logLines += stored;
  });
  logsWorker.on("failed", (job, err) => {
    console.error(`Log job ${job?.id ?? "?"} failed (attempt ${job?.attemptsMade ?? "?"}): ${err.message}`);
  });

  alertsWorker.on("completed", (job, result) => {
    if (result === "sent") console.log(`Alert sent (${job.data.alertId})`);
    if (result === "skipped") console.log(`Alert skipped, no webhook set (${job.data.alertId})`);
  });
  alertsWorker.on("failed", (job, err) => {
    if (!job) return;
    const maxAttempts = job.opts.attempts ?? 1;
    console.error(`Alert ${job.data.alertId} failed (attempt ${job.attemptsMade}/${maxAttempts}): ${err.message}`);
    if (job.attemptsMade >= maxAttempts) {
      // Out of retries: stop the sweeper from picking it up again.
      AlertModel.updateOne({ _id: job.data.alertId, status: "pending" }, { status: "failed" }).catch(() => {});
    }
  });

  aiWorker.on("completed", (job, result) => {
    if (result === "done") console.log(`AI analysis done for issue ${job.data.issueId}`);
    void notifyIssue(job.data.issueId, "ai");
  });
  aiWorker.on("failed", (job, err) => {
    if (!job) return;
    const maxAttempts = job.opts.attempts ?? 1;
    const final = err instanceof UnrecoverableError || err.name === "UnrecoverableError" || job.attemptsMade >= maxAttempts;
    console.error(`AI analysis of issue ${job.data.issueId} failed (attempt ${job.attemptsMade}/${maxAttempts}): ${err.message}`);
    if (final) {
      markAiFailed(job.data.issueId, err.message)
        .then(() => notifyIssue(job.data.issueId, "ai"))
        .catch(() => {});
    }
  });

  agentWorker.on("completed", (job, result) => {
    if (job.data.task !== "index") {
      console.log(`Fix ${job.data.fixId} (${job.data.task}): ${result}`);
      void notifyFix(job.data.fixId);
    }
    else console.log(`Code knowledge for project ${job.data.projectId}: ${result}`);
  });
  agentWorker.on("failed", (job, err) => {
    if (!job) return;
    const maxAttempts = job.opts.attempts ?? 1;
    const final = err.name === "UnrecoverableError" || job.attemptsMade >= maxAttempts;
    if (job.data.task !== "index") {
      const fixId = job.data.fixId;
      console.error(`Fix ${fixId} (${job.data.task}) failed (attempt ${job.attemptsMade}/${maxAttempts}): ${err.message}`);
      if (final) {
        (job.data.task === "preview" ? markFixFailed(fixId, err.message) : markApplyFailed(fixId, err.message))
          .then(() => notifyFix(fixId))
          .catch(() => {});
      }
      return;
    }
    console.error(`Code knowledge for project ${job.data.projectId} failed (attempt ${job.attemptsMade}/${maxAttempts}): ${err.message}`);
    if (final) markKnowledgeFailed(job.data.projectId, err.message).catch(() => {});
  });

  let lastError = "";
  const onWorkerError = (err: Error) => {
    if (err.message !== lastError) console.error(`Worker error: ${err.message}`);
    lastError = err.message;
  };
  eventsWorker.on("error", onWorkerError);
  logsWorker.on("error", onWorkerError);
  alertsWorker.on("error", onWorkerError);
  alertsQueue.on("error", onWorkerError);
  aiWorker.on("error", onWorkerError);
  aiQueue.on("error", onWorkerError);
  agentWorker.on("error", onWorkerError);
  agentQueue.on("error", onWorkerError);

  const STATS_EVERY_MS = 5000;
  const stats = setInterval(() => {
    if (logLines !== lastLogLines) {
      console.log(`Log lines stored: ${logLines}`);
      lastLogLines = logLines;
    }
    const total = counts.new_issue + counts.grouped + counts.regression + counts.duplicate;
    if (total === lastTotal) return;
    const rate = Math.round(((total - lastTotal) * 1000) / STATS_EVERY_MS);
    lastTotal = total;
    console.log(
      `Processed ${total} | new issues ${counts.new_issue}, grouped ${counts.grouped}, ` +
        `regressions ${counts.regression}, duplicates skipped ${counts.duplicate}, ` +
        `failed ${counts.failed} | ${rate}/s`,
    );
  }, STATS_EVERY_MS);

  console.log(
    `Worker listening on queues "${EVENTS_QUEUE}" ` +
      `(batches of up to ${config.WORKER_BATCH_SIZE}, max wait ${config.WORKER_BATCH_WAIT_MS} ms), ` +
      `"${LOGS_QUEUE}", "${ALERTS_QUEUE}", "${AI_QUEUE}" and "${AGENT_QUEUE}"`,
  );
  console.log(
    `AI: summaries ${aiConfig.summaries ? `on (${config.LLM_MODEL})` : "off (set LLM_API_KEY + LLM_MODEL)"}, ` +
      `similar issues ${aiConfig.embeddings ? `on (${config.EMBEDDING_MODEL})` : "off (set VOYAGE_API_KEY)"}, ` +
      `code search ${aiConfig.embeddings ? `on (${config.CODE_EMBEDDING_MODEL})` : "off (set VOYAGE_API_KEY)"}`,
  );

  // --- Shutdown: finish the jobs in hand, then exit --------------------------
  async function shutdown(signal: string) {
    console.log(`${signal} received, finishing current jobs...`);
    clearInterval(stats);
    clearInterval(sweeper);
    clearInterval(tracker);
    const closing = Promise.all([eventsWorker.close(), logsWorker.close(), alertsWorker.close(), aiWorker.close(), agentWorker.close()]);
    await batcher.flush(); // write the partly filled batch so those jobs complete
    await closing;
    await Promise.all([alertsQueue.close(), aiQueue.close(), agentQueue.close()]);
    await live.close();
    connection.disconnect();
    await disconnectDB();
    process.exit(0);
  }
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch((err) => {
  console.error("Worker failed to start:", err);
  process.exit(1);
});
