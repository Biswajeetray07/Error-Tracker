import { randomUUID } from "node:crypto";
import path from "node:path";
import { getBreadcrumbs, recordBreadcrumb, type BreadcrumbInput } from "./breadcrumbs.js";
import { patchConsole } from "./console.js";
import { currentContext, type RequestContext } from "./context.js";
import { debugLog, originalConsole, sdkWarn, setDebug } from "./internal-log.js";
import { keyKind } from "./keys.js";
import { patchFetch, patchHttp } from "./propagation.js";
import { scrubEvent, scrubLog } from "./scrub.js";
import { parseStack } from "./stack.js";
import { Transport } from "./transport.js";
import type { EventPayload, LogLevel, LogLine, TracewiseOptions, User } from "./types.js";

/** Send buffered logs every 2 s, or as soon as 100 lines are waiting */
const LOG_FLUSH_MS = 2000;
const LOG_BATCH = 100;
/** On a crash, wait at most this long for the report to be sent before exiting */
const FATAL_FLUSH_MS = 2000;

interface State {
  transport: Transport;
  root: string;
  service?: string;
  release?: string;
  environment: string;
  exitOnFatalError: boolean;
}

let state: State | null = null;
let globalUser: User | undefined;
const globalTags: Record<string, string> = {};

let logBuffer: LogLine[] = [];
let logTimer: NodeJS.Timeout | undefined;

/** Error object -> eventId: the same error is reported once, even if two handlers see it */
const reported = new WeakMap<object, string>();

export interface CaptureOptions {
  tags?: Record<string, string>;
  /** Request this error belongs to (default: the current request) */
  context?: RequestContext;
}

/**
 * Start the SDK. Call once, as early as possible:
 *
 *   import Tracewise from "tracewise-sdk";
 *   Tracewise.init({ apiKey: process.env.TRACEWISE_API_KEY!, service: "api", release: "shop@1.4.2" });
 */
export function init(options: TracewiseOptions): void {
  if (state) {
    sdkWarn("init() was already called; ignoring the second call");
    return;
  }
  if (options.enabled === false) return;
  // Trim: a stray space copied into a .env would make every send fail with 401
  const apiKey = options.apiKey?.trim();
  if (!apiKey) {
    sdkWarn("No apiKey given: the SDK is disabled");
    return;
  }
  if (keyKind(apiKey) === "browser") {
    sdkWarn("This is a browser key (public, for web pages). In Node.js use the project's server key (tw_srv_…)");
  }

  setDebug(options.debug ?? false);

  state = {
    transport: new Transport({ endpoint: options.endpoint ?? "http://localhost:4000", apiKey }),
    root: path.resolve(options.root ?? process.cwd()),
    environment: options.environment ?? process.env["NODE_ENV"] ?? "development",
    exitOnFatalError: options.exitOnFatalError ?? true,
    ...(options.service ? { service: options.service } : {}),
    ...(options.release ? { release: options.release } : {}),
  };

  if (options.captureConsole !== false) {
    patchConsole((level, message) => bufferLog(level, message));
  }
  if (options.propagateRequestId !== false) {
    patchFetch();
    patchHttp();
  }

  process.on("uncaughtException", (err) => void onFatal(err, "uncaughtException"));
  process.on("unhandledRejection", (reason) => void onFatal(reason, "unhandledRejection"));
  process.on("beforeExit", onBeforeExit);

  debugLog(`Started (service=${state.service ?? "-"}, release=${state.release ?? "-"}, endpoint=${options.endpoint ?? "http://localhost:4000"})`);
}

/**
 * Report an error. Returns its eventId (or undefined if the SDK is off).
 * Logs written so far are sent first, so they are in Tracewise before the crash.
 */
export function captureException(error: unknown, options: CaptureOptions = {}): string | undefined {
  if (!state) return undefined;

  if (typeof error === "object" && error !== null) {
    const already = reported.get(error);
    if (already) return already;
  }

  const eventId = randomUUID();
  if (typeof error === "object" && error !== null) reported.set(error, eventId);

  const { type, message, stack } = describe(error);
  sendEvent(eventId, type, message, stack, options);
  return eventId;
}

/** Report something that is not an exception, e.g. "Payment provider slow". */
export function captureMessage(message: string, level: LogLevel = "info", options: CaptureOptions = {}): string | undefined {
  if (!state) return undefined;
  const eventId = randomUUID();
  // A stack from here shows where captureMessage was called (the SDK's own frames are dropped)
  sendEvent(eventId, "Message", message, new Error(message).stack, {
    ...options,
    tags: { level, ...options.tags },
  });
  return eventId;
}

function sendEvent(eventId: string, type: string, message: string, stack: string | undefined, options: CaptureOptions) {
  const s = state!;
  const ctx = options.context ?? currentContext();
  const user = ctx?.user ?? globalUser;
  const tags = { ...globalTags, ...options.tags };

  const payload: EventPayload = {
    eventId,
    timestamp: new Date().toISOString(),
    platform: "node",
    exception: { type, message },
    stacktrace: parseStack(stack, { root: s.root }),
    environment: s.environment,
    ...(s.release ? { release: s.release } : {}),
    ...(s.service ? { service: s.service } : {}),
    ...(ctx ? { requestId: ctx.requestId } : {}),
    ...(user ? { user } : {}),
    ...(Object.keys(tags).length ? { tags } : {}),
    breadcrumbs: getBreadcrumbs(ctx),
  };

  flushLogs(); // the logs leading up to the crash go out first
  // Personal data (emails, cards, tokens, ...) is removed BEFORE it leaves the app
  s.transport.send("event", "/api/v1/events", scrubEvent(payload));
  debugLog(`Captured ${type}: ${message} (${eventId})`);
}

/** Turn anything that was thrown into type + message + stack. */
function describe(error: unknown): { type: string; message: string; stack: string | undefined } {
  if (error instanceof Error) {
    // class PaymentError extends Error {} keeps name "Error": use the class name then
    const ctorName = error.constructor?.name;
    const type = error.name && error.name !== "Error" ? error.name : ctorName || "Error";
    return { type, message: error.message, stack: error.stack };
  }
  // throw "oops" / throw { code: 42 }: no stack of its own, use where it was captured
  let message: string;
  try {
    message = typeof error === "string" ? error : JSON.stringify(error) ?? String(error);
  } catch {
    message = String(error);
  }
  return { type: "NonErrorThrown", message, stack: new Error(message).stack };
}

/** Who is affected. Inside a request: only that request. Outside: everything after this. Pass null to clear. */
export function setUser(user: User | null): void {
  const ctx = currentContext();
  if (ctx) {
    if (user) ctx.user = user;
    else delete ctx.user;
  } else {
    globalUser = user ?? undefined;
  }
}

/** A tag added to every event from now on, e.g. setTag("region", "eu-west"). */
export function setTag(key: string, value: string): void {
  globalTags[key] = value;
}

/** Record something the app did, shown with the next error. */
export function addBreadcrumb(crumb: Omit<BreadcrumbInput, "category"> & { category?: string }): void {
  recordBreadcrumb({ ...crumb, category: crumb.category ?? "custom" });
}

// --- Logs ------------------------------------------------------------------------

function bufferLog(level: LogLevel, message: string, attributes?: Record<string, unknown>) {
  if (!state) return;
  const ctx = currentContext();
  logBuffer.push({
    timestamp: new Date().toISOString(),
    level,
    message,
    ...(state.service ? { service: state.service } : {}),
    ...(state.release ? { release: state.release } : {}),
    ...(ctx ? { requestId: ctx.requestId } : {}),
    ...(attributes ? { attributes } : {}),
  });

  if (logBuffer.length >= LOG_BATCH) {
    flushLogs();
  } else if (!logTimer) {
    logTimer = setTimeout(flushLogs, LOG_FLUSH_MS);
    logTimer.unref(); // a waiting timer must not keep a finished script alive
  }
}

function flushLogs() {
  if (logTimer) {
    clearTimeout(logTimer);
    logTimer = undefined;
  }
  if (!state || logBuffer.length === 0) return;
  const logs = logBuffer;
  logBuffer = [];
  // batchId: if the response is lost and the batch is re-sent, the server stores it once
  for (let i = 0; i < logs.length; i += 500) {
    state.transport.send("logs", "/api/v1/logs", { batchId: randomUUID(), logs: logs.slice(i, i + 500).map(scrubLog) });
  }
}

/**
 * Structured logs that go to Tracewise WITHOUT printing to the console:
 *   logger.info("Order paid", { orderId: 991, amount: 100 })
 */
export const logger = {
  debug: (message: string, attributes?: Record<string, unknown>) => bufferLog("debug", message, attributes),
  info: (message: string, attributes?: Record<string, unknown>) => bufferLog("info", message, attributes),
  warn: (message: string, attributes?: Record<string, unknown>) => bufferLog("warn", message, attributes),
  error: (message: string, attributes?: Record<string, unknown>) => bufferLog("error", message, attributes),
};

/**
 * Send everything waiting now. Call before a planned shutdown:
 *   await Tracewise.flush();
 * Resolves false if not everything was sent within `timeoutMs`.
 */
export function flush(timeoutMs = 5000): Promise<boolean> {
  if (!state) return Promise.resolve(true);
  flushLogs();
  return state.transport.flush(timeoutMs);
}

// --- Crashes ---------------------------------------------------------------------

let exiting = false;

async function onFatal(error: unknown, kind: "uncaughtException" | "unhandledRejection") {
  if (exiting) return; // a second error while reporting the first: just let us exit
  exiting = true;

  // Print it like Node would have, so the developer still sees the crash
  originalConsole.error(kind === "unhandledRejection" ? "Unhandled promise rejection:" : "Uncaught exception:", error);

  try {
    captureException(error, { tags: { handled: "no", mechanism: kind } });
    const sent = await flush(FATAL_FLUSH_MS);
    if (!sent) sdkWarn("Could not send the crash report before exiting");
  } finally {
    if (state?.exitOnFatalError !== false) process.exit(1);
    exiting = false;
  }
}

let exitFlushBlocked = false;

/** The script is about to end on its own: send what is left (once, if the server is unreachable). */
function onBeforeExit() {
  if (!state || exitFlushBlocked || (logBuffer.length === 0 && state.transport.pending === 0)) return;
  exitFlushBlocked = true;
  void flush(FATAL_FLUSH_MS).then((sent) => {
    // Sent: allow another flush if more work happens. Not sent: stop trying, or we would loop forever.
    if (sent) exitFlushBlocked = false;
  });
}
