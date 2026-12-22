// Live updates (Phase 17): what the worker tells open dashboards, through Redis pub/sub.
// The worker publishes; every API process subscribes and streams the news to the
// dashboards that have the project open (Server-Sent Events).

/** One Redis channel per project: tw:live:<projectId> */
export const LIVE_CHANNEL_PREFIX = "tw:live:";

/**
 * What happened to an issue:
 * - new: the issue was just created
 * - event: another event was grouped into it (count, last seen; also a regression)
 * - ai: its AI analysis finished (or failed)
 * - fix: the fix agent moved on (preview ready, tests running, pull request opened, failed)
 */
export type LiveKind = "new" | "event" | "ai" | "fix";

/** One message: the issues that changed since the last one (the worker sends at most one per second per project) */
export interface LiveMessage {
  issues: { id: string; kinds: LiveKind[] }[];
}

export function liveChannel(projectId: string): string {
  return `${LIVE_CHANNEL_PREFIX}${projectId}`;
}
