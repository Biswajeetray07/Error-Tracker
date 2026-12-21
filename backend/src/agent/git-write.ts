// Writing to a connected repo (Phase 12d: Apply). Only after the user clicks
// Apply fix, and only these things:
//   - commits (git objects: they change nothing until a branch points at them)
//   - branches named tracewise/... (created, moved, deleted)
//   - pull requests from those branches
// The main branch is never written: every ref change is refused unless the
// branch name starts with "tracewise/". The user merges the pull request.
import { github, repoPath } from "../github/client.js";
import { githubFail } from "./repo.js";

export const AGENT_BRANCH_PREFIX = "tracewise/";

function assertAgentBranch(branch: string) {
  if (!branch.startsWith(AGENT_BRANCH_PREFIX) || branch.includes("..")) {
    throw new Error(`Refusing to change branch '${branch}': the agent only writes to ${AGENT_BRANCH_PREFIX}... branches`);
  }
}

const refPath = (repo: string, branch: string) => repoPath(repo, "git", "refs", "heads", ...branch.split("/"));

/** A file's text at a commit (null if it does not exist there) */
export async function fileAt(token: string, repo: string, commit: string, path: string): Promise<string | null> {
  const res = await github(token, "GET", `${repoPath(repo, "contents", ...path.split("/"))}?ref=${encodeURIComponent(commit)}`);
  if (res.status === 404) return null;
  if (res.status !== 200) githubFail(`Reading ${path}`, res);
  const data = res.data as { type?: string; content?: string; encoding?: string };
  if (data.type !== "file" || data.encoding !== "base64" || typeof data.content !== "string") return null;
  return Buffer.from(data.content, "base64").toString("utf8");
}

/** A commit on top of `parent` with these files replaced or added. Returns the new commit id. */
export async function commitFiles(
  token: string,
  repo: string,
  input: { parent: string; message: string; files: { path: string; content: string }[] },
): Promise<string> {
  const parent = await github(token, "GET", repoPath(repo, "git", "commits", input.parent));
  if (parent.status !== 200) githubFail("Reading the base commit", parent);
  const baseTree = (parent.data as { tree?: { sha?: string } }).tree?.sha;
  if (!baseTree) throw new Error("GitHub returned no tree for the base commit");

  const tree = await github(token, "POST", repoPath(repo, "git", "trees"), {
    base_tree: baseTree,
    tree: input.files.map((f) => ({ path: f.path, mode: "100644", type: "blob", content: f.content })),
  });
  if (tree.status !== 201) githubFail("Writing the changed files", tree);

  const commit = await github(token, "POST", repoPath(repo, "git", "commits"), {
    message: input.message,
    tree: (tree.data as { sha: string }).sha,
    parents: [input.parent],
  });
  if (commit.status !== 201) githubFail("Creating the commit", commit);
  return (commit.data as { sha: string }).sha;
}

/** Point a tracewise/... branch at a commit, creating it if needed */
export async function pointBranch(token: string, repo: string, branch: string, sha: string): Promise<void> {
  assertAgentBranch(branch);
  const existing = await github(token, "GET", repoPath(repo, "git", "ref", "heads", ...branch.split("/")));
  if (existing.status === 404) {
    const created = await github(token, "POST", repoPath(repo, "git", "refs"), { ref: `refs/heads/${branch}`, sha });
    if (created.status !== 201) githubFail(`Creating branch ${branch}`, created);
    return;
  }
  if (existing.status !== 200) githubFail(`Reading branch ${branch}`, existing);
  const moved = await github(token, "PATCH", refPath(repo, branch), { sha, force: true });
  if (moved.status !== 200) githubFail(`Updating branch ${branch}`, moved);
}

/** Delete a tracewise/... branch (already gone is fine) */
export async function deleteBranch(token: string, repo: string, branch: string): Promise<void> {
  assertAgentBranch(branch);
  const res = await github(token, "DELETE", refPath(repo, branch));
  if (res.status !== 204 && res.status !== 404 && res.status !== 422) githubFail(`Deleting branch ${branch}`, res);
}

export interface PullRequest {
  number: number;
  url: string;
  /** open | closed (a merged PR is closed too) */
  state: string;
  merged: boolean;
  mergedAt: Date | null;
  /** The commit the merge put on the base branch */
  mergeCommit: string | null;
  closedAt: Date | null;
}

function toPull(data: unknown): PullRequest {
  const p = data as {
    number: number;
    html_url: string;
    state: string;
    merged_at?: string | null;
    merge_commit_sha?: string | null;
    closed_at?: string | null;
  };
  return {
    number: p.number,
    url: p.html_url,
    state: p.state,
    merged: Boolean(p.merged_at),
    mergedAt: p.merged_at ? new Date(p.merged_at) : null,
    mergeCommit: p.merge_commit_sha ?? null,
    closedAt: p.closed_at ? new Date(p.closed_at) : null,
  };
}

/** One pull request (read only: Tracewise never merges) */
export async function getPull(token: string, repo: string, number: number): Promise<PullRequest> {
  const res = await github(token, "GET", repoPath(repo, "pulls", String(number)));
  if (res.status !== 200) githubFail(`Reading pull request #${number}`, res);
  return toPull(res.data);
}

/**
 * GitHub's compare status of base...head -> does head contain base?
 * ahead: head = base + more commits; identical: the same commit.
 * behind / diverged: head is missing base.
 */
export function compareContains(status: string): boolean {
  return status === "ahead" || status === "identical";
}

/**
 * Does `release` (a commit, tag or branch) contain `commit`?
 * null: GitHub does not know the release (e.g. "dev" or "shop@1.4.2", or a
 * local commit that was never pushed), so it can't be decided.
 */
export async function releaseContains(token: string, repo: string, commit: string, release: string): Promise<boolean | null> {
  const res = await github(token, "GET", `${repoPath(repo, "compare", `${commit}...${release}`)}?per_page=1`);
  if (res.status === 404 || res.status === 422) return null;
  if (res.status !== 200) githubFail(`Comparing release ${release.slice(0, 12)} with the fix`, res);
  return compareContains(String((res.data as { status?: string }).status ?? ""));
}

/** Open pull requests from a branch of this repo */
export async function openPullsFrom(token: string, repo: string, branch: string): Promise<PullRequest[]> {
  const owner = repo.split("/")[0] ?? "";
  const res = await github(token, "GET", `${repoPath(repo, "pulls")}?state=open&head=${encodeURIComponent(`${owner}:${branch}`)}`);
  if (res.status !== 200) githubFail("Listing pull requests", res);
  return (res.data as unknown[]).map(toPull);
}

export async function openPull(token: string, repo: string, input: { title: string; head: string; base: string; body: string }): Promise<PullRequest> {
  assertAgentBranch(input.head);
  const res = await github(token, "POST", repoPath(repo, "pulls"), input);
  if (res.status !== 201) githubFail("Opening the pull request", res);
  return toPull(res.data);
}

export async function closePull(token: string, repo: string, number: number): Promise<void> {
  const res = await github(token, "PATCH", repoPath(repo, "pulls", String(number)), { state: "closed" });
  if (res.status !== 200) githubFail(`Closing pull request #${number}`, res);
}
