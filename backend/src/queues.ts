import { Queue } from "bullmq";
import { onRedisError, redis } from "./redis.js";
import type { EventPayload, LogPayload } from "./ingest/schemas.js";

export const EVENTS_QUEUE = "events";
export const LOGS_QUEUE = "logs";

export type EventJobData = {
  projectId: string;
  event: EventPayload;
  receivedAt: string;
};

export type LogsJobData = {
  projectId: string;
  logs: LogPayload[];
  receivedAt: string;
};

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

/** BullMQ job ids cannot contain ":". */
export function eventJobId(projectId: string, eventId: string) {
  return `${projectId}_${eventId}`;
}

export async function closeQueues() {
  await Promise.all([eventsQueue.close(), logsQueue.close()]);
}
