// Calls the backend through Vite's /api proxy (nginx in Docker): same origin.

export class ApiError extends Error {
  status: number;
  /** Field-level problems from the backend's zod validation */
  issues: { path: string; message: string }[];
  /** From a 429's Retry-After header */
  retryAfterSeconds: number | null = null;

  constructor(status: number, message: string, issues: { path: string; message: string }[] = []) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.issues = issues;
  }
}

// Sign-in (backend/src/auth): a short-lived access token, kept ONLY in memory (never in
// localStorage, where an XSS bug could read it), sent as "Authorization: Bearer". The refresh
// token is an httpOnly cookie for /api/auth that JavaScript never sees: POST /api/auth/refresh
// trades it for a new access token (on page load, and when one has expired).

let accessToken: string | null = null;
let onUnauthorized: (() => void) | null = null;
let refreshing: Promise<string | null> | null = null;

export function setAccessToken(token: string | null) {
  accessToken = token;
}

/** Called when the sign-in has ended (no valid refresh cookie any more). */
export function setUnauthorizedHandler(handler: () => void) {
  onUnauthorized = handler;
}

/** A new access token from the refresh cookie, or null. Concurrent callers share one request. */
export function refreshAccessToken(): Promise<string | null> {
  refreshing ??= (async () => {
    try {
      const res = await fetch("/api/auth/refresh", { method: "POST", credentials: "same-origin" });
      const body = res.ok ? ((await res.json()) as { accessToken?: string }) : null;
      accessToken = body?.accessToken ?? null;
      return accessToken;
    } catch {
      return null;
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

export interface ApiOptions {
  method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  body?: unknown;
  signal?: AbortSignal;
}

/** Sign-in routes answer 401 for a wrong password or code: never refresh and retry those */
const SIGN_IN_PATHS = ["/api/auth/login", "/api/auth/register", "/api/auth/verify", "/api/auth/resend-verification", "/api/auth/refresh", "/api/auth/logout", "/api/auth/forgot-password", "/api/auth/reset-password"];

async function send(path: string, options: ApiOptions): Promise<Response> {
  const hasBody = options.body !== undefined;
  const headers: Record<string, string> = {};
  if (hasBody) headers["content-type"] = "application/json";
  if (accessToken) headers["authorization"] = `Bearer ${accessToken}`;
  try {
    return await fetch(path, {
      method: options.method ?? (hasBody ? "POST" : "GET"),
      headers,
      body: hasBody ? JSON.stringify(options.body) : undefined,
      signal: options.signal,
      credentials: "same-origin",
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") throw err;
    throw new ApiError(0, "Cannot reach the Tracewise API. Is the backend running (npm run dev)?");
  }
}

export async function api<T>(path: string, options: ApiOptions = {}): Promise<T> {
  const signInRoute = SIGN_IN_PATHS.includes(path);
  let res = await send(path, options);

  // The access token expired (or was revoked): get a new one once, then try again
  if (res.status === 401 && !signInRoute) {
    if (await refreshAccessToken()) res = await send(path, options);
    if (res.status === 401) onUnauthorized?.();
  }

  const text = await res.text();
  let data: unknown;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null; // e.g. the proxy's HTML error page when the backend is down
  }

  if (!res.ok) {
    const body = (data ?? {}) as { error?: string; issues?: { path: string; message: string }[] };
    const message =
      body.error ?? (res.status >= 500 ? "The Tracewise API had a problem (is the backend running?)" : `Request failed (${res.status})`);
    const error = new ApiError(res.status, message, body.issues ?? []);
    error.retryAfterSeconds = Number(res.headers.get("retry-after")) || null;
    throw error;
  }
  return data as T;
}

/**
 * Opens a long-lived GET (a Server-Sent Events stream) with the access token, refreshing it
 * once on 401 like api(). Returns the open response; the caller reads its body.
 */
export async function openStream(path: string, signal: AbortSignal): Promise<Response> {
  let res = await send(path, { signal });
  if (res.status === 401) {
    if (await refreshAccessToken()) res = await send(path, { signal });
    if (res.status === 401) onUnauthorized?.();
  }
  if (!res.ok || !res.body) throw new ApiError(res.status, `Live updates unavailable (${res.status})`);
  return res;
}

export function toApiError(err: unknown): ApiError {
  if (err instanceof ApiError) return err;
  return new ApiError(0, err instanceof Error ? err.message : String(err));
}
