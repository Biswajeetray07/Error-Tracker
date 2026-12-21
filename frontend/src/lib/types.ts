// Shapes returned by the backend's /api/auth and /api/dashboard routes
// (backend/src/routes/auth.ts and dashboard.ts). Dates arrive as ISO strings.

export type IssueStatus = "unresolved" | "resolved" | "ignored";
export type LogLevel = "debug" | "info" | "warn" | "error";

export interface User {
  id: string;
  email: string;
  name: string;
}

export interface ProjectSummary {
  id: string;
  name: string;
  createdAt: string;
  openIssues: number;
}

export interface GitHubCheckItem {
  name: string;
  ok: boolean;
  detail: string;
}

/** The project's GitHub repo, for the AI fix agent. The token itself never reaches the browser. */
export interface GitHubConnection {
  repo: string;
  branch: string;
  rootDir: string;
  /** Last 4 characters of the stored token */
  tokenHint: string | null;
  check: { ok: boolean; items: GitHubCheckItem[]; checkedAt: string | null } | null;
}

export interface Project {
  id: string;
  name: string;
  apiKey: string;
  alertWebhookUrl: string | null;
  github: GitHubConnection | null;
  createdAt: string;
}

export interface IssueListItem {
  _id: string;
  title: string;
  culprit?: string;
  status: IssueStatus;
  eventCount: number;
  firstSeen: string;
  lastSeen: string;
  releases: string[];
  services: string[];
  environments: string[];
}

export interface Resolution {
  note: string;
  link?: string;
  resolvedAt: string;
  fixedInRelease?: string;
}

/** One numbered source the AI was given: [F1] stack frame, [L1] log line, [I1] similar past issue */
export interface AiSource {
  id: string;
  kind: "frame" | "log" | "issue";
  label?: string;
  text?: string;
  /** issue: the similar issue's _id (links to its page) */
  ref?: string;
}

export interface AiAnalysis {
  status: "pending" | "done" | "failed" | "off";
  cause?: string;
  evidence?: { text: string; sources: string[] }[];
  fix?: string;
  fixSources?: string[];
  confidence?: "low" | "medium" | "high";
  sources?: AiSource[];
  inputs?: { frames?: number; logs?: number; issues?: number };
  similar?: { issueId: string; title: string; status: string; score: number }[];
  droppedCitations?: string[];
  droppedClaims?: number;
  model?: string;
  error?: string;
  requestedAt?: string;
  generatedAt?: string;
}

export interface Issue extends IssueListItem {
  resolution?: Resolution;
  ai?: AiAnalysis;
}

export interface IssueListResponse {
  issues: IssueListItem[];
  page: number;
  limit: number;
  total: number;
  filters: { services: string[]; releases: string[]; environments: string[] };
}

export interface Frame {
  function?: string;
  file?: string;
  line?: number;
  column?: number;
  inApp: boolean;
  context?: string[];
  contextStart?: number;
}

export interface Breadcrumb {
  timestamp: string;
  category: string;
  message?: string;
  level?: LogLevel;
  data?: Record<string, unknown>;
}

export interface TrackedEvent {
  _id: string;
  eventId: string;
  issueId: string;
  exceptionType: string;
  message: string;
  stacktrace: Frame[];
  platform: "node" | "browser";
  release?: string;
  environment?: string;
  service?: string;
  requestId?: string;
  user?: Record<string, unknown>;
  tags?: Record<string, string>;
  breadcrumbs?: Breadcrumb[];
  timestamp: string;
  receivedAt: string;
}

export interface EventListItem {
  _id: string;
  eventId: string;
  timestamp: string;
  message: string;
  release?: string;
  environment?: string;
  service?: string;
  requestId?: string;
  user?: Record<string, unknown>;
}

export interface Alert {
  _id: string;
  reason: "new_issue" | "regression";
  status: "pending" | "sent" | "skipped" | "failed";
  createdAt: string;
  sentAt?: string;
  release?: string;
}

export interface IssueDetailResponse {
  issue: Issue;
  latestEvent: TrackedEvent | null;
  alerts: Alert[];
  /** Which AI keys the server has (explains a missing summary) */
  aiConfig: { summaries: boolean; embeddings: boolean };
}

export interface LogLine {
  _id: string;
  service?: string;
  level: LogLevel;
  message: string;
  attributes?: Record<string, unknown>;
  requestId?: string;
  timestamp: string;
}

export interface EventContext {
  event: { id: string; eventId: string; issueId: string; service?: string; requestId?: string; timestamp: string };
  services: string[];
  requestLogs: LogLine[];
  recentLogs: LogLine[];
}
