import { Queue, type JobsOptions } from "bullmq";
import { onRedisError, redis } from "./redis.js";
import {
  AGENT_JOB_OPTIONS,
  AGENT_QUEUE,
  AI_JOB_OPTIONS,
  AI_QUEUE,
  EVENTS_QUEUE,
  LOGS_QUEUE,
  type AgentJobData,
  type AiJobData,
  type EventJobData,
  type LogsJobData,
} from "./jobs.js";

export { eventJobId } from "./jobs.js";

const defaultJobOptions: JobsOptions = {
  // If the worker fails (e.g. MongoDB briefly down), retry with backoff:
  // 1s, 2s, 4s, 8s, 16s.
  attempts: 5,
  backoff: { type: "exponential", delay: 1000 },
  // Keep finished jobs for 1 hour. While a job is kept, re-adding the same
  // jobId is ignored (first idempotency layer). After that, the unique
  // {projectId, eventId} index in MongoDB catches duplicates (second layer).
  removeOnComplete: { age: 3600, count: 10_000 },
  // Keep failed jobs for 7 days so you can inspect them.
  removeOnFail: { age: 7 * 24 * 3600 },
};

/**
 * A queue (producer side, API process) that survives Redis being down when it starts.
 *
 * BullMQ asks Redis for its version once, when a Queue is created. If Redis is
 * down at that moment, that start-up fails and BullMQ repeats the same error on
 * every later call, even after Redis is back (found in Phase 11: API started
 * before Redis -> every event got 503 until the API was restarted).
 *
 * So the Queue is created on first use, and if its start-up fails it is thrown
 * away; the next request builds a fresh one. skipWaitingForReady: while Redis
 * is down, add() fails fast and the API answers 503 instead of hanging.
 */
function selfHealingQueue<T>(name: string, jobOptions: JobsOptions) {
  let queue: Queue<T> | undefined;

  function get(): Queue<T> {
    if (!queue) {
      const created = new Queue<T>(name, { connection: redis, skipWaitingForReady: true, defaultJobOptions: jobOptions });
      // Without a listener, BullMQ prints a stack trace on every reconnect attempt.
      created.on("error", onRedisError);
      created.waitUntilReady().catch(() => {
        if (queue === created) queue = undefined;
        created.close().catch(() => {}); // shared connection: this does not close `redis`
      });
      queue = created;
    }
    return queue;
  }

  async function close() {
    const current = queue;
    queue = undefined;
    await current?.close().catch(() => {});
  }

  return { get, close };
}

export const eventsQueue = selfHealingQueue<EventJobData>(EVENTS_QUEUE, defaultJobOptions);
export const logsQueue = selfHealingQueue<LogsJobData>(LOGS_QUEUE, defaultJobOptions);
/** "Regenerate" button on the issue page (the worker queues new issues itself) */
export const aiQueue = selfHealingQueue<AiJobData>(AI_QUEUE, AI_JOB_OPTIONS);
/** Fix agent (Phase 12): repo knowledge builds */
export const agentQueue = selfHealingQueue<AgentJobData>(AGENT_QUEUE, AGENT_JOB_OPTIONS);

export async function closeQueues() {
  await Promise.all([eventsQueue.close(), logsQueue.close(), aiQueue.close(), agentQueue.close()]);
}
