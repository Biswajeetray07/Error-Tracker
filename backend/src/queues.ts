import { Queue } from "bullmq";
import { onRedisError, redis } from "./redis.js";
import { EVENTS_QUEUE, LOGS_QUEUE, type EventJobData, type LogsJobData } from "./jobs.js";

export { eventJobId } from "./jobs.js";

const defaultJobOptions = {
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

// skipWaitingForReady: when Redis is down, add() fails fast and the API
// answers 503 instead of hanging the request.
export const eventsQueue = new Queue<EventJobData>(EVENTS_QUEUE, {
  connection: redis,
  skipWaitingForReady: true,
  defaultJobOptions,
});

export const logsQueue = new Queue<LogsJobData>(LOGS_QUEUE, {
  connection: redis,
  skipWaitingForReady: true,
  defaultJobOptions,
});

// Without a listener, BullMQ prints a stack trace on every reconnect attempt.
eventsQueue.on("error", onRedisError);
logsQueue.on("error", onRedisError);

export async function closeQueues() {
  await Promise.all([eventsQueue.close(), logsQueue.close()]);
}
