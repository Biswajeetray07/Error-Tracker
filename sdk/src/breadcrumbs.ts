import { currentContext, type RequestContext } from "./context.js";
import type { Breadcrumb } from "./types.js";

/** Keep the last 50 actions. Older ones rarely help and make events big. */
const MAX_BREADCRUMBS = 50;
const MAX_MESSAGE = 1000;

/** Breadcrumbs recorded outside any request (startup, background timers) */
const globalBreadcrumbs: Breadcrumb[] = [];

export type BreadcrumbInput = Omit<Breadcrumb, "timestamp"> & { timestamp?: string };

/**
 * Record something that happened ("POST /checkout", "fetch payments → 500").
 * Inside a request it goes to that request only, so two requests running at
 * the same time never mix their breadcrumbs.
 */
export function recordBreadcrumb(crumb: BreadcrumbInput, ctx: RequestContext | undefined = currentContext()) {
  const list = ctx ? ctx.breadcrumbs : globalBreadcrumbs;
  list.push({
    ...crumb,
    timestamp: crumb.timestamp ?? new Date().toISOString(),
    ...(crumb.message !== undefined ? { message: crumb.message.slice(0, MAX_MESSAGE) } : {}),
  });
  if (list.length > MAX_BREADCRUMBS) list.splice(0, list.length - MAX_BREADCRUMBS);
}

export function getBreadcrumbs(ctx: RequestContext | undefined = currentContext()): Breadcrumb[] {
  return [...(ctx ? ctx.breadcrumbs : globalBreadcrumbs)];
}

/** Remove query string, hash and user:password from a URL (they often hold tokens). */
export function safeUrl(url: string): string {
  try {
    const u = new URL(url);
    u.search = "";
    u.hash = "";
    u.username = "";
    u.password = "";
    return u.toString();
  } catch {
    const cut = url.search(/[?#]/);
    return cut === -1 ? url : url.slice(0, cut);
  }
}
