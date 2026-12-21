// Phase 12e: the fix agent's FIX RATE on the demo shop's planted bugs.
//
// For each planted bug (docs/demo-shop-bugs.md):
//   1. crash the running shop (it must run the latest main, with all 5 bugs)
//   2. wait for the issue and its AI analysis, like a real crash
//   3. preview: "Fix the error" (plan, patch, 10 safety checks)
//   4. Apply: branch, GitHub Actions (up to 3 attempts), pull request
//   5. HIDDEN TESTS: build the shop from the agent's branch on this PC and send
//      it real requests (scripts/lib/hidden-tests.ts, never in the shop's repo):
//      the right answers per the shop's rules, and working requests unchanged
// A bug counts as FIXED only if the pull request was opened (CI green) AND every
// hidden check passes. Afterwards the PRs are closed and the branches deleted,
// so main keeps all 5 bugs and the run can be repeated.
//
// The agent's code runs on this PC only inside the shop copy, with no secrets in
// its environment (no .env, only PATH and system folders).
//
//   npm run test:agent                 all 5 bugs (~20-40 min, mostly AI rate limits + CI)
//   npm run test:agent -- --only 3,4   some bugs
//   npm run test:agent -- --keep       leave the pull requests open
import { spawn, type ChildProcess } from "node:child_process";
import { Types } from "mongoose";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { startApply, watchFix } from "../src/agent/apply.js";
import { runsForCommit } from "../src/agent/ci.js";
import { closePull, deleteBranch } from "../src/agent/git-write.js";
import { markFixFailed, prepareFix } from "../src/agent/preview.js";
import { branchHead, readBlob, repoTree } from "../src/agent/repo.js";
import { sleep } from "../src/ai/retry.js";
import { aiConfig, config } from "../src/config.js";
import { connectDB, disconnectDB } from "../src/db.js";
import { decryptSecret } from "../src/github/secrets.js";
import { EventModel, FixModel, IssueModel, ProjectModel } from "../src/models/index.js";
import { Checks } from "./lib/client.js";
import { PLANTED_BUGS, UNCHANGED, type HiddenCheck, type PlantedBug, type ShopRequest } from "./lib/hidden-tests.js";

const args = process.argv.slice(2);
const keep = args.includes("--keep");
const onlyArg = args[args.indexOf("--only") + 1];
const only = args.includes("--only") && onlyArg ? new Set(onlyArg.split(",").map(Number)) : null;
const name = "Demo Shop";

const SHOP_URL = process.env["SHOP_URL"] ?? "http://localhost:5003";
const SHOP_DIR = path.resolve(process.env["SHOP_DIR"] ?? path.join(process.cwd(), "..", "..", "tracewise-demo-shop"));
/** Copies of the agent's branches go here: inside the shop folder, so they use its node_modules */
const EVAL_DIR = path.join(SHOP_DIR, ".tracewise-eval");
const EVAL_PORT = Number(process.env["EVAL_PORT"] ?? 5013);
const AI_WAIT_MS = 4 * 60_000;

const log = (line: string) => console.log(`  ${line}`);

interface Outcome {
  bug: PlantedBug;
  preview: string;
  apply: string;
  hidden: string;
  fixed: boolean;
  seconds: number;
  prUrl?: string;
}

async function send(base: string, request: ShopRequest): Promise<{ status: number; body: unknown }> {
  const res = await fetch(`${base}${request.path}`, {
    method: request.method,
    headers: { "content-type": "application/json" },
    body: request.body === undefined ? undefined : JSON.stringify(request.body),
    signal: AbortSignal.timeout(10_000),
  });
  const text = await res.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    // not JSON: keep the text
  }
  return { status: res.status, body };
}

/** One hidden check: status, and the whole body when one is expected */
async function runCheck(base: string, check: HiddenCheck): Promise<{ ok: boolean; got: string }> {
  try {
    const answer = await send(base, check.request);
    const ok = answer.status === check.status && (check.body === undefined || isDeepStrictEqual(answer.body, check.body));
    return { ok, got: `${answer.status} ${JSON.stringify(answer.body).slice(0, 160)}` };
  } catch (err) {
    return { ok: false, got: err instanceof Error ? err.message : String(err) };
  }
}

/** Only what Node needs to run: none of Tracewise's keys reach the agent's code */
function plainEnv(port: number): NodeJS.ProcessEnv {
  const allowed = new Set(["PATH", "SYSTEMROOT", "WINDIR", "TEMP", "TMP", "HOME", "USERPROFILE", "COMSPEC"]);
  const env: NodeJS.ProcessEnv = { PORT: String(port), NODE_ENV: "test" };
  for (const [key, value] of Object.entries(process.env)) if (allowed.has(key.toUpperCase())) env[key] = value;
  return env;
}

/** Start the shop from a copy of the agent's branch and wait until it answers */
async function startShopCopy(dir: string): Promise<{ child: ChildProcess; output: () => string }> {
  const tsx = path.join(SHOP_DIR, "node_modules", "tsx", "dist", "cli.mjs");
  const child = spawn(process.execPath, [tsx, "src/server.ts"], { cwd: dir, env: plainEnv(EVAL_PORT), stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  child.stdout?.on("data", (d: Buffer) => (output += d.toString()));
  child.stderr?.on("data", (d: Buffer) => (output += d.toString()));
  let exited = false;
  child.on("exit", () => (exited = true));

  const started = Date.now();
  for (;;) {
    if (exited) throw new Error(`The shop built from the agent's branch did not start:\n${output.slice(-1500)}`);
    try {
      await send(`http://127.0.0.1:${EVAL_PORT}`, { method: "POST", path: "/checkout", body: { cartId: "c1" } });
      return { child, output: () => output };
    } catch {
      if (Date.now() - started > 40_000) {
        child.kill();
        throw new Error(`The shop built from the agent's branch did not answer on port ${EVAL_PORT} within 40 s:\n${output.slice(-1500)}`);
      }
      await sleep(500);
    }
  }
}

async function stopShopCopy(child: ChildProcess) {
  if (child.exitCode !== null) return;
  await new Promise<void>((resolve) => {
    child.once("exit", () => resolve());
    child.kill();
    setTimeout(resolve, 5000);
  });
}

async function main() {
  if (!aiConfig.summaries || !aiConfig.embeddings) throw new Error("Set LLM_API_KEY, LLM_MODEL and VOYAGE_API_KEY in backend/.env first.");
  if (!config.SECRETS_KEY) throw new Error("Set SECRETS_KEY in backend/.env first.");
  if (!existsSync(path.join(SHOP_DIR, "node_modules", "tsx"))) throw new Error(`No demo shop with node_modules at ${SHOP_DIR} (set SHOP_DIR, or run npm install there).`);
  await connectDB();

  const project = await ProjectModel.findOne({ name, github: { $exists: true } }).select("+github.tokenEncrypted").lean();
  if (!project?.github) throw new Error(`No project named "${name}" with a connected GitHub repo.`);
  const gh = project.github;
  const token = decryptSecret(gh.tokenEncrypted, config.SECRETS_KEY);
  const bugs = PLANTED_BUGS.filter((b) => !only || only.has(b.id));
  const checks = new Checks();
  const outcomes: Outcome[] = [];

  // Copies of the agent's branches must never be committed to the shop by accident
  const exclude = path.join(SHOP_DIR, ".git", "info", "exclude");
  if (existsSync(exclude) && !readFileSync(exclude, "utf8").includes(".tracewise-eval")) appendFileSync(exclude, "\n.tracewise-eval/\n");

  console.log(`Fix rate on ${gh.repo} (${gh.branch}): bugs ${bugs.map((b) => b.id).join(", ")}${keep ? " (pull requests kept open)" : ""}\n`);

  // --- 0. Baseline: the running shop is today's main, with every bug -----------------------
  console.log("0. Baseline (the shop on " + SHOP_URL + ")");
  const mainHead = await branchHead(token, gh.repo, gh.branch);
  for (const check of UNCHANGED) {
    const result = await runCheck(SHOP_URL, check).catch(() => ({ ok: false, got: "no answer" }));
    if (!result.ok) throw new Error(`The running shop answers "${check.name}" wrongly (${result.got}). Is it running on ${SHOP_URL}?`);
  }
  log(`working requests answer as expected (${UNCHANGED.length}); ${gh.branch} is ${mainHead.slice(0, 7)}`);

  const issues = new Map<number, string>();
  for (const bug of bugs) {
    const started = new Date();
    const answer = await send(SHOP_URL, bug.trigger);
    if (answer.status !== 500) {
      throw new Error(
        `Bug ${bug.id} (${bug.name}) does not crash the running shop (got ${answer.status}). ` +
          `The shop's main must have all 5 bugs: revert any merged fix PR on GitHub, then git pull and restart the shop.`,
      );
    }
    const event = await waitForEvent(project._id, bug.crash, started);
    if (!event) throw new Error(`Bug ${bug.id}'s crash did not reach Tracewise within 60 s. Are the API and worker running?`);
    if (event.release !== mainHead) {
      throw new Error(
        `The running shop is release ${event.release?.slice(0, 7) ?? "-"}, but ${gh.branch} on GitHub is ${mainHead.slice(0, 7)}: ` +
          "git pull in the shop and restart it (npm start), then run this again.",
      );
    }
    issues.set(bug.id, String(event.issueId));
    log(`bug ${bug.id} crashes -> issue ${event.issueId}`);
  }
  checks.check(`all ${bugs.length} planted bugs crash the shop on ${gh.branch}`, bugs.length, issues.size);

  // --- 1-5. Each bug: preview, apply, hidden tests ---------------------------------------
  for (const bug of bugs) {
    console.log(`\nBug ${bug.id}: ${bug.name}`);
    const issueId = issues.get(bug.id)!;
    const started = Date.now();
    const outcome: Outcome = { bug, preview: "-", apply: "-", hidden: "-", fixed: false, seconds: 0 };
    outcomes.push(outcome);
    /** Set once a pull request exists: closed and deleted at the end, whatever happens */
    let cleanup: (() => Promise<void>) | null = null;
    try {
      await waitForAnalysis(issueId);
      if (await FixModel.exists({ issueId, status: { $in: ["applying", "testing"] } })) throw new Error("a fix for this issue is being applied on the issue page: cancel it first");

      // Like clicking "Fix the error"
      await FixModel.updateMany({ issueId, status: { $in: ["preparing", "ready"] } }, { $set: { status: "replaced" }, $unset: { progress: 1 } });
      const attempt = (await FixModel.countDocuments({ issueId })) + 1;
      const created = await FixModel.create({ projectId: project._id, issueId, status: "preparing", progress: "Starting", attempt });
      const fixId = created._id.toString();
      const previewStarted = Date.now();
      const result = await prepareFix(fixId, log).catch(async (err: unknown) => {
        await markFixFailed(fixId, err instanceof Error ? err.message : String(err));
        return "failed";
      });
      const previewed = (await FixModel.findById(fixId).lean())!;
      const previewSeconds = Math.round((Date.now() - previewStarted) / 1000);
      if (result !== "ready" || previewed.status !== "ready") {
        outcome.preview = `no safe fix (${previewSeconds} s): ${previewed.failures?.[0] ?? result}`;
        continue;
      }
      outcome.preview = `ready in ${previewSeconds} s (${previewed.rejected?.length ?? 0} drafts sent back)`;
      log(`plan: ${(previewed.plan as { approach?: string } | undefined)?.approach ?? "-"}`);

      // Like clicking "Apply now", then the worker's apply + watch jobs
      await FixModel.updateOne({ _id: fixId, status: "ready" }, { $set: { status: "applying", appliedAt: new Date() } });
      let step = await startApply(fixId, log);
      while (!step.done) {
        await sleep(step.watchInMs);
        step = await watchFix(fixId, log);
      }
      const applied = (await FixModel.findById(fixId).lean())!;
      const attempts = applied.runs?.length ?? 0;
      if (applied.status !== "pr_ready" || !applied.prNumber) {
        outcome.apply = `${applied.status} after ${attempts} CI attempt(s): ${applied.failures?.[0] ?? step.result}`;
        if (applied.fixBranch && !keep) await deleteBranch(token, gh.repo, applied.fixBranch).catch(() => {});
        continue;
      }
      outcome.apply = `PR #${applied.prNumber}, CI green on attempt ${attempts}`;
      outcome.prUrl = applied.prUrl ?? undefined;
      const commit = applied.runs?.at(-1)?.commit;
      if (!commit) throw new Error("the fix has no commit");
      const prNumber = applied.prNumber;
      cleanup = () => closeAndDelete(fixId, prNumber, commit, applied.fixBranch ?? null);

      // Hidden tests on the shop built from the agent's commit
      const results = await hiddenTests(bug, commit);
      const passed = results.filter((r) => r.ok).length;
      for (const r of results) log(`${r.ok ? "PASS" : "FAIL"} hidden: ${r.name}${r.ok ? "" : ` -> got ${r.got}`}`);
      outcome.hidden = `${passed}/${results.length}`;
      outcome.fixed = passed === results.length;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (outcome.apply === "-") outcome.apply = `error: ${message}`;
      else if (outcome.hidden === "-") outcome.hidden = `error: ${message}`;
      log(`error: ${message}`);
    } finally {
      if (cleanup && !keep) await cleanup().catch((err: Error) => log(`clean-up failed: ${err.message}`));
      outcome.seconds = Math.round((Date.now() - started) / 1000);
    }
  }

  // --- Result --------------------------------------------------------------------------
  const mainAfter = await branchHead(token, gh.repo, gh.branch);
  checks.check(`${gh.branch} unchanged (the agent never merges)`, mainHead, mainAfter);
  console.log("");
  const failed = checks.report();

  console.log("\nBug | preview | apply (GitHub Actions) | hidden tests | fixed | time");
  for (const o of outcomes) {
    console.log(`${o.bug.id} ${o.bug.name} | ${o.preview} | ${o.apply} | ${o.hidden} | ${o.fixed ? "YES" : "no"} | ${o.seconds} s`);
  }
  const fixed = outcomes.filter((o) => o.fixed).length;
  console.log(`\nFix rate: fixed ${fixed} of ${outcomes.length} planted bugs (pull request with green CI AND every hidden test passing)`);
  console.log(`Model: ${aiConfig.agentModel}`);

  process.exitCode = failed ? 1 : 0;
  await disconnectDB();

  // --- helpers that need the project ----------------------------------------------------

  async function waitForAnalysis(issueId: string) {
    const started = Date.now();
    for (;;) {
      const issue = await IssueModel.findById(issueId, { ai: 1 }).lean();
      const status = issue?.ai?.status;
      // A new issue gets its "pending" status a moment after the crash is stored
      const settled = status ? status !== "pending" : Date.now() - started > 15_000;
      if (settled || Date.now() - started > AI_WAIT_MS) {
        log(`AI analysis: ${status ?? "none"}`);
        return;
      }
      await sleep(5000);
    }
  }

  async function hiddenTests(bug: PlantedBug, commit: string): Promise<(HiddenCheck & { ok: boolean; got: string })[]> {
    const dir = path.join(EVAL_DIR, `bug${bug.id}-${commit.slice(0, 7)}`);
    rmSync(dir, { recursive: true, force: true });
    const { entries } = await repoTree(token, gh!.repo, commit);
    const root = gh!.rootDir ? `${gh!.rootDir}/` : "";
    const wanted = entries.filter(
      (e) => e.type === "blob" && e.path.startsWith(root) && /^(package\.json|tsconfig[^/]*\.json|src\/.+)$/.test(e.path.slice(root.length)),
    );
    for (const entry of wanted) {
      const file = path.join(dir, entry.path.slice(root.length));
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, await readBlob(token, gh!.repo, entry.sha));
    }
    log(`built the shop from ${commit.slice(0, 7)} (${wanted.length} files) on port ${EVAL_PORT}`);

    const { child } = await startShopCopy(dir);
    try {
      const base = `http://127.0.0.1:${EVAL_PORT}`;
      const out: (HiddenCheck & { ok: boolean; got: string })[] = [];
      for (const check of [...bug.hidden, ...UNCHANGED.map((c) => ({ ...c, name: `unchanged: ${c.name}` }))]) {
        out.push({ ...check, ...(await runCheck(base, check)) });
      }
      return out;
    } finally {
      await stopShopCopy(child);
      rmSync(dir, { recursive: true, force: true });
    }
  }

  /** Opening the PR starts a second CI run: let it finish, so no red runs are left behind */
  async function waitForCommitRuns(commit: string) {
    const started = Date.now();
    for (;;) {
      const runs = await runsForCommit(token, gh!.repo, commit);
      const allDone = runs.every((r) => r.status === "completed");
      if ((runs.length >= 2 && allDone) || (allDone && Date.now() - started > 60_000) || Date.now() - started > 5 * 60_000) return;
      await sleep(10_000);
    }
  }

  async function closeAndDelete(fixId: string, prNumber: number, commit: string, branch: string | null) {
    log("waiting for the pull request's own CI run before cleaning up");
    await waitForCommitRuns(commit);
    await closePull(token, gh!.repo, prNumber);
    if (branch) await deleteBranch(token, gh!.repo, branch);
    await FixModel.updateOne({ _id: fixId, status: { $in: ["pr_ready", "closed"] } }, { $set: { status: "cancelled" }, $unset: { progress: 1 } });
    log(`closed pull request #${prNumber} and deleted ${branch} (test clean-up)`);
  }
}

async function waitForEvent(projectId: Types.ObjectId, crash: RegExp, since: Date) {
  const started = Date.now();
  while (Date.now() - started < 60_000) {
    const event = await EventModel.findOne({ projectId, message: crash, receivedAt: { $gte: new Date(since.getTime() - 1000) } })
      .sort({ receivedAt: -1 })
      .lean();
    if (event) return event;
    await sleep(1000);
  }
  return null;
}

main().catch(async (err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
  await disconnectDB();
});
