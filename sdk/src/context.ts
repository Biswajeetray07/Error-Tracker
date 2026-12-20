import { AsyncLocalStorage } from "node:async_hooks";
import type { Breadcrumb, User } from "./types.js";

/**
 * Per-request state. AsyncLocalStorage keeps it attached to everything the
 * request does, including code after `await`, so a console.log deep inside a
 * route still knows which request it belongs to.
 */
export interface RequestContext {
  requestId: string;
  breadcrumbs: Breadcrumb[];
  user?: User;
}

export const requestStorage = new AsyncLocalStorage<RequestContext>();

export function currentContext(): RequestContext | undefined {
  return requestStorage.getStore();
}

/** The request ID of the request being handled right now, if any. */
export function getRequestId(): string | undefined {
  return requestStorage.getStore()?.requestId;
}

/** Run `fn` as part of a request (for queues/jobs that carry a request ID). */
export function runWithRequestId<T>(requestId: string, fn: () => T): T {
  return requestStorage.run({ requestId, breadcrumbs: [] }, fn);
}
