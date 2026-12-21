// Minimal GitHub REST client (fetch, no extra dependency).
// Returns the status and body as they are: callers decide what a status means
// (the connection check, for example, expects some 422 answers).

const API = "https://api.github.com";

export interface GitHubResponse {
  status: number;
  data: unknown;
  /** On a 403 for a fine-grained token: the permission GitHub wanted, e.g. "pull_requests=write" */
  acceptedPermissions: string | null;
}

export async function github(token: string, method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", path: string, body?: unknown): Promise<GitHubResponse> {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      "user-agent": "tracewise",
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });

  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { status: res.status, data, acceptedPermissions: res.headers.get("x-accepted-github-permissions") };
}

/** "owner/name" + path segments -> URL path with each segment encoded */
export function repoPath(repo: string, ...segments: string[]): string {
  const [owner, name] = repo.split("/");
  return ["/repos", encodeURIComponent(owner ?? ""), encodeURIComponent(name ?? ""), ...segments.map(encodeURIComponent)].join("/");
}

/** The message GitHub put in an error body, if any */
export function githubMessage(data: unknown): string {
  return typeof data === "object" && data !== null && "message" in data && typeof data.message === "string" ? data.message : "";
}
