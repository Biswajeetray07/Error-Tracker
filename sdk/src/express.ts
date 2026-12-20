import { randomUUID } from "node:crypto";
import { recordBreadcrumb, safeUrl } from "./breadcrumbs.js";
import { captureException } from "./client.js";
import { currentContext, requestStorage, type RequestContext } from "./context.js";
import { REQUEST_ID_HEADER } from "./propagation.js";

// Minimal shapes of Express's req/res, so the SDK does not depend on Express.
interface Req {
  headers: Record<string, string | string[] | undefined>;
  method?: string;
  originalUrl?: string;
  url?: string;
}
interface Res {
  setHeader(name: string, value: string): unknown;
}
type Next = (err?: unknown) => void;

/** Accept a caller's request ID only if it looks like one (no header injection, bounded size) */
const VALID_REQUEST_ID = /^[\w.:-]{1,128}$/;

/** req -> its context, for the error handler (in case the async context was lost on the way) */
const contexts = new WeakMap<object, RequestContext>();

/**
 * First middleware, right after the body parsers:
 *
 *   app.use(express.json());
 *   app.use(Tracewise.requestHandler());
 *
 * Gives every request an ID (or keeps the one an upstream service sent in
 * x-request-id), returns it in the x-request-id response header, and makes it
 * available to every log line and error during the request.
 */
export function requestHandler() {
  return function tracewiseRequestHandler(req: Req, res: Res, next: Next): void {
    const incoming = req.headers[REQUEST_ID_HEADER];
    const requestId = typeof incoming === "string" && VALID_REQUEST_ID.test(incoming) ? incoming : `req_${randomUUID()}`;

    res.setHeader(REQUEST_ID_HEADER, requestId);

    const ctx: RequestContext = { requestId, breadcrumbs: [] };
    contexts.set(req, ctx);
    recordBreadcrumb({ category: "http", message: `${req.method ?? "GET"} ${safeUrl(req.originalUrl ?? req.url ?? "/")}` }, ctx);

    requestStorage.run(ctx, () => next());
  };
}

/**
 * Last middleware, after all routes:
 *
 *   app.use(Tracewise.errorHandler());
 *
 * Reports the error with its request ID, then passes it on to your own error
 * handler (or Express's default 500 page). It must keep 4 parameters: that is
 * how Express knows it is an error handler.
 */
export function errorHandler() {
  return function tracewiseErrorHandler(err: unknown, req: Req, _res: Res, next: Next): void {
    const ctx = currentContext() ?? contexts.get(req);
    captureException(err, { tags: { handled: "no", mechanism: "express" }, ...(ctx ? { context: ctx } : {}) });
    next(err);
  };
}
