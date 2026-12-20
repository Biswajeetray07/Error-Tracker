// Queue names and job payload types, shared by the API (producer) and the
// worker (consumer). No connections are opened here, so the worker can import
// it without creating the API's queues.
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

/** BullMQ job ids cannot contain ":". */
export function eventJobId(projectId: string, eventId: string) {
  return `${projectId}_${eventId}`;
}
