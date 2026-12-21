// The repo's GitHub Actions results for a fix commit (Phase 12d). Read-only.
// The tests run on GitHub's machines, never on this PC (where .env keys live).
import { scrubText } from "tracewise-sdk/scrub";
import { github, repoPath } from "../github/client.js";
import { githubFail } from "./repo.js";

export interface WorkflowRun {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  url: string;
}

/** Workflow runs started by a commit (every workflow the push triggered) */
export async function runsForCommit(token: string, repo: string, sha: string): Promise<WorkflowRun[]> {
  const res = await github(token, "GET", `${repoPath(repo, "actions", "runs")}?head_sha=${sha}&per_page=20`);
  if (res.status !== 200) githubFail("Reading GitHub Actions runs", res);
  const runs = (res.data as { workflow_runs?: { id: number; name?: string; status: string; conclusion: string | null; html_url: string }[] }).workflow_runs ?? [];
  return runs.map((r) => ({ id: r.id, name: r.name ?? "workflow", status: r.status, conclusion: r.conclusion, url: r.html_url }));
}

const PASSED = new Set(["success", "skipped", "neutral"]);

/** All runs finished and passed / one failed / still waiting (no runs yet = waiting) */
export function runsVerdict(runs: { status: string; conclusion: string | null }[]): "pending" | "passed" | "failed" {
  if (runs.length === 0 || runs.some((r) => r.status !== "completed")) return "pending";
  return runs.every((r) => PASSED.has(r.conclusion ?? "")) ? "passed" : "failed";
}

const MAX_OUTPUT_CHARS = 6000;

/**
 * The useful part of a job's log: from the start of the step that failed to
 * its error, without timestamps and colour codes, cut from the top if long.
 */
export function logExcerpt(raw: string, maxChars = MAX_OUTPUT_CHARS): string {
  const lines = raw
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.replace(/^\uFEFF?\d{4}-\d\d-\d\dT[\d:.]+Z ?/, "").replace(/\x1b\[[0-9;]*m/g, ""));
  const lastError = lines.findLastIndex((l) => l.startsWith("##[error]"));
  let from = 0;
  let to = lines.length;
  if (lastError !== -1) {
    to = lastError + 1;
    from = Math.max(0, lines.findLastIndex((l, i) => i < lastError && l.startsWith("##[group]Run ")));
  } else {
    from = Math.max(0, lines.length - 150);
  }
  const text = lines
    .slice(from, to)
    .filter((l) => !l.startsWith("##[endgroup]"))
    .map((l) => l.replace(/^##\[(group|error)\]/, (_, kind: string) => (kind === "error" ? "ERROR: " : "")))
    .join("\n")
    .trim();
  return text.length > maxChars ? `[... earlier output cut]\n${text.slice(-maxChars)}` : text;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface JobInfo {
  id: number;
  name: string;
  conclusion: string | null;
  steps?: { name: string; status: string; conclusion: string | null }[];
}

/**
 * A job's log. GitHub answers with a redirect to a short-lived storage link:
 * follow it by hand, so the GitHub token is never sent to the storage server.
 * Null while the log is not ready (it appears a few seconds after the run ends).
 */
async function downloadLog(token: string, repo: string, jobId: number): Promise<{ text: string | null; status: number }> {
  const res = await fetch(`https://api.github.com${repoPath(repo, "actions", "jobs", String(jobId), "logs")}`, {
    headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "tracewise" },
    redirect: "manual",
    signal: AbortSignal.timeout(15_000),
  });
  const location = res.headers.get("location");
  if (res.status >= 300 && res.status < 400 && location) {
    const log = await fetch(location, { signal: AbortSignal.timeout(30_000) });
    return { text: log.ok ? await log.text() : null, status: log.status };
  }
  return { text: res.status === 200 ? await res.text() : null, status: res.status };
}

/**
 * Why a run failed: the failed step's name and its output (scrubbed of personal
 * data). `readable` is false when GitHub did not give the details even after
 * waiting: the agent then stops instead of guessing.
 */
export async function failedOutput(token: string, repo: string, runId: number): Promise<{ step: string; output: string; readable: boolean }> {
  let lastProblem = "";
  // Job details and logs are ready a few seconds after the run is marked completed
  for (let attempt = 0; attempt < 8; attempt++) {
    if (attempt > 0) await sleep(8000);
    const jobs = await github(token, "GET", `${repoPath(repo, "actions", "runs", String(runId), "jobs")}?per_page=50`);
    if (jobs.status !== 200) githubFail("Reading the failed run's jobs", jobs);
    const list = (jobs.data as { jobs?: JobInfo[] }).jobs ?? [];
    const job = list.find((j) => j.conclusion && !PASSED.has(j.conclusion));
    if (!job) {
      lastProblem = list.length ? `no failed job yet (jobs: ${list.map((j) => `${j.name}=${j.conclusion ?? "?"}`).join(", ")})` : "no jobs listed yet";
      continue;
    }
    const failedStep = job.steps?.find((s) => s.conclusion === "failure");
    const steps = (job.steps ?? []).map((s) => `${s.name}=${s.conclusion ?? s.status}`).join(", ");
    const log = await downloadLog(token, repo, job.id);
    // The log is what the model needs; the step name may lag behind it (give it two more looks)
    if (log.text !== null && (failedStep || attempt >= 2)) {
      return { step: failedStep?.name ?? job.name, output: scrubText(logExcerpt(log.text)), readable: true };
    }
    lastProblem = `job "${job.name}" ${job.conclusion}; steps: ${steps || "none listed"}; log: ${log.text === null ? `not ready (${log.status})` : "ok"}`;
  }
  return { step: "unknown", output: `GitHub did not say why the run failed (${lastProblem}). Open the run on GitHub to see it.`, readable: false };
}
