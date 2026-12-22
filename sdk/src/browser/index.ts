// Tracewise SDK for browsers
//
//   import Tracewise from "tracewise-sdk/browser";
//   Tracewise.init({ apiKey: "tw_...", endpoint: "https://tracewise.example.com", release: "shop-web@1.4.2" });
//
// After init(): uncaught errors and unhandled promise rejections are reported,
// with the user's prior actions (clicks, navigation, fetch/XHR calls, console)
// as breadcrumbs. Calls to your own backend carry an x-request-id, so a browser
// error can be shown next to the backend logs of the request that caused it.
import { debugLog, sdkWarn, setDebug } from "../internal-log.js";
import { keyKind } from "../keys.js";
import { scrubEvent } from "../scrub.js";
import { Transport } from "../transport.js";
import type { Breadcrumb, EventPayload, LogLevel, User } from "../types.js";
import {
  getBreadcrumbs,
  instrumentClicks,
  instrumentConsole,
  instrumentFetch,
  instrumentNavigation,
  instrumentXhr,
  recentRequestId,
  recordBreadcrumb,
  uuid,
} from "./instrument.js";
import { parseBrowserStack } from "./stack.js";

export interface BrowserOptions {
  /** Project API key. Write-only, so it is fine for it to be visible in the page. */
  apiKey: string;
  /** Tracewise API base URL. Default: http://localhost:4000 */
  endpoint?: string;
  /** Version of the web app, e.g. "shop-web@1.4.2" */
  release?: string;
  /** Default: "production" */
  environment?: string;
  /** Name shown as the service. Default: "browser" */
  service?: string;
  /**
   * Calls to URLs starting with these (or matching these patterns) get an
   * x-request-id header: list your own backend(s) here. Never third parties:
   * they would see the header and might reject it (CORS). Default: this page's origin.
   */
  propagateTo?: (string | RegExp)[];
  /** Record console output as breadcrumbs. Default: true */
  captureConsole?: boolean;
  /** Set false to turn the SDK off. Default: true */
  enabled?: boolean;
  /** Print what the SDK is doing. Default: false */
  debug?: boolean;
}

interface State {
  transport: Transport;
  release?: string;
  environment: string;
  service: string;
}

let state: State | null = null;
let currentUser: User | undefined;
const globalTags: Record<string, string> = {};
/** Error object -> eventId: the same error is reported once */
const reported = new WeakMap<object, string>();

export function init(options: BrowserOptions): void {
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
  if (keyKind(apiKey) === "server") {
    // Everyone can read a web page's code: a secret key here is leaked, and Tracewise refuses it (403)
    sdkWarn("This is a server key (secret). In web pages use the project's browser key (tw_pub_…): Tracewise refuses server keys sent from a browser");
  }
  setDebug(options.debug ?? false);

  state = {
    transport: new Transport({
      endpoint: options.endpoint ?? "http://localhost:4000",
      apiKey,
      apiKeyIn: "query",
      keepalive: true,
      maxQueue: 100,
    }),
    environment: options.environment ?? "production",
    service: options.service ?? "browser",
    ...(options.release ? { release: options.release } : {}),
  };

  const propagateTo = options.propagateTo ?? (globalThis.location ? [globalThis.location.origin] : []);
  instrumentFetch(propagateTo);
  instrumentXhr(propagateTo);
  instrumentClicks();
  instrumentNavigation();
  if (options.captureConsole !== false) instrumentConsole();

  globalThis.addEventListener("error", onError);
  globalThis.addEventListener("unhandledrejection", onRejection);
  // Page closing: send what is still queued with sendBeacon
  globalThis.addEventListener("pagehide", sendBeforeUnload);
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") sendBeforeUnload();
    });
  }

  debugLog(`Started (service=${state.service}, release=${state.release ?? "-"})`);
}

export interface CaptureOptions {
  tags?: Record<string, string>;
}

/** Report an error. Returns its eventId (or undefined if the SDK is off). */
export function captureException(error: unknown, options: CaptureOptions = {}): string | undefined {
  if (!state) return undefined;
  if (typeof error === "object" && error !== null) {
    const already = reported.get(error);
    if (already) return already;
  }
  const eventId = uuid();
  if (typeof error === "object" && error !== null) reported.set(error, eventId);

  const { type, message, stack } = describe(error);
  send(eventId, type, message, stack, options);
  return eventId;
}

/** Report something that is not an exception. */
export function captureMessage(message: string, level: LogLevel = "info", options: CaptureOptions = {}): string | undefined {
  if (!state) return undefined;
  const eventId = uuid();
  send(eventId, "Message", message, new Error(message).stack, { tags: { level, ...options.tags } });
  return eventId;
}

function send(eventId: string, type: string, message: string, stack: string | undefined, options: CaptureOptions) {
  const s = state!;
  const requestId = recentRequestId();
  const tags: Record<string, string> = { ...globalTags, ...options.tags };
  if (globalThis.location) tags["page"] = globalThis.location.pathname;

  const payload: EventPayload = {
    eventId,
    timestamp: new Date().toISOString(),
    platform: "browser",
    exception: { type, message },
    stacktrace: parseBrowserStack(stack),
    environment: s.environment,
    service: s.service,
    ...(s.release ? { release: s.release } : {}),
    ...(requestId ? { requestId } : {}),
    ...(currentUser ? { user: currentUser } : {}),
    tags,
    breadcrumbs: getBreadcrumbs(),
  };
  // Personal data (emails, cards, tokens, ...) is removed BEFORE it leaves the page
  s.transport.send("event", "/api/v1/events", scrubEvent(payload));
  debugLog(`Captured ${type}: ${message} (${eventId})`);
}

function describe(error: unknown): { type: string; message: string; stack: string | undefined } {
  if (error instanceof Error) {
    const ctorName = error.constructor?.name;
    const type = error.name && error.name !== "Error" ? error.name : ctorName || "Error";
    return { type, message: error.message, stack: error.stack };
  }
  let message: string;
  try {
    message = typeof error === "string" ? error : JSON.stringify(error) ?? String(error);
  } catch {
    message = String(error);
  }
  return { type: "NonErrorThrown", message, stack: new Error(message).stack };
}

function onError(event: Event) {
  const e = event as ErrorEvent;
  if (e.error !== undefined && e.error !== null) {
    captureException(e.error, { tags: { handled: "no", mechanism: "onerror" } });
    return;
  }
  // No error object (e.g. "Script error." from a script on another origin):
  // build what we can from the event's own fields.
  const where = e.filename ? `\n    at ${e.filename}:${e.lineno ?? 0}:${e.colno ?? 0}` : "";
  send(uuid(), "Error", e.message || "Unknown error", `Error${where}`, { tags: { handled: "no", mechanism: "onerror" } });
}

function onRejection(event: Event) {
  captureException((event as PromiseRejectionEvent).reason, { tags: { handled: "no", mechanism: "unhandledrejection" } });
}

function sendBeforeUnload() {
  if (!state || typeof navigator === "undefined" || typeof navigator.sendBeacon !== "function") return;
  const handed = state.transport.sendAllWithBeacon((url, body) =>
    navigator.sendBeacon(url, new Blob([body], { type: "text/plain;charset=UTF-8" })),
  );
  if (handed) debugLog(`Page closing: ${handed} item(s) handed to sendBeacon`);
}

/** Who is using the page. Pass null after logout. */
export function setUser(user: User | null): void {
  currentUser = user ?? undefined;
}

export function setTag(key: string, value: string): void {
  globalTags[key] = value;
}

export function addBreadcrumb(crumb: Omit<Breadcrumb, "timestamp" | "category"> & { category?: string }): void {
  recordBreadcrumb({ ...crumb, category: crumb.category ?? "custom" });
}

/** Wait until everything queued is sent. Resolves false on timeout. */
export function flush(timeoutMs = 5000): Promise<boolean> {
  return state ? state.transport.flush(timeoutMs) : Promise.resolve(true);
}

export type { Breadcrumb, EventPayload, Frame, LogLevel, User } from "../types.js";

const Tracewise = { init, captureException, captureMessage, setUser, setTag, addBreadcrumb, flush };
export default Tracewise;
