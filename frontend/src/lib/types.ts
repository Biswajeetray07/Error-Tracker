// Shapes returned by the backend's /api/auth and /api/dashboard routes
// (backend/src/routes/auth.ts and dashboard.ts). Dates arrive as ISO strings.

export type IssueStatus = "unresolved" | "resolved" | "ignored";
export type LogLevel = "debug" | "info" | "warn" | "error";

export interface User {
  id: string;
  email: string;
  name: string | null;
  /** From GET /api/auth/me. "admin" = listed in ADMIN_EMAILS (backend/.env): sees the Admin pages. */
  role?: "user" | "admin";
}

/** POST /api/auth/register: the sign-up waits for the emailed code */
export interface PendingSignup {
  /** Identifies this sign-up in /verify and /resend-verification (kept in sessionStorage) */
  registrationToken: string;
  email: string;
  codeExpiresInSeconds: number;
  resendAvailableInSeconds: number;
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

/** The project's GitHub repo, for the AI fix agent (connected with the Tracewise GitHub App) */
export interface GitHubConnection {
  repo: string;
  branch: string;
  rootDir: string;
  /** false = connected with a pasted token before "Connect with GitHub" existed: connect again */
  viaApp: boolean;
  check: { ok: boolean; items: GitHubCheckItem[]; checkedAt: string | null } | null;
}

/** The fix agent's knowledge of the connected repo (Phase 12b) */
export interface CodeIndex {
  status: "queued" | "building" | "ready" | "failed";
  /** What a running build is doing */
  progress: string | null;
  /** The commit it was built from */
  commit: string | null;
  branch: string | null;
  requestedAt: string | null;
  builtAt: string | null;
  files: number;
  testFiles: number;
  symbols: number;
  summaries: number;
  chunks: number;
  skippedFiles: number;
  /** Work done by the last build (all 0 = nothing had changed) */
  lastBuild: { fetched: number; summarised: number; embedded: number };
  /** TRACEWISE.md (the user's rules for the agent) is in the repo */
  rulesFound: boolean;
  warnings: string[];
  error: string | null;
}

export interface KnowledgeUse {
  path: string;
  /** The function (or "<module>") that contains the use */
  from: string;
  line: number;
  kind: "call" | "new" | "ref" | "type";
}

export interface KnowledgeFile {
  path: string;
  isTest: boolean;
  lines: number;
  summary: string | null;
  summaryOutdated: boolean;
  parseError: string | null;
  symbols: { name: string; kind: string; line: number; endLine: number; exported: boolean; usedBy: KnowledgeUse[] }[];
  importedBy: string[];
  testedBy: string[];
}

export interface Project {
  id: string;
  name: string;
  /** Server key (secret, Node.js) */
  apiKey: string;
  /** Browser key (public, web pages) */
  browserKey: string;
  /** Sites allowed to use the browser key; [] = any site */
  allowedOrigins: string[];
  alertWebhookUrl: string | null;
  github: GitHubConnection | null;
  codeIndex: CodeIndex | null;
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

// --- Fix agent (Phase 12c) -------------------------------------------------------

export type FixStatus =
  | "preparing"
  | "ready"
  | "failed"
  | "cancelled"
  | "replaced"
  // Apply (12d)
  | "applying"
  | "testing"
  | "pr_ready"
  | "not_fixed"
  | "outdated"
  | "needs_approval"
  // After the pull request (12d-2)
  | "merged"
  | "closed"
  | "confirmed"
  | "regressed";

/** One commit the agent pushed, and what GitHub Actions said */
export interface FixRun {
  attempt: number;
  commit: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  status: "waiting" | "running" | "passed" | "failed";
  runUrl: string | null;
  failedStep: string | null;
  /** The failed step's output */
  output: string | null;
  changes: string[];
}

export interface DiffLine {
  kind: "context" | "add" | "del";
  text: string;
  oldLine?: number;
  newLine?: number;
}

export interface DiffHunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: DiffLine[];
}

export interface FixFile {
  path: string;
  isTest: boolean;
  created: boolean;
  added: number;
  removed: number;
  hunks: DiffHunk[];
}

export interface FixPlan {
  cause: string;
  approach: string;
  changes: { file: string; symbol: string; change: string }[];
  callers: { file: string; symbol: string; effect: string }[];
  behaviourChange: string;
  test: { file: string; name: string; checks: string };
  risks: string[];
  why: { text: string; sources: string[] }[];
}

export interface Fix {
  id: string;
  status: FixStatus;
  progress: string | null;
  attempt: number;
  hint: string | null;
  requestedAt: string | null;
  preparedAt: string | null;
  model: string | null;
  branch: string | null;
  commit: string | null;
  release: string | null;
  crash: { path: string; line: number; symbol: string | null } | null;
  plan: FixPlan | null;
  /** Reasons for the fix, citing the AI analysis sources */
  why: { text: string; sources: string[] }[];
  risks: string[];
  files: FixFile[];
  safety: { name: string; ok: boolean; detail: string }[];
  /** Who uses each changed function, and what changes for them */
  impact: { symbol: string; path: string; from: string; line: number; kind: string; isTest: boolean; effect: string }[];
  warnings: string[];
  /** Drafts the checks sent back to the model */
  rejected: { step: string; problems: string[] }[];
  failures: string[];
  // Apply (12d)
  appliedAt: string | null;
  fixBranch: string | null;
  baseCommit: string | null;
  testAttempt: number | null;
  runs: FixRun[];
  prNumber: number | null;
  prUrl: string | null;
  // After the pull request (12d-2)
  mergeCommit: string | null;
  mergedAt: string | null;
  closedAt: string | null;
  /** Releases seen since the merge; contains = has the merge commit (null: GitHub doesn't know the release) */
  releaseChecks: { release: string; contains: boolean | null; firstSeen: string | null }[];
  productionRelease: string | null;
  productionSeenAt: string | null;
  confirmBy: string | null;
  confirmedAt: string | null;
  regressedRelease: string | null;
  regressedAt: string | null;
  trackedAt: string | null;
}

export interface FixResponse {
  fix: Fix | null;
  earlier: { id: string; attempt: number; status: FixStatus; requestedAt: string | null; hint: string | null; approach: string | null; failure: string | null }[];
  agent: { ai: boolean; model: string | null; github: string | null; ready: boolean; knowledge: string | null; confirmMinutes: number };
}
