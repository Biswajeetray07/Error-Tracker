// The worker process: takes events off the Redis queue and stores them in
// MongoDB, grouped into issues. Run it next to the API: npm run worker
//
// You can run several workers at once (more terminals / containers); the
// unique indexes + transactions keep the results correct.
import { Worker } from "bullmq";
import { Redis } from "ioredis";
import { config } from "./config.js";
import { assertReplicaSet, connectDB, disconnectDB } from "./db.js";
import { EVENTS_QUEUE, type EventJobData } from "./jobs.js";
import { Batcher } from "./processing/batcher.js";
import { processEvents, type ProcessOutcome, type ProcessResult } from "./processing/process-events.js";

async function main() {
  await connectDB();
  await assertReplicaSet();

  // Workers wait on Redis with blocking commands, so BullMQ requires
  // maxRetriesPerRequest: null (keep retrying instead of failing the command).
  const connection = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null });

  // Jobs are collected into batches and each batch is written in one MongoDB
  // transaction. Concurrency = batch size, so a full batch can fill up.
  const batcher = new Batcher<EventJobData, ProcessResult>(
    processEvents,
    config.WORKER_BATCH_SIZE,
    config.WORKER_BATCH_WAIT_MS,
  );

  const worker = new Worker<EventJobData, ProcessResult>(
    EVENTS_QUEUE,
    (job) => batcher.add(job.data),
    { connection, concurrency: config.WORKER_BATCH_SIZE },
  );

  // --- Progress output -----------------------------------------------------
  const counts: Record<ProcessOutcome | "failed", number> = {
    new_issue: 0,
    grouped: 0,
    regression: 0,
    duplicate: 0,
    failed: 0,
  };
  let lastTotal = 0;

  worker.on("completed", (_job, result) => {
    counts[result.outcome]++;
    if (result.outcome === "new_issue") console.log(`New issue ${result.issueId}`);
    if (result.outcome === "regression") console.log(`Regression: issue ${result.issueId} reopened`);
  });

  worker.on("failed", (job, err) => {
    counts.failed++;
    const attempts = job ? `attempt ${job.attemptsMade}/${job.opts.attempts ?? 1}` : "";
    console.error(`Job ${job?.id ?? "?"} failed (${attempts}): ${err.message}`);
  });

  let lastError = "";
  worker.on("error", (err) => {
    if (err.message !== lastError) console.error(`Worker error: ${err.message}`);
    lastError = err.message;
  });

  const STATS_EVERY_MS = 5000;
  const stats = setInterval(() => {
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
    `Worker listening on queue "${EVENTS_QUEUE}" ` +
      `(batches of up to ${config.WORKER_BATCH_SIZE}, max wait ${config.WORKER_BATCH_WAIT_MS} ms)`,
  );

  // --- Shutdown: finish the jobs in hand, then exit --------------------------
  async function shutdown(signal: string) {
    console.log(`${signal} received, finishing current jobs...`);
    clearInterval(stats);
    const closing = worker.close();
    await batcher.flush(); // write the partly filled batch so those jobs complete
    await closing;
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
