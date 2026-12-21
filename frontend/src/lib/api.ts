// Calls the backend through Vite's /api proxy (same origin, so the httpOnly
// session cookie is sent automatically; JavaScript never sees it).

export class ApiError extends Error {
  status: number;
  /** Field-level problems from the backend's zod validation */
  issues: { path: string; message: string }[];

  constructor(status: number, message: string, issues: { path: string; message: string }[] = []) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.issues = issues;
  }
}

let onUnauthorized: (() => void) | null = null;

/** Called when the session has expired (any dashboard call answers 401). */
export function setUnauthorizedHandler(handler: () => void) {
  onUnauthorized = handler;
}

export interface ApiOptions {
  method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  body?: unknown;
  signal?: AbortSignal;
}

export async function api<T>(path: string, options: ApiOptions = {}): Promise<T> {
  const hasBody = options.body !== undefined;
  let res: Response;
  try {
    res = await fetch(path, {
      method: options.method ?? (hasBody ? "POST" : "GET"),
      headers: hasBody ? { "content-type": "application/json" } : {},
      body: hasBody ? JSON.stringify(options.body) : undefined,
      signal: options.signal,
      credentials: "same-origin",
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") throw err;
    throw new ApiError(0, "Cannot reach the Tracewise API. Is the backend running (npm run dev)?");
  }

  const text = await res.text();
  let data: unknown;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null; // e.g. the proxy's HTML error page when the backend is down
  }

  if (!res.ok) {
    if (res.status === 401 && !path.startsWith("/api/auth/")) onUnauthorized?.();
    const body = (data ?? {}) as { error?: string; issues?: { path: string; message: string }[] };
    const message =
      body.error ?? (res.status >= 500 ? "The Tracewise API had a problem (is the backend running?)" : `Request failed (${res.status})`);
    throw new ApiError(res.status, message, body.issues ?? []);
  }
  return data as T;
}

export function toApiError(err: unknown): ApiError {
  if (err instanceof ApiError) return err;
  return new ApiError(0, err instanceof Error ? err.message : String(err));
}
