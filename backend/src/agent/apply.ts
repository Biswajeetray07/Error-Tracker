// The fix agent's Apply (Phase 12d-1), run by the worker after the user
// clicks "Apply fix" on a preview. The first step that writes to GitHub:
//
//   1. check that main still has the code the user approved (else: new preview needed)
//   2. commit the approved files on top of today's main, on branch tracewise/fix-<issueId>
//   3. the repo's GitHub Actions run the tests (on GitHub, never on this PC)
//   4. red: the model gets the test output and may change ONLY the approved files
//      (safety checks again); max 3 attempts, then the branch is deleted
//   5. green: open a pull request. The user reviews and merges; the agent never merges.
//
// Waiting for GitHub Actions is not done inside one job: each look is a short
// "watch" job that asks to be run again in 20 s, so the worker stays free.
import { PermanentAiError } from "../ai/errors.js";
import { chat, type ChatMessage } from "../ai/llm.js";
import { withRetry } from "../ai/retry.js";
import { issueUrl } from "../alerts/deliver.js";
import { aiConfig, config } from "../config.js";
import { decryptSecret } from "../github/secrets.js";
import { FixModel, IssueModel, ProjectModel, type FixStatus } from "../models/index.js";
import { failedOutput, runsForCommit, runsVerdict } from "./ci.js";
import { diffLines } from "./diff.js";
import { applyEdits, parseEdits } from "./edits.js";
import { PATCH_SYSTEM, buildPatchPrompt, type Plan } from "./fix-prompt.js";
import { AGENT_BRANCH_PREFIX, commitFiles, deleteBranch, fileAt, openPull, openPullsFrom, pointBranch } from "./git-write.js";
import { loadCodeMap } from "./knowledge.js";
import { branchHead } from "./repo.js";
import { MAX_TEST_ATTEMPTS, commitMessage, pullRequestText } from "./pr-text.js";
import { checkPatch, type SafetyItem } from "./safety.js";

const FIRST_LOOK_MS = 30_000;
const POLL_MS = 20_000;
const NO_RUN_GIVE_UP_MS = 5 * 60_000;
const RUN_GIVE_UP_MS = 30 * 60_000;
/** Drafts per retry when the model's new code fails the safety checks */
const RETRY_DRAFTS = 2;
const PATCH_MAX_TOKENS = 3072;

/** What the worker does next: stop, or look again in a while */
export type Step = { done: true; result: string } | { done: false; result: string; watchInMs: number };

export const fixBranchName = (issueId: string) => `${AGENT_BRANCH_PREFIX}fix-${issueId}`;

const loadFix = (fixId: string) => FixModel.findById(fixId).lean();
type FixDoc = NonNullable<Awaited<ReturnType<typeof loadFix>>>;
type FixFileDoc = FixDoc["files"][number];

export interface Repo {
  token: string;
  repo: string;
  rules: string | null;
  /** App path ("src/x.ts") -> repo path ("shop/src/x.ts" with root folder "shop") */
  toRepo: (path: string) => string;
}

/** The project's repo and its decrypted GitHub token (never leaves the worker) */
export async function connect(projectId: string): Promise<Repo> {
  const project = await ProjectModel.findById(projectId).select("+github.tokenEncrypted").lean();
  const gh = project?.github;
  if (!gh) throw new PermanentAiError("The GitHub repository was disconnected (Settings)");
  if (!config.SECRETS_KEY) throw new PermanentAiError("SECRETS_KEY is not set in backend/.env");
  let token: string;
  try {
    token = decryptSecret(gh.tokenEncrypted, config.SECRETS_KEY);
  } catch {
    throw new PermanentAiError("The stored GitHub token can't be read (SECRETS_KEY changed?): paste it again in Settings");
  }
  const rootDir = gh.rootDir ?? "";
  return { token, repo: gh.repo, rules: project.codeIndex?.rules ?? null, toRepo: (p) => (rootDir ? `${rootDir}/${p}` : p) };
}

const ACTIVE: FixStatus[] = ["applying", "testing"];
const withEol = (text: string, crlf: boolean | null | undefined) => (crlf ? text.replace(/\n/g, "\r\n") : text);
const changeLine = (path: string, added: number, removed: number) => `${path} +${added} -${removed}`;

async function setProgress(fix: FixDoc, text: string, log: (line: string) => void) {
  log(text);
  await FixModel.updateOne({ _id: fix._id, status: { $in: ACTIVE } }, { $set: { progress: text } });
}

/** End the apply: the reason is shown on the issue page; the branch is deleted when it has no use */
async function stop(fix: FixDoc, repo: Repo, status: "not_fixed" | "outdated" | "needs_approval", failures: string[], removeBranch: boolean): Promise<Step> {
  if (removeBranch && fix.fixBranch) await deleteBranch(repo.token, repo.repo, fix.fixBranch).catch(() => {});
  await FixModel.updateOne({ _id: fix._id, status: { $in: ACTIVE } }, { $set: { status, failures }, $unset: { progress: 1 } });
  return { done: true, result: `${status}: ${failures[0] ?? ""}` };
}

// --- Step 1: commit the approved fix ---------------------------------------------------------

export async function startApply(fixId: string, log: (line: string) => void = () => {}): Promise<Step> {
  const fix = await loadFix(fixId);
  if (!fix || fix.status !== "applying") return { done: true, result: "not applying any more (cancelled?)" };
  // A retried job after the commit was made: just keep watching
  if (fix.runs?.length) return { done: false, result: "already committed", watchInMs: 5000 };

  const repo = await connect(fix.projectId.toString());
  const base = fix.branch;
  const plan = fix.plan as Plan | undefined;
  if (!base || !fix.commit || !plan || fix.files.length === 0) return stop(fix, repo, "not_fixed", ["This preview has nothing to apply"], false);

  // The fix branch starts from today's main. If the approved lines changed since the preview, stop.
  await setProgress(fix, `Checking that ${base} still has the code you approved`, log);
  const head = await branchHead(repo.token, repo.repo, base);
  if (head !== fix.commit) {
    const changed: string[] = [];
    for (const f of fix.files) {
      const now = await fileAt(repo.token, repo.repo, head, repo.toRepo(f.path!));
      const same = f.created ? now === null : now !== null && now.replace(/\r\n/g, "\n") === f.before;
      if (!same) changed.push(f.path!);
    }
    if (changed.length > 0) {
      return stop(fix, repo, "outdated", [`${base} changed since this preview (${changed.join(", ")}). Click "Fix the error" for a new preview of the latest code.`], false);
    }
  }

  const branch = fixBranchName(fix.issueId.toString());
  const open = await openPullsFrom(repo.token, repo.repo, branch);
  if (open.length > 0) {
    return stop(fix, repo, "not_fixed", [`Pull request #${open[0]!.number} from ${branch} is still open (${open[0]!.url}). Merge or close it on GitHub, then apply again.`], false);
  }

  await setProgress(fix, `Committing the fix to ${branch}`, log);
  const issue = await IssueModel.findById(fix.issueId, { title: 1 }).lean();
  const link = issueUrl(fix.projectId.toString(), fix.issueId.toString());
  const commit = await commitFiles(repo.token, repo.repo, {
    parent: head,
    message: commitMessage(fix.crash?.symbol ?? null, issue?.title ?? "crash", plan.approach, link),
    files: fix.files.map((f) => ({ path: repo.toRepo(f.path!), content: withEol(f.after ?? "", f.crlf) })),
  });
  await pointBranch(repo.token, repo.repo, branch, commit);
  log(`Committed ${commit.slice(0, 7)} to ${branch} (on top of ${base} @ ${head.slice(0, 7)})`);

  const saved = await FixModel.updateOne(
    { _id: fix._id, status: "applying" },
    {
      $set: {
        status: "testing",
        fixBranch: branch,
        baseCommit: head,
        testAttempt: 1,
        runs: [{ attempt: 1, commit, startedAt: new Date(), status: "waiting", changes: fix.files.map((f) => changeLine(f.path!, f.added ?? 0, f.removed ?? 0)) }],
        progress: `Waiting for GitHub Actions to start (attempt 1/${MAX_TEST_ATTEMPTS})`,
      },
    },
  );
  if (saved.matchedCount === 0) {
    await deleteBranch(repo.token, repo.repo, branch).catch(() => {});
    return { done: true, result: "cancelled while committing (branch deleted)" };
  }
  return { done: false, result: `committed ${commit.slice(0, 7)} to ${branch}`, watchInMs: FIRST_LOOK_MS };
}

// --- Step 2: watch the tests; retry; open the pull request -----------------------------------

export async function watchFix(fixId: string, log: (line: string) => void = () => {}): Promise<Step> {
  const fix = await loadFix(fixId);
  if (!fix || fix.status !== "testing") return { done: true, result: `stopped (${fix?.status ?? "deleted"})` };
  const runs = fix.runs ?? [];
  const index = runs.length - 1;
  const current = runs[index];
  if (!current?.commit || !fix.fixBranch || !fix.branch) throw new PermanentAiError("This fix has no commit to watch");
  const repo = await connect(fix.projectId.toString());
  const attempt = fix.testAttempt ?? 1;
  const label = `attempt ${attempt}/${MAX_TEST_ATTEMPTS}`;

  const found = await runsForCommit(repo.token, repo.repo, current.commit);
  const verdict = runsVerdict(found);
  const waited = Date.now() - new Date(current.startedAt ?? Date.now()).getTime();
  const setRun = (values: Record<string, unknown>) =>
    FixModel.updateOne({ _id: fix._id, status: "testing" }, { $set: Object.fromEntries(Object.entries(values).map(([k, v]) => [`runs.${index}.${k}`, v])) });

  if (verdict === "pending") {
    if (found.length === 0 && waited > NO_RUN_GIVE_UP_MS) {
      return stop(fix, repo, "not_fixed", ["No GitHub Actions run started for the fix commit within 5 minutes. Does a workflow run on push to any branch?"], true);
    }
    if (waited > RUN_GIVE_UP_MS) return stop(fix, repo, "not_fixed", ["GitHub Actions did not finish within 30 minutes"], true);
    await setRun({ status: found.length ? "running" : "waiting", ...(found[0] ? { runUrl: found[0].url } : {}) });
    await setProgress(fix, found.length ? `Testing (${label}): GitHub Actions is running` : `Waiting for GitHub Actions to start (${label})`, log);
    return { done: false, result: `tests ${found.length ? "running" : "not started yet"} (${label})`, watchInMs: POLL_MS };
  }

  if (verdict === "passed") {
    await setRun({ status: "passed", runUrl: found[0]!.url, finishedAt: new Date() });
    await setProgress(fix, "Tests passed: opening the pull request", log);
    const issue = await IssueModel.findById(fix.issueId, { title: 1 }).lean();
    const text = pullRequestText({
      issueTitle: issue?.title ?? "crash",
      issueUrl: issueUrl(fix.projectId.toString(), fix.issueId.toString()),
      plan: fix.plan as Plan,
      files: fix.files.map((f) => ({ path: f.path!, isTest: Boolean(f.isTest), added: f.added ?? 0, removed: f.removed ?? 0 })),
      impact: (fix.impact ?? []).map((u) => ({ from: u.from ?? "", path: u.path ?? "", line: u.line ?? 0, isTest: Boolean(u.isTest), effect: u.effect ?? "" })),
      safety: (fix.safety ?? []).map((s) => ({ name: s.name ?? "", ok: Boolean(s.ok), detail: s.detail ?? "" })),
      attempt,
      runUrl: found[0]!.url,
      model: fix.model ?? null,
    });
    const existing = await openPullsFrom(repo.token, repo.repo, fix.fixBranch);
    const pr = existing[0] ?? (await openPull(repo.token, repo.repo, { title: text.title, head: fix.fixBranch, base: fix.branch, body: text.body }));
    const saved = await FixModel.updateOne({ _id: fix._id, status: "testing" }, { $set: { status: "pr_ready", prNumber: pr.number, prUrl: pr.url }, $unset: { progress: 1 } });
    if (saved.matchedCount === 0) return { done: true, result: "cancelled before the pull request was saved" };
    return { done: true, result: `tests passed (${label}); pull request #${pr.number}: ${pr.url}` };
  }

  // Red: read why, then let the model try again (approved files only)
  const failedRun = found.find((r) => r.conclusion !== "success" && r.conclusion !== "skipped" && r.conclusion !== "neutral") ?? found[0]!;
  const { step, output, readable } = await failedOutput(repo.token, repo.repo, failedRun.id);
  await setRun({ status: "failed", runUrl: failedRun.url, failedStep: step, output, finishedAt: new Date() });
  log(`Tests failed (${label}) in step "${step}"`);
  // Without the reason, a retry would be a blind guess: stop and point to the run
  if (!readable) return stop(fix, repo, "not_fixed", [`GitHub Actions failed (${label}), but the agent couldn't read why: ${output} ${failedRun.url}`], true);
  if (attempt >= MAX_TEST_ATTEMPTS) {
    return stop(fix, repo, "not_fixed", [`The tests still failed after ${MAX_TEST_ATTEMPTS} attempts (last failed step: ${step}). The branch was deleted; nothing was merged.`], true);
  }

  const next = attempt + 1;
  await setProgress(fix, `Tests failed in "${step}": rewriting the fix (attempt ${next}/${MAX_TEST_ATTEMPTS})`, log);
  const retry = await rewrite(fix, repo, step, output, attempt, log);
  if ("outside" in retry) {
    return stop(
      fix,
      repo,
      "needs_approval",
      [`To make the tests pass, the agent wants to change ${retry.outside.join(", ")}, which you did not approve. Click "Fix the error" for a new preview.`],
      true,
    );
  }
  if ("problems" in retry) return stop(fix, repo, "not_fixed", ["The tests failed and the agent couldn't write a safe new version:", ...retry.problems], true);

  const commit = await commitFiles(repo.token, repo.repo, {
    parent: current.commit,
    message: `Fix failing tests (attempt ${next}/${MAX_TEST_ATTEMPTS})\n\nThe tests failed in step "${step}"; the fix agent changed the approved files again.`,
    files: retry.changed.map((path) => ({ path: repo.toRepo(path), content: withEol(retry.after.get(path)!, fix.files.find((f) => f.path === path)?.crlf) })),
  });
  await pointBranch(repo.token, repo.repo, fix.fixBranch, commit);
  log(`Committed ${commit.slice(0, 7)} (attempt ${next}/${MAX_TEST_ATTEMPTS})`);

  const files = fix.files.map((f) => {
    const after = retry.after.get(f.path!) ?? f.after ?? "";
    const diff = diffLines(f.before ?? "", after);
    return { ...f, after, added: diff.added, removed: diff.removed, hunks: diff.hunks };
  });
  const changes = retry.changed.map((path) => {
    const d = diffLines(fix.files.find((f) => f.path === path)?.after ?? "", retry.after.get(path)!);
    return changeLine(path, d.added, d.removed);
  });
  const saved = await FixModel.updateOne(
    { _id: fix._id, status: "testing" },
    {
      $set: { testAttempt: next, files, safety: retry.safety, progress: `Waiting for GitHub Actions to start (attempt ${next}/${MAX_TEST_ATTEMPTS})` },
      $push: { runs: { attempt: next, commit, startedAt: new Date(), status: "waiting", changes } },
    },
  );
  if (saved.matchedCount === 0) {
    await deleteBranch(repo.token, repo.repo, fix.fixBranch).catch(() => {});
    return { done: true, result: "cancelled while retrying (branch deleted)" };
  }
  return { done: false, result: `tests failed; attempt ${next} committed`, watchInMs: FIRST_LOOK_MS };
}

/** The job gave up (worker): show why on the issue page. The branch stays for a look; no PR was opened. */
export function markApplyFailed(fixId: string, error: string) {
  return FixModel.updateOne(
    { _id: fixId, status: { $in: ACTIVE } },
    { $set: { status: "not_fixed", failures: [`The agent stopped: ${error.slice(0, 500)}`] }, $unset: { progress: 1 } },
  );
}

// --- The retry: model + safety checks, approved files only --------------------------------------

type Rewrite = { after: Map<string, string>; changed: string[]; safety: SafetyItem[] } | { outside: string[] } | { problems: string[] };

async function rewrite(fix: FixDoc, repo: Repo, step: string, output: string, failedAttempt: number, log: (line: string) => void): Promise<Rewrite> {
  const plan = fix.plan as Plan;
  const map = await loadCodeMap(fix.projectId);
  const files: FixFileDoc[] = fix.files;
  const before = new Map(files.filter((f) => !f.created).map((f) => [f.path!, f.before ?? ""]));
  const current = new Map(files.map((f) => [f.path!, f.after ?? ""]));

  const extra = [
    `# The tests failed in GitHub Actions (attempt ${failedAttempt}/${MAX_TEST_ATTEMPTS})`,
    `Failed step: ${step}`,
    "```",
    output,
    "```",
    "The files above are the CURRENT code on the fix branch (the fix is already in them). Change only these files, the ones the user approved,",
    "so that every test passes and the crash stays fixed. Existing tests must not change: if one fails, the fix broke something.",
  ].join("\n");
  const messages: ChatMessage[] = [
    { role: "system", content: PATCH_SYSTEM },
    { role: "user", content: buildPatchPrompt(plan, [...current].map(([path, text]) => ({ path, text })), repo.rules, extra) },
  ];

  let lastProblems: string[] = [];
  for (let draft = 1; draft <= RETRY_DRAFTS; draft++) {
    const reply = await withRetry(
      () => chat(messages, { model: aiConfig.agentModel, maxTokens: PATCH_MAX_TOKENS }),
      async (s) => log(`Waiting ${s} s for the AI (free-tier limit)`),
    );
    const { edits, errors } = parseEdits(reply);
    const outside = [...new Set(edits.map((e) => e.file))].filter((p) => !current.has(p));
    if (outside.length > 0) return { outside };

    const problems = [...errors];
    if (problems.length === 0) {
      const applied = applyEdits(current, edits);
      problems.push(...applied.errors);
      if (problems.length === 0 && applied.changed.size === 0) problems.push("The edits change nothing");
      if (problems.length === 0) {
        const after = new Map(current);
        for (const [path, text] of applied.changed) after.set(path, text);
        const safety = checkPatch({ plan, map, before, after });
        problems.push(...safety.filter((s) => !s.ok).map((s) => `${s.name}: ${s.detail}`));
        if (problems.length === 0) return { after, changed: [...applied.changed.keys()], safety };
      }
    }
    lastProblems = problems;
    log(`Retry draft ${draft} rejected: ${problems.join(" | ")}`);
    messages.push(
      { role: "assistant", content: reply },
      { role: "user", content: `These edits can't be used:\n- ${problems.join("\n- ")}\nSend the complete, corrected set of edit blocks, nothing else.` },
    );
  }
  return { problems: lastProblems };
}
