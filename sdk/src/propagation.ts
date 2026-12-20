import { createRequire, syncBuiltinESMExports } from "node:module";
import type { ClientRequest, IncomingMessage } from "node:http";
import { recordBreadcrumb, safeUrl } from "./breadcrumbs.js";
import { currentContext, type RequestContext } from "./context.js";

// Request ID propagation: when service "api" (handling request req_123) calls
// service "payments", the outgoing call carries `x-request-id: req_123`.
// payments' requestHandler() picks it up, so the logs and the crash from BOTH
// services share one request ID and the dashboard can show them together.

export const REQUEST_ID_HEADER = "x-request-id";

const MARK = Symbol.for("tracewise.patched");
type Marked = { [MARK]?: true };

/** Wrap global fetch (Node's built-in, used by most modern code). */
export function patchFetch() {
  const original = globalThis.fetch;
  if (typeof original !== "function" || (original as unknown as Marked)[MARK]) return;

  const wrapped = function fetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
    const ctx = currentContext();
    const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
    const url = safeUrl(input instanceof Request ? input.url : String(input));

    if (ctx) {
      // init.headers (if given) replaces the Request's own headers, like fetch() itself does
      const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
      if (!headers.has(REQUEST_ID_HEADER)) headers.set(REQUEST_ID_HEADER, ctx.requestId);
      init = { ...init, headers };
    }

    const started = Date.now();
    return original(input, init).then(
      (res) => {
        recordCall(ctx, "fetch", method, url, res.status, started);
        return res;
      },
      (err: unknown) => {
        recordCall(ctx, "fetch", method, url, undefined, started, err);
        throw err;
      },
    );
  };

  (wrapped as unknown as Marked)[MARK] = true;
  (globalThis as { fetch: typeof fetch }).fetch = wrapped;
}

type AnyFn = (...args: unknown[]) => ClientRequest;
type HttpModule = { request: AnyFn; get: AnyFn } & Marked;

/** Wrap http/https request() and get() (used by axios, got, older SDKs). */
export function patchHttp() {
  const require = createRequire(import.meta.url);
  for (const name of ["node:http", "node:https"]) {
    const mod = require(name) as HttpModule;
    if (mod[MARK]) continue;
    mod[MARK] = true;

    const originalRequest = mod.request;
    mod.request = function tracewiseRequest(this: unknown, ...args: unknown[]) {
      const req = originalRequest.apply(this, args);
      decorate(req, currentContext());
      return req;
    };
    // Node's get() is request() + end(), and end() sends the headers at once:
    // wrapping the original get() would be too late to add one. So do the same
    // two steps here, through the wrapped request().
    mod.get = function tracewiseGet(this: unknown, ...args: unknown[]) {
      const req = mod.request.apply(this, args);
      req.end();
      return req;
    };
  }
  // Make `import { request } from "node:http"` see the wrapped versions too
  syncBuiltinESMExports();
}

function decorate(req: ClientRequest, ctx: RequestContext | undefined) {
  try {
    if (ctx && !req.headersSent && req.getHeader(REQUEST_ID_HEADER) === undefined) {
      req.setHeader(REQUEST_ID_HEADER, ctx.requestId);
    }
    // The Host header includes the port (req.host does not)
    const host = req.getHeader("host") ?? req.host;
    const url = safeUrl(`${req.protocol}//${String(host)}${req.path}`);
    const started = Date.now();
    req.once("response", (res: IncomingMessage) => recordCall(ctx, "http.client", req.method, url, res.statusCode, started));
    req.once("error", (err) => recordCall(ctx, "http.client", req.method, url, undefined, started, err));
  } catch {
    // never break the app's HTTP call
  }
}

function recordCall(
  ctx: RequestContext | undefined,
  category: string,
  method: string,
  url: string,
  status: number | undefined,
  started: number,
  err?: unknown,
) {
  const durationMs = Date.now() - started;
  recordBreadcrumb(
    {
      category,
      message: status !== undefined ? `${method} ${url} → ${status}` : `${method} ${url} failed`,
      level: err || (status !== undefined && status >= 500) ? "error" : status !== undefined && status >= 400 ? "warn" : "info",
      data: {
        method,
        url,
        durationMs,
        ...(status !== undefined ? { status } : {}),
        ...(err ? { error: err instanceof Error ? err.message : String(err) } : {}),
      },
    },
    ctx,
  );
}
