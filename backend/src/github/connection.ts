// Connecting a project to its GitHub repo (Phase 12a): input checks and the
// "is everything the fix agent needs in place?" check.
import { github, githubMessage, repoPath, type GitHubResponse } from "./client.js";

// --- Input checks (pure, unit tested) ---------------------------------------------

const REPO_PATTERN = /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/;

/** "owner/name", "https://github.com/owner/name(.git)" -> "owner/name"; anything else -> null */
export function parseRepo(input: string): string | null {
  const repo = input
    .trim()
    .replace(/^https?:\/\/(www\.)?github\.com\//i, "")
    .replace(/\/+$/, "")
    .replace(/\.git$/i, "");
  return REPO_PATTERN.test(repo) ? repo : null;
}

/** Folder of the app inside the repo: "/", "" or "./" -> "" (repo root); "demo-app/" -> "demo-app". null if unsafe. */
export function normalizeRootDir(input: string): string | null {
  const parts = input
    .trim()
    .replace(/\\/g, "/")
    .split("/")
    .filter((p) => p !== "" && p !== ".");
  if (parts.some((p) => p === ".." || /[:*?"<>|]/.test(p))) return null;
  return parts.join("/");
}

/** Simplified git branch-name rules */
export function isValidBranch(name: string): boolean {
  return (
    /^[A-Za-z0-9._/-]{1,200}$/.test(name) &&
    !name.includes("..") &&
    !name.includes("//") &&
    !name.startsWith("/") &&
    !name.endsWith("/") &&
    !name.endsWith(".lock")
  );
}

/** Fine-grained ("github_pat_") or classic ("ghp_") personal access token */
export function looksLikeGitHubToken(token: string): boolean {
  return /^(github_pat_|ghp_)[A-Za-z0-9_]{20,}$/.test(token);
}

// --- The connection check ---------------------------------------------------------

export interface CheckItem {
  name: string;
  ok: boolean;
  detail: string;
}

export interface ConnectionCheck {
  ok: boolean;
  items: CheckItem[];
  checkedAt: Date;
}

/** A permission the fix agent needs, as GitHub names it in the token settings */
const PERMISSION_NAMES: Record<string, string> = {
  contents: "Contents: Read and write",
  pull_requests: "Pull requests: Read and write",
  actions: "Actions: Read",
};

function missingPermission(res: GitHubResponse, fallback: string): string {
  // e.g. "pull_requests=write" -> "Pull requests: Read and write"
  const wanted = res.acceptedPermissions?.split(/[=,; ]/)[0];
  return `Token lacks '${(wanted && PERMISSION_NAMES[wanted]) ?? fallback}'`;
}

function unexpected(res: GitHubResponse): string {
  const message = githubMessage(res.data);
  return `Could not verify (GitHub answered ${res.status}${message ? `: ${message}` : ""})`;
}

/**
 * Checks, without changing anything in the repo:
 *  1. the repo is readable          2. the branch exists
 *  3. the root folder has a package.json
 *  4. Actions can be read and a workflow exists (the agent waits for its result)
 *  5. Contents: write   6. Pull requests: write
 * 5 and 6 send requests GitHub must REJECT: with the permission the answer is
 * 422 (invalid input), without it 403. Nothing is created either way.
 */
export async function checkConnection(token: string, repo: string, branch: string, rootDir: string): Promise<ConnectionCheck> {
  const items: CheckItem[] = [];
  const done = () => ({ ok: items.every((i) => i.ok), items, checkedAt: new Date() });

  // 1. Repository
  const repoRes = await github(token, "GET", repoPath(repo));
  if (repoRes.status !== 200) {
    const detail =
      repoRes.status === 401
        ? "Token is invalid or expired"
        : repoRes.status === 404
          ? "Repository not found, or the token has no access to it (a fine-grained token must list this repository)"
          : unexpected(repoRes);
    items.push({ name: "Repository readable", ok: false, detail });
    return done();
  }
  const info = repoRes.data as { private?: boolean; default_branch?: string };
  items.push({ name: "Repository readable", ok: true, detail: `${repo} (${info.private ? "private" : "public"})` });

  // 2. Branch
  const branchRes = await github(token, "GET", repoPath(repo, "branches", branch));
  items.push(
    branchRes.status === 200
      ? { name: "Branch exists", ok: true, detail: branch }
      : {
          name: "Branch exists",
          ok: false,
          detail: branchRes.status === 404 ? `Branch '${branch}' not found (the default branch is '${info.default_branch ?? "?"}')` : unexpected(branchRes),
        },
  );

  // 3. Root folder
  const where = rootDir || "/";
  const pkgRes = await github(token, "GET", `${repoPath(repo, "contents", ...(rootDir ? rootDir.split("/") : []), "package.json")}?ref=${encodeURIComponent(branch)}`);
  items.push(
    pkgRes.status === 200
      ? { name: "App found in root folder", ok: true, detail: `${rootDir ? `${rootDir}/` : ""}package.json` }
      : {
          name: "App found in root folder",
          ok: false,
          detail: pkgRes.status === 404 ? `No package.json in '${where}' on '${branch}': is the root folder right?` : unexpected(pkgRes),
        },
  );

  // 4. Actions: read + a workflow exists
  const wfRes = await github(token, "GET", `${repoPath(repo, "actions", "workflows")}?per_page=20`);
  if (wfRes.status === 200) {
    const workflows = ((wfRes.data as { workflows?: { name?: string; state?: string }[] }).workflows ?? []).filter((w) => w.state === "active");
    items.push(
      workflows.length > 0
        ? { name: "GitHub Actions workflow", ok: true, detail: workflows.map((w) => w.name ?? "?").join(", ") }
        : { name: "GitHub Actions workflow", ok: false, detail: "No active workflow: add one that runs your tests (.github/workflows/*.yml)" },
    );
  } else {
    items.push({
      name: "GitHub Actions workflow",
      ok: false,
      detail: wfRes.status === 403 ? missingPermission(wfRes, PERMISSION_NAMES["actions"]!) : unexpected(wfRes),
    });
  }

  // 5. Contents: write (a branch pointing at a commit that cannot exist)
  const refRes = await github(token, "POST", repoPath(repo, "git", "refs"), {
    ref: "refs/heads/tracewise/permission-check",
    sha: "0000000000000000000000000000000000000000",
  });
  items.push(
    refRes.status === 422
      ? { name: "Can create branches", ok: true, detail: "Contents: write" }
      : {
          name: "Can create branches",
          ok: false,
          detail: refRes.status === 403 ? missingPermission(refRes, PERMISSION_NAMES["contents"]!) : unexpected(refRes),
        },
  );

  // 6. Pull requests: write (a pull request from a branch that does not exist)
  const prRes = await github(token, "POST", repoPath(repo, "pulls"), {
    title: "Tracewise permission check",
    head: "tracewise/permission-check-does-not-exist",
    base: branch,
  });
  items.push(
    prRes.status === 422
      ? { name: "Can open pull requests", ok: true, detail: "Pull requests: write" }
      : {
          name: "Can open pull requests",
          ok: false,
          detail: prRes.status === 403 ? missingPermission(prRes, PERMISSION_NAMES["pull_requests"]!) : unexpected(prRes),
        },
  );

  return done();
}
