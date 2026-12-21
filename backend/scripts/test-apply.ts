// Acceptance test for the fix agent's Apply (Phase 12d-1). WRITES TO GITHUB:
// it creates tracewise/fix-... branches and pull requests in the connected
// repo, then closes them and deletes the branches (main is never touched).
//
//   npm run test:apply                    (project "Demo Shop", the SPRING20 crash)
//   npm run test:apply -- --skip-retry    (part A only)
//   npm run test:apply -- --keep          (leave the last pull request open to look at)
//
// Part A: preview -> Apply -> GitHub Actions green on attempt 1 -> pull request.
// Part B: the same, but the first commit gets a test that fails on purpose,
//         so GitHub Actions goes red and the agent must repair it (attempt 2).
//
// Needs what test:preview needs. The API, worker and Redis are not needed: the
// agent runs inside this script. Takes about 5-8 minutes (GitHub Actions runs).
import { startApply, watchFix } from "../src/agent/apply.js";
import { runsForCommit } from "../src/agent/ci.js";
import { diffLines } from "../src/agent/diff.js";
import { closePull, deleteBranch, openPullsFrom } from "../src/agent/git-write.js";
import { markFixFailed, prepareFix } from "../src/agent/preview.js";
import { branchHead } from "../src/agent/repo.js";
import { sleep } from "../src/ai/retry.js";
import { aiConfig, config } from "../src/config.js";
import { connectDB, disconnectDB } from "../src/db.js";
import { github, repoPath } from "../src/github/client.js";
import { decryptSecret } from "../src/github/secrets.js";
import { EventModel, FixModel, IssueModel, ProjectModel } from "../src/models/index.js";
import { Checks } from "./lib/client.js";

const args = process.argv.slice(2);
const keep = args.includes("--keep");
const skipRetry = args.includes("--skip-retry");
const name = args.find((a) => !a.startsWith("--")) ?? "Demo Shop";

const BROKEN_TEST = [
  "",
  'describe("tracewise retry check", () => {',
  '  it("fails on purpose", () => {',
  "    expect(1 + 1).toBe(3);",
  "  });",
  "});",
  "",
].join("\n");

const log = (line: string) => console.log(`  ${line}`);

async function main() {
  if (!aiConfig.summaries || !aiConfig.embeddings) throw new Error("Set LLM_API_KEY, LLM_MODEL and VOYAGE_API_KEY in backend/.env first.");
  if (!config.SECRETS_KEY) throw new Error("Set SECRETS_KEY in backend/.env first.");
  await connectDB();
  const project = await ProjectModel.findOne({ name, github: { $exists: true } }).select("+github.tokenEncrypted").lean();
  if (!project?.github) throw new Error(`No project named "${name}" with a connected GitHub repo.`);
  const gh = project.github;
  const token = decryptSecret(gh.tokenEncrypted, config.SECRETS_KEY);
  const toRepo = (p: string) => (gh.rootDir ? `${gh.rootDir}/${p}` : p);

  const event = await EventModel.findOne({ projectId: project._id, message: /reading 'percent'/ }).sort({ timestamp: -1 }).lean();
  if (!event) throw new Error("No SPRING20 crash yet: send bug 1 from docs/demo-shop-bugs.md first.");
  const issue = (await IssueModel.findById(event.issueId).lean())!;
  console.log(`Project "${name}": ${gh.repo} (${gh.branch})\nIssue: ${issue.title}\n`);
  if (await FixModel.exists({ issueId: issue._id, status: { $in: ["applying", "testing"] } })) {
    throw new Error("A fix for this issue is being applied (issue page): wait for it or cancel it, then run this again.");
  }

  const mainBefore = await branchHead(token, gh.repo, gh.branch);
  const c = new Checks();
  const cleanups: { fixId: string; branch: string }[] = [];

  /** A fresh preview, like clicking "Fix the error" */
  async function preview(): Promise<string> {
    await FixModel.updateMany({ issueId: issue._id, status: { $in: ["preparing", "ready"] } }, { $set: { status: "replaced" }, $unset: { progress: 1 } });
    const attempt = (await FixModel.countDocuments({ issueId: issue._id })) + 1;
    const fix = await FixModel.create({ projectId: project!._id, issueId: issue._id, status: "preparing", progress: "Starting", attempt });
    const fixId = fix._id.toString();
    const result = await prepareFix(fixId, log).catch(async (err: unknown) => {
      await markFixFailed(fixId, err instanceof Error ? err.message : String(err));
      throw err;
    });
    if (result !== "ready") throw new Error(`The preview was not ready (${result}): run npm run test:preview to see why`);
    return fixId;
  }

  /** Like clicking "Apply now", then the worker's apply + watch jobs, one after another */
  async function apply(fixId: string) {
    await FixModel.updateOne({ _id: fixId, status: "ready" }, { $set: { status: "applying", appliedAt: new Date() } });
    const started = Date.now();
    let step = await startApply(fixId, log);
    while (!step.done) {
      await sleep(step.watchInMs);
      step = await watchFix(fixId, log);
    }
    log(`-> ${step.result} (${Math.round((Date.now() - started) / 1000)} s)`);
    const fix = (await FixModel.findById(fixId).lean())!;
    if (fix.fixBranch) cleanups.push({ fixId, branch: fix.fixBranch });
    return fix;
  }

  async function checkPullRequest(part: string, fix: Awaited<ReturnType<typeof apply>>) {
    c.check(`${part}: pull request opened`, "pr_ready", fix.status);
    if (fix.status !== "pr_ready" || !fix.prNumber) {
      for (const f of fix.failures ?? []) log(`failure: ${f}`);
      return;
    }
    console.log(`  Pull request: ${fix.prUrl}`);
    const pr = await github(token, "GET", repoPath(gh.repo, "pulls", String(fix.prNumber)));
    const data = pr.data as { state: string; base: { ref: string }; head: { ref: string }; body: string };
    c.check(`${part}: PR is open`, "open", data.state);
    c.check(`${part}: PR targets ${gh.branch}`, gh.branch, data.base.ref);
    c.check(`${part}: PR comes from the agent's branch`, `tracewise/fix-${issue._id.toString()}`, data.head.ref);
    c.check(`${part}: PR body links the Tracewise issue`, true, data.body.includes(`/issues/${issue._id.toString()}`));
    const files = await github(token, "GET", repoPath(gh.repo, "pulls", String(fix.prNumber), "files"));
    const changed = (files.data as { filename: string }[]).map((f) => f.filename).sort();
    c.check(`${part}: PR changes exactly the approved files`, JSON.stringify(fix.files.map((f) => toRepo(f.path!)).sort()), JSON.stringify(changed));
  }

  try {
    // --- Part A: green on the first attempt ----------------------------------------------------
    console.log("Part A: preview, then Apply");
    const a = await apply(await preview());
    for (const r of a.runs ?? []) log(`attempt ${r.attempt}: ${r.status} ${r.runUrl ?? ""}`);
    c.check("A: tests passed on attempt 1", "passed", a.runs?.[0]?.status ?? null);
    if (a.runs?.[0]?.status === "failed") log(`attempt 1 output:\n${a.runs[0].output ?? "(none)"}`);
    await checkPullRequest("A", a);

    if (!skipRetry) {
      if (a.prNumber) await closeAndDelete(a._id.toString(), a.prNumber);

      // --- Part B: a broken first commit; the agent must repair it ----------------------------
      console.log("\nPart B: preview with a test that fails on purpose, then Apply");
      const fixId = await preview();
      const fix = (await FixModel.findById(fixId).lean())!;
      const testFile = fix.files.find((f) => f.isTest)!;
      const after = `${(testFile.after ?? "").replace(/\n*$/, "\n")}${BROKEN_TEST}`;
      const diff = diffLines(testFile.before ?? "", after);
      await FixModel.updateOne(
        { _id: fixId, "files.path": testFile.path },
        { $set: { "files.$.after": after, "files.$.added": diff.added, "files.$.removed": diff.removed, "files.$.hunks": diff.hunks } },
      );
      log(`added a failing test to ${testFile.path} (only for this check)`);

      const b = await apply(fixId);
      for (const r of b.runs ?? []) log(`attempt ${r.attempt}: ${r.status}${r.failedStep ? ` (failed step: ${r.failedStep})` : ""} ${r.runUrl ?? ""}`);
      if (b.runs?.[0]?.output) log(`attempt 1 output:\n${b.runs[0].output}`);
      const first = b.runs?.[0];
      c.check("B: attempt 1 failed in GitHub Actions", "failed", first?.status ?? null);
      c.check("B: the failure output was read", true, (first?.output ?? "").includes("fails on purpose") || (first?.output ?? "").includes("expected 2 to be 3"));
      c.check("B: tests passed on attempt 2 or 3", true, (b.testAttempt ?? 0) >= 2 && b.runs?.at(-1)?.status === "passed");
      c.check("B: the failing test was repaired or removed", false, (b.files.find((f) => f.isTest)?.after ?? "").includes("expect(1 + 1).toBe(3)"));
      c.check("B: safety checks still pass after the retry", true, (b.safety ?? []).every((s) => s.ok));
      await checkPullRequest("B", b);
      if (b.prNumber && !keep) await closeAndDelete(fixId, b.prNumber);
    } else if (a.prNumber && !keep) {
      await closeAndDelete(a._id.toString(), a.prNumber);
    }

    c.check(`${gh.branch} unchanged`, mainBefore, await branchHead(token, gh.repo, gh.branch));
  } finally {
    // Leave no agent branches behind (except with --keep: the last one, with its open PR)
    for (const { fixId, branch } of keep ? cleanups.slice(0, -1) : cleanups) {
      for (const pr of await openPullsFrom(token, gh.repo, branch).catch(() => [])) await closePull(token, gh.repo, pr.number).catch(() => {});
      await deleteBranch(token, gh.repo, branch).catch(() => {});
      await FixModel.updateOne({ _id: fixId, status: { $in: ["applying", "testing", "pr_ready"] } }, { $set: { status: "cancelled" }, $unset: { progress: 1 } });
    }
    const left = await github(token, "GET", repoPath(gh.repo, "git", "matching-refs", "heads", "tracewise"));
    const branches = ((left.data as { ref: string }[] | null) ?? []).map((r) => r.ref);
    console.log(`\nAgent branches left in ${gh.repo}: ${branches.length ? branches.join(", ") : "none"}${keep ? " (--keep)" : ""}`);
    console.log("");
    process.exitCode = c.report() ? 1 : 0;
    await disconnectDB();
  }

  /**
   * Opening the pull request starts a second CI run (the workflow also runs on
   * pull_request). Closing the PR and deleting the branch while it runs makes it
   * fail (red in the Actions tab), so wait for every run of the commit first.
   */
  async function waitForCommitRuns(commit: string) {
    const started = Date.now();
    for (;;) {
      const runs = await runsForCommit(token, gh.repo, commit);
      const allDone = runs.every((r) => r.status === "completed");
      // The pull_request run appears a few seconds after the PR is opened
      if ((runs.length >= 2 && allDone) || (allDone && Date.now() - started > 60_000) || Date.now() - started > 5 * 60_000) {
        log(`CI runs of ${commit.slice(0, 7)}: ${runs.map((r) => `${r.name} ${r.conclusion ?? r.status}`).join(", ") || "none"}`);
        return;
      }
      await sleep(10_000);
    }
  }

  async function closeAndDelete(fixId: string, prNumber: number) {
    const last = (await FixModel.findById(fixId).lean())?.runs?.at(-1)?.commit;
    if (last) {
      log("waiting for the pull request's own CI run to finish before cleaning up");
      await waitForCommitRuns(last);
    }
    await closePull(token, gh.repo, prNumber);
    const fix = await FixModel.findById(fixId).lean();
    if (fix?.fixBranch) await deleteBranch(token, gh.repo, fix.fixBranch);
    await FixModel.updateOne({ _id: fixId }, { $set: { status: "cancelled" } });
    log(`closed pull request #${prNumber} and deleted ${fix?.fixBranch} (test clean-up)`);
  }
}

main().catch(async (err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
  await disconnectDB();
});
