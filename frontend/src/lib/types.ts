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

export interface Project {
  id: string;
  name: string;
  apiKey: string;
  alertWebhookUrl: string | null;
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

export interface Issue extends IssueListItem {
  resolution?: Resolution;
  aiSummary?: string;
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
