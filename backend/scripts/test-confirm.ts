// Phase 12d-2 check: after the fix agent's pull request, Tracewise follows it
// to production. Uses a REAL merged fix: planted bug 2 (coupon SUMMER10,
// "reading 'amountOff'") fixed by the agent and merged by you on GitHub.
//
// Part A (default): PR merged -> card "Merged" -> the shop runs a release with
//   the fix (its LOG lines carry the release) -> GitHub compare says that
//   release contains the merge commit -> no crash for FIX_CONFIRM_MINUTES ->
//   "Fix confirmed in production" and the issue is resolved with the PR as the fix.
// Part B (--came-back): you reverted the fix on GitHub (Revert button, merge the
//   revert PR), pulled and restarted the shop. The crash comes back in a release
//   that contains the merge commit: the issue reopens (regression alert) and
//   the fix is marked "came back". This also puts bug 2 back for Phase 12e.
//
// Needs: API + worker running with the 12d-2 code, the SDK rebuilt, the shop
// running on 5003. Writes nothing to GitHub. Takes FIX_CONFIRM_MINUTES + ~3 min
// (set FIX_CONFIRM_MINUTES=2 in backend/.env and restart the worker first).
//
//   npm run test:confirm                 part A
//   npm run test:confirm -- --came-back  part B
import { getPull, releaseContains } from "../src/agent/git-write.js";
import { sleep } from "../src/ai/retry.js";
import { config } from "../src/config.js";
import { connectDB, disconnectDB } from "../src/db.js";
import { github, repoPath } from "../src/github/client.js";
import { decryptSecret } from "../src/github/secrets.js";
import { AlertModel, EventModel, FixModel, IssueModel, LogEntryModel, ProjectModel, ReleaseModel } from "../src/models/index.js";
import { Checks } from "./lib/client.js";

const args = process.argv.slice(2);
const cameBack = args.includes("--came-back");
const name = args.find((a) => !a.startsWith("--")) ?? "Demo Shop";
const SHOP_URL = process.env["SHOP_URL"] ?? "http://localhost:5003";
const BUG = /reading 'amountOff'/;

const log = (line: string) => console.log(`  ${line}`);
const short = (sha: string | null | undefined) => (sha ? sha.slice(0, 7) : "-");

/** Polls every 3 s (the worker's fix tracker runs once a minute) */
async function waitFor<T>(what: string, get: () => Promise<T | null | undefined | false>, timeoutMs: number): Promise<T | null> {
  const start = Date.now();
  for (;;) {
    const value = await get();
    if (value) return value;
    if (Date.now() - start > timeoutMs) {
      log(`gave up waiting for ${what} after ${Math.round(timeoutMs / 1000)} s`);
      return null;
    }
    await sleep(3000);
  }
}

async function checkout(): Promise<{ status: number; body: string }> {
  try {
    const res = await fetch(`${SHOP_URL}/checkout`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ cartId: "c1", couponCode: "SUMMER10" }),
    });
    return { status: res.status, body: (await res.text()).slice(0, 200) };
  } catch {
    throw new Error(`The demo shop is not answering on ${SHOP_URL}: start it (npm start in ../tracewise-demo-shop).`);
  }
}

async function main() {
  if (!config.SECRETS_KEY) throw new Error("Set SECRETS_KEY in backend/.env first.");
  await connectDB();
  const checks = new Checks();

  const project = await ProjectModel.findOne({ name, github: { $exists: true } }).select("+github.tokenEncrypted").lean();
  if (!project?.github) throw new Error(`No project named "${name}" with a connected GitHub repo.`);
  const gh = project.github;
  const token = decryptSecret(gh.tokenEncrypted, config.SECRETS_KEY);

  const event = await EventModel.findOne({ projectId: project._id, message: BUG }).sort({ timestamp: -1 }).lean();
  if (!event) throw new Error("No SUMMER10 crash ('amountOff') stored yet: send it once (docs/demo-shop-bugs.md).");
  const issueId = event.issueId;
  const fix = await FixModel.findOne({ issueId, prNumber: { $exists: true } }).sort({ createdAt: -1 }).lean();
  if (!fix?.prNumber) throw new Error("This issue has no fix with a pull request yet: Fix the error -> Apply -> merge the PR first.");
  const pull = await getPull(token, gh.repo, fix.prNumber);
  log(`issue ${issueId}, fix ${fix._id} (${fix.status}), pull request #${pull.number} ${pull.merged ? "merged" : pull.state}`);
  log(`the worker confirms after FIX_CONFIRM_MINUTES=${config.FIX_CONFIRM_MINUTES} (this script reads the same backend/.env)`);
  if (config.FIX_CONFIRM_MINUTES > 5 && !cameBack) log("tip: FIX_CONFIRM_MINUTES=2 in backend/.env (then restart the worker) makes this test quicker");

  if (!cameBack) await partA();
  else await partB();

  const failed = checks.report();
  process.exitCode = failed ? 1 : 0;
  await disconnectDB();

  // --- Part A: merged -> running in production -> confirmed --------------------------
  async function partA() {
    console.log("\nA. Merged fix -> confirmed in production");
    checks.check("A: the pull request is merged on GitHub", true, pull.merged);
    if (!pull.merged) return;

    const merged = await waitFor(
      "the fix tracker to see the merge",
      async () => {
        const f = await FixModel.findById(fix!._id).lean();
        return f && f.status !== "pr_ready" ? f : null;
      },
      100_000,
    );
    checks.check("A: the fix is no longer 'PR ready' (tracker saw the merge)", true, Boolean(merged));
    checks.check("A: the fix stores the PR's merge commit", pull.mergeCommit, merged?.mergeCommit ?? null);
    if (fix!.fixBranch) {
      const ref = await github(token, "GET", repoPath(gh.repo, "git", "ref", "heads", ...fix!.fixBranch.split("/")));
      checks.check(`A: the agent's branch ${fix!.fixBranch} was deleted after the merge`, 404, ref.status);
    }

    // The shop with the fix: SUMMER10 no longer crashes, and its log lines say which release runs
    const started = new Date();
    const answer = await checkout();
    log(`shop answered ${answer.status}: ${answer.body}`);
    checks.check("A: the shop no longer crashes on SUMMER10 (git pull + restart done)", 200, answer.status);

    const line = await waitFor(
      "the shop's checkout log line",
      () => LogEntryModel.findOne({ projectId: project!._id, message: /Checkout for cart c1/, receivedAt: { $gte: new Date(started.getTime() - 1000) } }).lean(),
      30_000,
    );
    const release = line?.release ?? null;
    log(`the shop runs release ${short(release)}`);
    checks.check("A: the shop's log lines carry its release (SDK rebuilt)", true, Boolean(release));
    if (!release) return;

    const seen = await ReleaseModel.findOne({ projectId: project!._id, name: release }).lean();
    checks.check("A: Tracewise recorded the release as running", true, Boolean(seen));
    const contains = await releaseContains(token, gh.repo, pull.mergeCommit ?? "", release);
    checks.check("A: GitHub says the release contains the merge commit", true, contains);

    const watched = await waitFor(
      "the tracker to compare the release",
      async () => {
        const f = await FixModel.findById(fix!._id).lean();
        return f?.releaseChecks?.some((c) => c.release === release) ? f : null;
      },
      100_000,
    );
    checks.check("A: the tracker found the release has the fix", true, watched?.releaseChecks?.find((c) => c.release === release)?.contains ?? null);

    const waitMs = Math.max(0, (seen?.firstSeen.getTime() ?? Date.now()) + config.FIX_CONFIRM_MINUTES * 60_000 - Date.now());
    log(`waiting about ${Math.ceil(waitMs / 60_000) + 1} min for the quiet period (no crash from this release)`);
    const confirmed = await waitFor(
      "Fix confirmed in production",
      async () => {
        const f = await FixModel.findById(fix!._id).lean();
        return f && f.status !== "merged" ? f : null;
      },
      waitMs + 150_000,
    );
    checks.check("A: fix status", "confirmed", confirmed?.status ?? "merged");
    checks.check("A: confirmed release = the shop's release", release, confirmed?.productionRelease ?? null);

    const crashes = await EventModel.countDocuments({ issueId, release });
    checks.check("A: no crash of this issue from the release with the fix", 0, crashes);

    const issue = await IssueModel.findById(issueId).lean();
    const resolution = issue?.resolution as { note?: string; link?: string; fixedInRelease?: string } | null | undefined;
    log(`issue: ${issue?.status}; note: ${resolution?.note ?? "-"}`);
    checks.check("A: the issue is resolved", "resolved", issue?.status ?? null);
    checks.check("A: the resolution links the pull request", fix!.prUrl ?? null, resolution?.link ?? null);
    checks.check("A: 'fixed in release' = the release with the fix", release, resolution?.fixedInRelease ?? null);
    checks.check("A: the note names the pull request", true, Boolean(resolution?.note?.includes(`#${fix!.prNumber}`)));
  }

  // --- Part B: the fix is reverted -> the crash comes back -> regression --------------
  async function partB() {
    console.log("\nB. The crash comes back in a release that contains the merged fix");
    const before = await FixModel.findById(fix!._id).lean();
    checks.check("B: part A confirmed the fix first", "confirmed", before?.status ?? null);
    if (before?.status !== "confirmed" || !before.mergeCommit) return;

    const started = new Date();
    const answer = await checkout();
    log(`shop answered ${answer.status}: ${answer.body}`);
    checks.check("B: the shop crashes on SUMMER10 again (revert merged, git pull + restart done)", 500, answer.status);

    const crash = await waitFor(
      "the crash to be stored",
      () => EventModel.findOne({ projectId: project!._id, message: BUG, receivedAt: { $gte: new Date(started.getTime() - 1000) } }).lean(),
      30_000,
    );
    checks.check("B: the crash was grouped into the same issue", String(issueId), crash ? String(crash.issueId) : null);
    const release = crash?.release ?? null;
    log(`the crash came from release ${short(release)}`);
    if (!release) return;
    checks.check("B: that release contains the merged fix's commit (the revert came after it)", true, await releaseContains(token, gh.repo, before.mergeCommit, release));

    const issue = await waitFor(
      "the issue to reopen",
      async () => {
        const i = await IssueModel.findById(issueId).lean();
        return i?.status === "unresolved" ? i : null;
      },
      30_000,
    );
    checks.check("B: the issue reopened (regression)", "unresolved", issue?.status ?? "resolved");
    const regressionAlert = await AlertModel.exists({ issueId, reason: "regression", createdAt: { $gte: new Date(started.getTime() - 1000) } });
    checks.check("B: a regression alert was created", true, Boolean(regressionAlert));

    const regressed = await waitFor(
      "the tracker to mark the fix",
      async () => {
        const f = await FixModel.findById(fix!._id).lean();
        return f?.status === "regressed" ? f : null;
      },
      150_000,
    );
    checks.check("B: fix status", "regressed", regressed?.status ?? before.status);
    checks.check("B: the fix names the release that crashed", release, regressed?.regressedRelease ?? null);
    const fixFailed = await AlertModel.countDocuments({ issueId, reason: "fix_failed", createdAt: { $gte: started } });
    checks.check("B: no second alert (the regression alert already said it)", 0, fixFailed);
  }
}

main().catch(async (err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
  await disconnectDB();
});
