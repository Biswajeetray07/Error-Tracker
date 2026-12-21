// Reading a connected repo through the GitHub API (Phase 12b). Read-only:
// nothing here changes the repo, and no code is cloned or run on this machine.
//
// Each file in a git tree has a "blob sha": a hash of its content. Same sha =
// same content, so the knowledge base re-reads (and re-summarises, re-embeds)
// only the files whose sha changed since the last build.
import { PermanentAiError } from "../ai/errors.js";
import { github, githubMessage, repoPath, type GitHubResponse } from "../github/client.js";
import { isTestFile } from "./code-map.js";

const CODE_EXTENSIONS = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
const SKIP_FOLDERS = new Set(["node_modules", "dist", "build", "out", "coverage", "vendor"]);
export const MAX_FILE_BYTES = 200_000;
export const MAX_FILES = 400;
/** The user's rules for the fix agent, in the app's root folder (or the repo root) */
export const RULES_FILE = "TRACEWISE.md";
const MAX_RULES_CHARS = 8000;

export interface TreeEntry {
  path: string;
  type: string;
  sha: string;
  size?: number;
}

export interface PickedFile {
  /** Path inside the app ("src/checkout/promo.ts"), as stack traces show it */
  path: string;
  /** Path inside the repo ("shop/src/checkout/promo.ts" when the root folder is "shop") */
  repoPath: string;
  sha: string;
  size: number;
  isTest: boolean;
}

/** The app's source files from a git tree: code only, no generated or vendored folders, no huge files. */
export function pickCodeFiles(entries: TreeEntry[], rootDir: string): { files: PickedFile[]; skipped: number } {
  const prefix = rootDir ? `${rootDir}/` : "";
  const files: PickedFile[] = [];
  let skipped = 0;
  for (const e of entries) {
    if (e.type !== "blob" || !e.path.startsWith(prefix)) continue;
    const path = e.path.slice(prefix.length);
    const parts = path.split("/");
    // Hidden folders (.github, .vscode...) and build output are not the app's code
    if (parts.slice(0, -1).some((p) => p.startsWith(".") || SKIP_FOLDERS.has(p))) continue;
    if (!CODE_EXTENSIONS.test(path) || /\.d\.[cm]?ts$/.test(path) || /\.min\.js$/.test(path)) continue;
    if ((e.size ?? 0) > MAX_FILE_BYTES) {
      skipped++;
      continue;
    }
    files.push({ path, repoPath: e.path, sha: e.sha, size: e.size ?? 0, isTest: isTestFile(path) });
  }
  files.sort((a, b) => a.path.localeCompare(b.path));
  if (files.length > MAX_FILES) {
    skipped += files.length - MAX_FILES;
    files.length = MAX_FILES;
  }
  return { files, skipped };
}

/** The rules file: the one in the root folder wins over the one at the repo root */
export function findRulesFile(entries: TreeEntry[], rootDir: string): TreeEntry | null {
  const blobs = entries.filter((e) => e.type === "blob");
  return (rootDir && blobs.find((e) => e.path === `${rootDir}/${RULES_FILE}`)) || blobs.find((e) => e.path === RULES_FILE) || null;
}

// --- GitHub calls -----------------------------------------------------------------------

/** Throw the right error for a GitHub answer: permanent (token, permissions, not found) or worth retrying */
export function githubFail(what: string, res: GitHubResponse): never {
  const message = githubMessage(res.data);
  const detail = `${what}: GitHub answered ${res.status}${message ? ` (${message})` : ""}`;
  // 401/403/404: token or settings wrong, retrying won't help. 429/5xx: try again later.
  if (res.status === 401) throw new PermanentAiError(`${what}: the GitHub token is invalid or expired. Paste a new one in Settings.`);
  if (res.status === 403 && res.acceptedPermissions === null && /rate limit/i.test(message)) throw new Error(detail);
  if (res.status === 403 || res.status === 404) throw new PermanentAiError(detail);
  throw new Error(detail);
}

/** Latest commit id of a branch */
export async function branchHead(token: string, repo: string, branch: string): Promise<string> {
  const res = await github(token, "GET", repoPath(repo, "branches", branch));
  if (res.status !== 200) githubFail(`Reading branch '${branch}'`, res);
  const sha = (res.data as { commit?: { sha?: string } }).commit?.sha;
  if (!sha) throw new Error(`GitHub returned no commit for branch '${branch}'`);
  return sha;
}

/** Every file in the repo at a commit (path, blob sha, size) */
export async function repoTree(token: string, repo: string, commit: string): Promise<{ entries: TreeEntry[]; truncated: boolean }> {
  const res = await github(token, "GET", `${repoPath(repo, "git", "trees", commit)}?recursive=1`);
  if (res.status !== 200) githubFail("Reading the file list", res);
  const data = res.data as { tree?: TreeEntry[]; truncated?: boolean };
  return { entries: data.tree ?? [], truncated: Boolean(data.truncated) };
}

/** A file's text by its blob sha */
export async function readBlob(token: string, repo: string, sha: string): Promise<string> {
  const res = await github(token, "GET", repoPath(repo, "git", "blobs", sha));
  if (res.status !== 200) githubFail(`Reading file ${sha.slice(0, 7)}`, res);
  const data = res.data as { content?: string; encoding?: string };
  if (data.encoding !== "base64" || typeof data.content !== "string") throw new Error(`Unexpected blob format from GitHub (${data.encoding})`);
  return Buffer.from(data.content, "base64").toString("utf8");
}

export async function readRulesFile(token: string, repo: string, entry: TreeEntry | null): Promise<string | null> {
  if (!entry) return null;
  const text = await readBlob(token, repo, entry.sha);
  return text.length > MAX_RULES_CHARS ? `${text.slice(0, MAX_RULES_CHARS)}\n[... cut at ${MAX_RULES_CHARS} characters]` : text;
}
