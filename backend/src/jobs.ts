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

export const AI_QUEUE = "ai";

export type AiJobData = { issueId: string; reason: "new_issue" | "regenerate" };

/** Free AI tiers are rate-limited: retry after 15s, 30s, 60s. */
export const AI_JOB_OPTIONS = {
  attempts: 4,
  backoff: { type: "exponential", delay: 15_000 },
  removeOnComplete: { age: 3600 },
  removeOnFail: { age: 7 * 24 * 3600 },
} as const;

/**
 * A new issue is analysed once (same job id -> BullMQ ignores a second add).
 * "Regenerate" gets a fresh id each time.
 */
export function aiJobId(issueId: string, reason: AiJobData["reason"]) {
  return reason === "new_issue" ? `ai_${issueId}` : `ai_${issueId}_${Date.now()}`;
}

export const ALERTS_QUEUE = "alerts";

export type AlertJobData = { alertId: string };

/** One job per alert: re-adding the same alert (sweeper) is ignored by BullMQ. */
export function alertJobId(alertId: string) {
  return `alert_${alertId}`;
}

/** BullMQ job ids cannot contain ":". */
export function eventJobId(projectId: string, eventId: string) {
  return `${projectId}_${eventId}`;
}

export const AGENT_QUEUE = "agent";

/**
 * Fix-agent work (Phase 12).
 * "index"   = build the repo knowledge (12b)
 * "preview" = prepare a fix for an issue and show it, nothing written to GitHub (12c)
 * "apply"   = commit the approved fix to a tracewise/ branch (12d)
 * "watch"   = one look at the branch's GitHub Actions run; queues itself again while it runs (12d)
 */
export type AgentJobData = { projectId: string; task: "index" } | { projectId: string; task: "preview" | "apply" | "watch"; fixId: string };

/** One retry after a minute (the build resumes: finished files are cached). */
export const AGENT_JOB_OPTIONS = {
  attempts: 2,
  backoff: { type: "fixed", delay: 60_000 },
  removeOnComplete: { age: 3600 },
  removeOnFail: { age: 7 * 24 * 3600 },
} as const;

export function agentJobId(projectId: string, task: AgentJobData["task"]) {
  return `${task}_${projectId}_${Date.now()}`;
}
