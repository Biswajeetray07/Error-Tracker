// Follows a fix after its pull request (Phase 12d-2). The worker runs
// trackFixes() once a minute:
//
//   pr_ready  -> merged     the user merged the PR on GitHub (Tracewise never merges)
//             -> closed     closed without merging
//   merged    -> confirmed  a release that contains the merge commit has run for
//                           FIX_CONFIRM_MINUTES without this crash: the issue is
//                           resolved, with the PR as the fix and that release as
//                           "fixed in release"
//             -> regressed  the same crash came from a release that contains the
//                           fix: an alert says the fix did not work
//   confirmed -> regressed  watched for 14 more days (the issue's normal
//                           regression alert reports it)
//
// Which releases contain the fix: GitHub's compare API (merge commit...release),
// one call per new release, saved on the fix. Releases are recorded from events
// AND log lines, so a release that no longer crashes is still seen running.
//
// On GitHub this only reads, except for one thing: after a merge it deletes the
// agent's own tracewise/ branch.
import { config } from "../config.js";
import { AlertModel, EventModel, FixModel, IssueModel, ReleaseModel } from "../models/index.js";
import { connect, type Repo } from "./apply.js";
import { deleteBranch, getPull, releaseContains } from "./git-write.js";
import { productionVerdict, type ReleaseCheck } from "./production.js";

/** After "confirmed", keep watching for the crash coming back this long */
const TRACK_CONFIRMED_MS = 14 * 24 * 3600_000;
/** GitHub compare calls per fix per round (a burst of new releases is spread over rounds) */
const COMPARES_PER_ROUND = 10;
/** GitHub's merge time and our receive time come from different clocks */
const CLOCK_MARGIN_MS = 5 * 60_000;

const short = (sha: string) => (/^[0-9a-f]{40}$/i.test(sha) ? sha.slice(0, 7) : sha);

const loadFix = (fixId: string) => FixModel.findById(fixId).lean();
type FixDoc = NonNullable<Awaited<ReturnType<typeof loadFix>>>;
type RepoFor = (projectId: string) => Promise<Repo>;

/** One round over every fix that has a PR. Never throws: one bad fix must not stop the others. */
export async function trackFixes(log: (line: string) => void = () => {}): Promise<void> {
  const fixes: FixDoc[] = await FixModel.find({
    $or: [
      { status: "pr_ready", prNumber: { $exists: true } },
      { status: "merged" },
      { status: "confirmed", confirmedAt: { $gte: new Date(Date.now() - TRACK_CONFIRMED_MS) } },
    ],
  }).lean();

  // One GitHub connection per project per round
  const repos = new Map<string, Promise<Repo>>();
  const repoFor: RepoFor = (projectId) => {
    let repo = repos.get(projectId);
    if (!repo) {
      repo = connect(projectId);
      repo.catch(() => {}); // awaited by every caller; this only stops an "unhandled" warning
      repos.set(projectId, repo);
    }
    return repo;
  };

  for (const fix of fixes) {
    try {
      const result = fix.status === "pr_ready" ? await checkPull(fix, repoFor) : await checkProduction(fix, repoFor);
      if (result) log(`Fix ${fix._id}: ${result}`);
    } catch (err) {
      log(`Fix ${fix._id}: could not check it (${err instanceof Error ? err.message : String(err)})`);
    }
  }
}

/** pr_ready: did the user merge or close the PR? */
async function checkPull(fix: FixDoc, repoFor: RepoFor): Promise<string | null> {
  const repo = await repoFor(String(fix.projectId));
  const pull = await getPull(repo.token, repo.repo, fix.prNumber!);
  const now = new Date();

  if (pull.merged) {
    const updated = await FixModel.updateOne(
      { _id: fix._id, status: "pr_ready" },
      { $set: { status: "merged", mergedAt: pull.mergedAt ?? now, mergeCommit: pull.mergeCommit ?? undefined, trackedAt: now } },
    );
    if (!updated.modifiedCount) return null;
    // The branch did its job. (404/422 = GitHub already deleted it: fine.)
    if (fix.fixBranch) await deleteBranch(repo.token, repo.repo, fix.fixBranch).catch(() => {});
    return `PR #${pull.number} merged (${short(pull.mergeCommit ?? "?")}); waiting for a release with the fix`;
  }
  if (pull.state === "closed") {
    const updated = await FixModel.updateOne(
      { _id: fix._id, status: "pr_ready" },
      { $set: { status: "closed", closedAt: pull.closedAt ?? now, trackedAt: now } },
    );
    // The branch is kept: the user may reopen the PR.
    return updated.modifiedCount ? `PR #${pull.number} closed without merging` : null;
  }
  await FixModel.updateOne({ _id: fix._id }, { $set: { trackedAt: now } });
  return null;
}

/** merged / confirmed: which releases have the fix, and did any of them crash? */
async function checkProduction(fix: FixDoc, repoFor: RepoFor): Promise<string | null> {
  if (!fix.mergeCommit || !fix.mergedAt) return null;
  const now = new Date();
  const mergeCommit = fix.mergeCommit;

  // 1. Compare each release seen since the merge with the merge commit (once per release)
  const checks: ReleaseCheck[] = (fix.releaseChecks ?? []).map((c) => ({
    release: c.release ?? "",
    contains: c.contains ?? null,
    firstSeen: c.firstSeen ?? fix.mergedAt!,
  }));
  const known = new Set(checks.map((c) => c.release));
  const seen = await ReleaseModel.find({ projectId: fix.projectId, firstSeen: { $gte: new Date(fix.mergedAt.getTime() - CLOCK_MARGIN_MS) } })
    .sort({ firstSeen: 1 })
    .limit(200)
    .lean();
  const added: (ReleaseCheck & { checkedAt: Date })[] = [];
  for (const r of seen) {
    if (known.has(r.name) || added.length >= COMPARES_PER_ROUND) continue;
    const repo = await repoFor(String(fix.projectId));
    const contains = await releaseContains(repo.token, repo.repo, mergeCommit, r.name);
    added.push({ release: r.name, contains, firstSeen: r.firstSeen, checkedAt: now });
  }
  if (added.length) await FixModel.updateOne({ _id: fix._id }, { $push: { releaseChecks: { $each: added } } });
  checks.push(...added);

  // 2. Did this error happen in a release that has the fix?
  const withFix = checks.filter((c) => c.contains === true).map((c) => c.release);
  const crashedIn = withFix.length
    ? ((await EventModel.distinct("release", { issueId: fix.issueId, release: { $in: withFix } })) as string[])
    : [];
  const verdict = productionVerdict(checks, crashedIn, now, config.FIX_CONFIRM_MINUTES * 60_000);

  if (verdict.state === "regressed") return markRegressed(fix, verdict.release, now);

  if (fix.status === "confirmed") {
    await FixModel.updateOne({ _id: fix._id }, { $set: { trackedAt: now } });
    return null;
  }

  if (verdict.state === "confirmed") return markConfirmed(fix, verdict.release, verdict.since, now);

  if (verdict.state === "watching") {
    const first = fix.productionRelease !== verdict.release;
    await FixModel.updateOne(
      { _id: fix._id, status: "merged" },
      { $set: { productionRelease: verdict.release, productionSeenAt: verdict.since, confirmBy: verdict.confirmBy, trackedAt: now } },
    );
    return first
      ? `release ${short(verdict.release)} has the fix and is running; confirmed at ${verdict.confirmBy.toISOString()} if it does not crash`
      : null;
  }

  await FixModel.updateOne({ _id: fix._id }, { $set: { trackedAt: now } });
  return null;
}

async function markConfirmed(fix: FixDoc, release: string, since: Date, now: Date): Promise<string | null> {
  const updated = await FixModel.updateOne(
    { _id: fix._id, status: "merged" },
    { $set: { status: "confirmed", confirmedAt: now, productionRelease: release, productionSeenAt: since, trackedAt: now } },
  );
  if (!updated.modifiedCount) return null;

  const minutes = Math.round((now.getTime() - since.getTime()) / 60_000);
  const note =
    `Fixed by pull request #${fix.prNumber} (Tracewise fix agent). Confirmed in production: ` +
    `release ${short(release)} contains the fix and ran ${minutes} min without this error.`;
  // Only an open issue: one the user resolved or ignored themselves is left as it is.
  const resolved = await IssueModel.updateOne(
    { _id: fix.issueId, status: "unresolved" },
    { $set: { status: "resolved", resolution: { note, link: fix.prUrl, resolvedAt: now, fixedInRelease: release } } },
  );
  return `confirmed in production (release ${short(release)}, ${minutes} min without the crash)${resolved.modifiedCount ? "; issue resolved" : ""}`;
}

async function markRegressed(fix: FixDoc, release: string, now: Date): Promise<string | null> {
  const updated = await FixModel.updateOne(
    { _id: fix._id, status: fix.status },
    { $set: { status: "regressed", regressedRelease: release, regressedAt: now, trackedAt: now } },
  );
  if (!updated.modifiedCount) return null;

  // If the issue was resolved when the crash came, the normal "regression" alert
  // already went out. Otherwise (merged, not yet confirmed) say it here.
  const alerted = await AlertModel.exists({ issueId: fix.issueId, reason: "regression", createdAt: { $gte: fix.mergedAt ?? new Date(0) } });
  if (!alerted) {
    const event = await EventModel.findOne({ issueId: fix.issueId, release }, { service: 1, environment: 1 }).sort({ timestamp: -1 }).lean();
    // Saved "pending": the worker's outbox sweeper sends it within a minute.
    await AlertModel.create({
      projectId: fix.projectId,
      issueId: fix.issueId,
      reason: "fix_failed",
      release,
      service: event?.service,
      environment: event?.environment,
    });
  }
  return `the crash came back in release ${short(release)}, which contains the fix${alerted ? "" : "; alert queued"}`;
}
