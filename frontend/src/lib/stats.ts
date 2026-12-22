import { useApi } from "./useApi";

export interface DayCount {
  day: string;
  events: number;
}

/** Errors per day for a project (or one issue), oldest first, from the API */
export function useEventsPerDay(projectId: string, issueId?: string, days = 14) {
  const query = new URLSearchParams({ days: String(days) });
  if (issueId) query.set("issueId", issueId);
  return useApi<{ days: DayCount[]; total: number }>(`/api/dashboard/projects/${projectId}/stats/events?${query}`);
}
