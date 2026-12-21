// Shapes sent to the Tracewise ingestion API. They match
// backend/src/ingest/schemas.ts exactly: change both together.
// Shared by the Node and browser SDKs: types only, no imports.

export type LogLevel = "debug" | "info" | "warn" | "error";

export interface TracewiseOptions {
  /** Project API key from the dashboard (write-only: it can send data, never read it) */
  apiKey: string;
  /** Tracewise API base URL. Default: http://localhost:4000 */
  endpoint?: string;
  /** Name of this service, e.g. "api" or "payments". Used to group logs across services. */
  service?: string;
  /** Version of the code, e.g. "shop@1.4.2". Needed for regression detection. */
  release?: string;
  /** e.g. "production", "staging". Default: NODE_ENV or "development" */
  environment?: string;
  /** App folder. File paths are sent relative to it. Default: process.cwd() */
  root?: string;
  /** Send console.log/info/warn/error/debug lines as logs. Default: true */
  captureConsole?: boolean;
  /** Add x-request-id to outgoing fetch/http calls made during a request. Default: true */
  propagateRequestId?: boolean;
  /** After an uncaught exception: report it, then exit(1) like Node normally does. Default: true */
  exitOnFatalError?: boolean;
  /** Set false to turn the SDK off (e.g. in tests). Default: true */
  enabled?: boolean;
  /** Print what the SDK is doing. Default: false */
  debug?: boolean;
}

export interface Frame {
  function?: string;
  file?: string;
  line?: number;
  column?: number;
  /** true = the app's own code; false = node_modules / Node internals */
  inApp: boolean;
  /** Source lines around `line` */
  context?: string[];
  /** Line number of context[0] */
  contextStart?: number;
}

export interface Breadcrumb {
  timestamp: string;
  /** e.g. "http", "fetch", "console", "custom" */
  category: string;
  message?: string;
  level?: LogLevel;
  data?: Record<string, unknown>;
}

export interface User {
  id?: string;
  username?: string;
  [key: string]: unknown;
}

export interface EventPayload {
  eventId: string;
  timestamp: string;
  platform: "node" | "browser";
  exception: { type: string; message: string };
  stacktrace: Frame[];
  release?: string;
  environment?: string;
  service?: string;
  requestId?: string;
  user?: User;
  tags?: Record<string, string>;
  breadcrumbs?: Breadcrumb[];
}

export interface LogLine {
  timestamp: string;
  level: LogLevel;
  message: string;
  requestId?: string;
  service?: string;
  /** Which release wrote it: tells Tracewise a release is running even when it never crashes */
  release?: string;
  attributes?: Record<string, unknown>;
}
