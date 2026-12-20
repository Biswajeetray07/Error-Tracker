import type { Breadcrumb, LogLevel } from "../types.js";
import { safeUrl } from "../url.js";

// Records what the user did before an error ("prior actions"), as breadcrumbs:
// clicks, page navigation, fetch/XHR calls, console output.
// A page shows one user at a time, so one list of the last 50 is enough.

const MAX_BREADCRUMBS = 50;
const MAX_MESSAGE = 1000;
const breadcrumbs: Breadcrumb[] = [];

export type BreadcrumbInput = Omit<Breadcrumb, "timestamp">;

export function recordBreadcrumb(crumb: BreadcrumbInput) {
  breadcrumbs.push({
    ...crumb,
    timestamp: new Date().toISOString(),
    ...(crumb.message !== undefined ? { message: crumb.message.slice(0, MAX_MESSAGE) } : {}),
  });
  if (breadcrumbs.length > MAX_BREADCRUMBS) breadcrumbs.splice(0, breadcrumbs.length - MAX_BREADCRUMBS);
}

export function getBreadcrumbs(): Breadcrumb[] {
  return [...breadcrumbs];
}

// --- Request IDs ---------------------------------------------------------------

export const REQUEST_ID_HEADER = "x-request-id";

/** The last request ID sent to our own backend, to link an error to it */
let lastRequest: { id: string; at: number } | undefined;

/** Request ID of a backend call made in the last `withinMs` (the one that likely caused the error) */
export function recentRequestId(withinMs = 10_000): string | undefined {
  return lastRequest && Date.now() - lastRequest.at <= withinMs ? lastRequest.id : undefined;
}

export function uuid(): string {
  const c = globalThis.crypto;
  if (typeof c.randomUUID === "function") return c.randomUUID();
  // randomUUID only exists on https/localhost pages: build a v4 UUID by hand
  const b = c.getRandomValues(new Uint8Array(16));
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** Absolute URL, resolved against the page (fetch("/checkout") -> http://shop.test/checkout) */
function absolute(url: string): string {
  try {
    return new URL(url, globalThis.location?.href).href;
  } catch {
    return url;
  }
}

function matches(url: string, targets: (string | RegExp)[]): boolean {
  return targets.some((t) => (typeof t === "string" ? url.startsWith(t) : t.test(url)));
}

function levelFor(status: number | undefined): LogLevel {
  if (status === undefined || status >= 500) return "error";
  return status >= 400 ? "warn" : "info";
}

// --- fetch -------------------------------------------------------------------------

/**
 * Wrap fetch: calls to `propagateTo` URLs (your own backend) get a fresh
 * `x-request-id`, so the backend's logs and errors for that call can be shown
 * next to the browser error. Every call becomes a breadcrumb.
 */
export function instrumentFetch(propagateTo: (string | RegExp)[]) {
  const original = globalThis.fetch;
  if (typeof original !== "function") return;

  const wrapped = function fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const isRequest = typeof Request !== "undefined" && input instanceof Request;
    const url = absolute(isRequest ? (input as Request).url : String(input));
    const method = (init?.method ?? (isRequest ? (input as Request).method : "GET")).toUpperCase();

    let requestId: string | undefined;
    if (matches(url, propagateTo)) {
      const headers = new Headers(init?.headers ?? (isRequest ? (input as Request).headers : undefined));
      requestId = headers.get(REQUEST_ID_HEADER) ?? `req_${uuid()}`;
      headers.set(REQUEST_ID_HEADER, requestId);
      init = { ...init, headers };
      lastRequest = { id: requestId, at: Date.now() };
    }

    const started = Date.now();
    const done = (status: number | undefined, err?: unknown) =>
      recordBreadcrumb({
        category: "fetch",
        message: status !== undefined ? `${method} ${safeUrl(url)} → ${status}` : `${method} ${safeUrl(url)} failed`,
        level: levelFor(status),
        data: {
          method,
          url: safeUrl(url),
          durationMs: Date.now() - started,
          ...(status !== undefined ? { status } : {}),
          ...(requestId ? { requestId } : {}),
          ...(err ? { error: err instanceof Error ? err.message : String(err) } : {}),
        },
      });

    return original.call(globalThis, input, init).then(
      (res) => {
        done(res.status);
        return res;
      },
      (err: unknown) => {
        done(undefined, err);
        throw err;
      },
    );
  };

  (globalThis as { fetch: typeof fetch }).fetch = wrapped;
}

// --- XMLHttpRequest (older code, axios in the browser) ----------------------------

const XHR_INFO = Symbol("tracewise.xhr");
type TrackedXhr = XMLHttpRequest & { [XHR_INFO]?: { method: string; url: string } };

export function instrumentXhr(propagateTo: (string | RegExp)[]) {
  if (typeof XMLHttpRequest === "undefined") return;
  const proto = XMLHttpRequest.prototype;
  const originalOpen = proto.open;
  const originalSend = proto.send;

  proto.open = function (this: TrackedXhr, method: string, url: string | URL, ...rest: unknown[]) {
    this[XHR_INFO] = { method: method.toUpperCase(), url: absolute(String(url)) };
    return (originalOpen as (...args: unknown[]) => void).call(this, method, url, ...rest);
  } as unknown as typeof proto.open;

  proto.send = function (this: TrackedXhr, body?: Document | XMLHttpRequestBodyInit | null) {
    const info = this[XHR_INFO];
    if (info) {
      let requestId: string | undefined;
      if (matches(info.url, propagateTo)) {
        requestId = `req_${uuid()}`;
        try {
          this.setRequestHeader(REQUEST_ID_HEADER, requestId);
          lastRequest = { id: requestId, at: Date.now() };
        } catch {
          requestId = undefined;
        }
      }
      const started = Date.now();
      this.addEventListener("loadend", () => {
        const status = this.status || undefined; // 0 = network error / aborted
        recordBreadcrumb({
          category: "xhr",
          message: status ? `${info.method} ${safeUrl(info.url)} → ${status}` : `${info.method} ${safeUrl(info.url)} failed`,
          level: levelFor(status),
          data: {
            method: info.method,
            url: safeUrl(info.url),
            durationMs: Date.now() - started,
            ...(status ? { status } : {}),
            ...(requestId ? { requestId } : {}),
          },
        });
      });
    }
    return originalSend.call(this, body);
  };
}

// --- Clicks ---------------------------------------------------------------------------

/** "div.cart > button#checkout.btn.primary": tag, id and up to 2 classes, 3 levels. No text (it can hold personal data). */
export function describeElement(el: Element): string {
  const parts: string[] = [];
  let node: Element | null = el;
  for (let depth = 0; node && depth < 3 && node.tagName !== "BODY" && node.tagName !== "HTML"; depth++) {
    let part = node.tagName.toLowerCase();
    if (node.id) part += `#${node.id}`;
    const classes = Array.from(node.classList).slice(0, 2);
    if (classes.length) part += `.${classes.join(".")}`;
    const testId = node.getAttribute("data-testid");
    if (testId) part += `[data-testid="${testId}"]`;
    parts.unshift(part);
    if (node.id) break; // an id is unique enough
    node = node.parentElement;
  }
  return parts.join(" > ");
}

export function instrumentClicks() {
  if (typeof document === "undefined") return;
  document.addEventListener(
    "click",
    (event) => {
      const target = event.target;
      if (target instanceof Element) {
        recordBreadcrumb({ category: "ui.click", message: describeElement(target) });
      }
    },
    true, // capture phase: recorded even if the app stops propagation
  );
}

// --- Navigation ------------------------------------------------------------------------

function currentPath(): string {
  return globalThis.location ? globalThis.location.pathname : "";
}

export function instrumentNavigation() {
  if (typeof history === "undefined") return;
  let from = currentPath();

  const record = (to: string) => {
    if (to === from) return;
    recordBreadcrumb({ category: "navigation", message: `${from} → ${to}`, data: { from, to } });
    from = to;
  };

  for (const method of ["pushState", "replaceState"] as const) {
    const original = history[method];
    history[method] = function (this: History, data: unknown, unused: string, url?: string | URL | null) {
      const result = original.call(this, data, unused, url);
      if (url !== undefined && url !== null) {
        try {
          record(new URL(String(url), globalThis.location.href).pathname);
        } catch {
          record(String(url).split(/[?#]/)[0] ?? "");
        }
      }
      return result;
    };
  }
  globalThis.addEventListener("popstate", () => record(currentPath()));
}

// --- Console ----------------------------------------------------------------------------

const CONSOLE_LEVELS = { log: "info", info: "info", warn: "warn", error: "error", debug: "debug" } as const;

function stringify(arg: unknown): string {
  if (typeof arg === "string") return arg;
  if (arg instanceof Error) return `${arg.name}: ${arg.message}`;
  try {
    return JSON.stringify(arg) ?? String(arg);
  } catch {
    return String(arg);
  }
}

/** The SDK's own messages use the console methods saved before this runs, so they are not recorded. */
export function instrumentConsole() {
  for (const method of Object.keys(CONSOLE_LEVELS) as (keyof typeof CONSOLE_LEVELS)[]) {
    const original = console[method];
    console[method] = function (...args: unknown[]) {
      try {
        recordBreadcrumb({ category: "console", level: CONSOLE_LEVELS[method], message: args.map(stringify).join(" ") });
      } catch {
        // never break the page's logging
      }
      original.apply(console, args);
    };
  }
}
