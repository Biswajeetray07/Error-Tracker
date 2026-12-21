// The fix agent's preview (Phase 12c), run by the worker ("agent" queue)
// after a click on "Fix the error". Read-only towards GitHub: the patch is
// applied in memory and shown to the user; nothing is written until Apply (12d).
//
//   1. refresh the code knowledge (12b, cached)  -> code map at the branch's latest commit
//   2. map the stack trace to repo files and functions
//   3. read the code involved: crash site, every caller, other frames, tests, types used
//   4. PLAN  -> checked against the code map (files, functions, every caller); max 3 drafts
//   5. PATCH -> applied in memory, safety checks; max 3 drafts
//   6. save the preview: plan, why (cited sources), diff, new test, impact list, risks, checks
import { PermanentAiError } from "../ai/errors.js";
import { chat, type ChatMessage } from "../ai/llm.js";
import { withRetry } from "../ai/retry.js";
import { aiConfig, config } from "../config.js";
import { decryptSecret } from "../github/secrets.js";
import { CodeFileModel, EventModel, FixModel, IssueModel, ProjectModel } from "../models/index.js";
import { isTestFile } from "./code-map.js";
import { diffLines } from "./diff.js";
import { applyEdits, parseEdits } from "./edits.js";
import {
  PATCH_SYSTEM,
  PLAN_SYSTEM,
  buildPatchPrompt,
  buildPlanPrompt,
  checkPlan,
  filesForFix,
  parsePlan,
  sameSymbol,
  type CrashFrame,
  type Plan,
} from "./fix-prompt.js";
import { buildKnowledge, loadCodeMap } from "./knowledge.js";
import { readBlob } from "./repo.js";
import { checkPatch, type SafetyItem } from "./safety.js";

const PLAN_TRIES = 3;
const PATCH_TRIES = 3;
const PLAN_MAX_TOKENS = 2048;
const PATCH_MAX_TOKENS = 3072;

/** The user cancelled while the agent was working */
class Cancelled extends Error {}

type Progress = (text: string) => Promise<void>;

/** Ask the agent's model; free-tier limits (429) mean wait and ask again */
function ask(messages: ChatMessage[], progress: Progress, maxTokens: number): Promise<string> {
  return withRetry(
    () => chat(messages, { model: aiConfig.agentModel, maxTokens }),
    (s) => progress(`Waiting ${s} s for the AI (free-tier limit)`),
  );
}

export async function prepareFix(fixId: string, log: (line: string) => void = () => {}): Promise<"ready" | "failed" | "cancelled"> {
  const fix = await FixModel.findById(fixId).lean();
  if (!fix || fix.status !== "preparing") return "cancelled";
  const fixKey = { _id: fix._id, status: "preparing" as const };

  const progress: Progress = async (text) => {
    log(text);
    const res = await FixModel.updateOne(fixKey, { $set: { progress: text } });
    if (res.matchedCount === 0) throw new Cancelled();
  };
  const failWith = async (failures: string[], extra: Record<string, unknown> = {}) => {
    log(`Failed: ${failures.join(" | ")}`);
    await FixModel.updateOne(fixKey, { $set: { status: "failed", failures, preparedAt: new Date(), ...extra }, $unset: { progress: 1 } });
    return "failed" as const;
  };

  try {
    if (!aiConfig.summaries) throw new PermanentAiError("AI is off: set LLM_API_KEY and LLM_MODEL in backend/.env");
    const issue = await IssueModel.findById(fix.issueId).lean();
    if (!issue) return await failWith(["The issue no longer exists"]);
    const event = await EventModel.findOne({ issueId: issue._id }).sort({ timestamp: -1 }).lean();
    if (!event) return await failWith(["No stored event for this issue (events are kept 90 days)"]);

    // 1. Fresh knowledge of the code (only changed files are read again)
    await progress("Updating the agent's knowledge of the code");
    await buildKnowledge(fix.projectId.toString());
    const project = await ProjectModel.findById(fix.projectId).select("+github.tokenEncrypted").lean();
    const gh = project?.github;
    const commit = project?.codeIndex?.commit;
    if (!gh || !commit) return await failWith(["No GitHub repository connected (Settings)"]);
    if (!config.SECRETS_KEY) throw new PermanentAiError("SECRETS_KEY is not set in backend/.env");
    let token: string;
    try {
      token = decryptSecret(gh.tokenEncrypted, config.SECRETS_KEY);
    } catch {
      throw new PermanentAiError("The stored GitHub token can't be read (SECRETS_KEY changed?): paste it again in Settings");
    }
    const rules = project.codeIndex?.rules ?? null;
    const map = await loadCodeMap(fix.projectId);

    // 2. Where it crashed: the app's own frames, mapped to repo files and functions
    await progress("Finding the crash in the code");
    const frames: CrashFrame[] = [];
    const unmapped: string[] = [];
    for (const f of event.stacktrace ?? []) {
      if (!f.inApp || !f.file || !f.line) continue;
      const path = map.fileForFramePath(f.file);
      if (!path) {
        unmapped.push(f.file);
        continue;
      }
      const byLine = map.symbolAt(path, f.line);
      const byName = f.function ? map.files.get(path)?.symbols.find((s) => s.name === f.function) : undefined;
      // If the code moved since the crash's release, the function name is more reliable than the line
      const symbol = byName && byLine?.name !== byName.name ? byName : (byLine ?? byName ?? null);
      frames.push({ path, line: f.line, symbol: symbol?.name ?? null });
    }
    if (frames.length === 0) {
      return await failWith([
        `Can't map this stack trace to files in ${gh.repo}${unmapped.length ? ` (stack paths: ${unmapped.slice(0, 3).join(", ")})` : ""}. ` +
          "Is the root folder in Settings right? A bundled browser app also needs source maps (Phase 14).",
      ]);
    }
    const top = frames[0]!;
    if (!top.symbol) return await failWith([`The crash at ${top.path}:${top.line} is not inside a function the agent can change`]);
    await FixModel.updateOne(fixKey, {
      $set: {
        crash: { path: top.path, line: top.line, symbol: top.symbol },
        branch: gh.branch,
        commit,
        release: event.release ?? undefined,
        eventId: event._id.toString(),
        model: aiConfig.agentModel,
      },
    });

    // 3. Read the code involved (at the commit the code map was built from)
    await progress("Reading the code involved");
    const stored = new Map((await CodeFileModel.find({ projectId: fix.projectId }, { path: 1, blobSha: 1, summary: 1 }).lean()).map((f) => [f.path, f]));
    const texts = new Map<string, string>();
    const crlf = new Map<string, boolean>();
    const read = async (path: string) => {
      const file = stored.get(path);
      if (texts.has(path) || !file) return;
      const raw = await readBlob(token, gh.repo, file.blobSha);
      crlf.set(path, raw.includes("\r\n"));
      texts.set(path, raw.replace(/\r\n/g, "\n"));
    };
    for (const path of filesForFix(map, frames)) await read(path);
    const summaries = new Map([...stored].filter(([, f]) => f.summary).map(([p, f]) => [p, f.summary!]));

    // Only "Try another way" asks for a different approach ("Fix the error" again or "Try again" do not)
    const previous = fix.instead ? await FixModel.findById(fix.instead).lean() : null;
    const previousPlan = previous?.plan as Plan | undefined;
    const aiSources = issue.ai?.status === "done" ? (issue.ai.sources ?? []) : [];
    const context = buildPlanPrompt({
      error: { exceptionType: event.exceptionType, message: event.message, release: event.release },
      frames,
      map,
      texts,
      summaries,
      rules,
      ai: issue.ai?.status === "done" ? { cause: issue.ai.cause, fix: issue.ai.fix, sources: aiSources.map((s) => ({ id: s.id ?? "", label: s.label, text: s.text })) } : null,
      hint: fix.hint,
      previous: previousPlan ? { approach: previousPlan.approach, status: previous!.status } : null,
    });
    if (aiConfig.logPrompts) console.log(`\n----- Fix agent prompt (${aiConfig.agentModel}) -----\n${context}\n----- end of prompt -----\n`);

    // 4. Plan, checked against the code map
    const rejected: { step: string; problems: string[] }[] = [];
    const planMessages: ChatMessage[] = [
      { role: "system", content: PLAN_SYSTEM },
      { role: "user", content: context },
    ];
    let plan: Plan | null = null;
    let lastProblems: string[] = [];
    for (let round = 1; round <= PLAN_TRIES; round++) {
      await progress(round === 1 ? "Writing the plan" : `Revising the plan (draft ${round}/${PLAN_TRIES})`);
      const reply = await ask(planMessages, progress, PLAN_MAX_TOKENS);
      const parsed = parsePlan(reply);
      const problems = "error" in parsed ? [parsed.error] : checkPlan(parsed.plan, map);
      if ("plan" in parsed && problems.length === 0) {
        plan = parsed.plan;
        break;
      }
      lastProblems = problems;
      rejected.push({ step: "plan", problems });
      log(`Plan draft ${round} rejected: ${problems.join(" | ")}`);
      planMessages.push(
        { role: "assistant", content: reply },
        { role: "user", content: `Your plan was checked against the code and has problems:\n- ${problems.join("\n- ")}\nReply with the corrected JSON plan only.` },
      );
    }
    if (!plan) return await failWith(["Couldn't make a plan that passes the checks:", ...lastProblems], { rejected });

    // 5. Patch, applied in memory and checked
    const planned = [...new Set([...plan.changes.map((c) => c.file), plan.test.file])];
    for (const path of planned) await read(path);
    const patchMessages: ChatMessage[] = [
      { role: "system", content: PATCH_SYSTEM },
      { role: "user", content: buildPatchPrompt(plan, planned.map((path) => ({ path, text: texts.get(path) ?? null })), rules) },
    ];
    let result: { after: Map<string, string>; created: Set<string>; safety: SafetyItem[] } | null = null;
    for (let round = 1; round <= PATCH_TRIES; round++) {
      await progress(round === 1 ? "Writing the code" : `Rewriting the code (draft ${round}/${PATCH_TRIES})`);
      const reply = await ask(patchMessages, progress, PATCH_MAX_TOKENS);
      const { edits, errors } = parseEdits(reply);
      const problems = [...errors];
      let safety: SafetyItem[] = [];
      let applied: ReturnType<typeof applyEdits> | null = null;
      if (problems.length === 0) {
        applied = applyEdits(texts, edits);
        problems.push(...applied.errors);
        if (problems.length === 0 && applied.changed.size === 0) problems.push("The edits change nothing");
        if (problems.length === 0) {
          safety = checkPatch({ plan, map, before: texts, after: applied.changed });
          problems.push(...safety.filter((s) => !s.ok).map((s) => `${s.name}: ${s.detail}`));
        }
      }
      if (applied && problems.length === 0) {
        result = { after: applied.changed, created: applied.created, safety };
        break;
      }
      lastProblems = problems;
      rejected.push({ step: "code", problems });
      log(`Code draft ${round} rejected: ${problems.join(" | ")}`);
      patchMessages.push(
        { role: "assistant", content: reply },
        { role: "user", content: `These edits can't be used:\n- ${problems.join("\n- ")}\nSend the complete, corrected set of edit blocks for all files, nothing else.` },
      );
    }
    if (!result) return await failWith(["Couldn't prepare a safe fix: the code failed the checks 3 times. Last problems:", ...lastProblems], { plan, rejected });
    const patch = result;

    // 6. The preview
    await progress("Preparing the preview");
    const files = [...patch.after]
      .map(([path, after]) => {
        const before = texts.get(path) ?? "";
        const diff = diffLines(before, after);
        const isTest = map.files.get(path)?.isTest ?? isTestFile(path);
        return { path, isTest, created: patch.created.has(path), crlf: crlf.get(path) ?? false, before, after, added: diff.added, removed: diff.removed, hunks: diff.hunks };
      })
      .sort((a, b) => Number(a.isTest) - Number(b.isTest) || a.path.localeCompare(b.path));

    // Who uses each changed function, and what the plan says changes for them
    const impact: { symbol: string; path: string; from: string; line: number; kind: string; isTest: boolean; effect: string }[] = [];
    for (const c of plan.changes) {
      const seen = new Set<string>();
      for (const u of map.callersOf({ path: c.file, name: c.symbol })) {
        const key = `${u.path}|${u.from}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const isTest = map.files.get(u.path)?.isTest ?? false;
        const planned = plan.callers.find((p) => p.file === u.path && sameSymbol(p.symbol, u.from));
        impact.push({ symbol: c.symbol, path: u.path, from: u.from, line: u.line, kind: u.kind, isTest, effect: planned?.effect || (isTest ? "existing test: must keep passing" : "") });
      }
    }

    const warnings: string[] = [];
    if (event.release && !commit.startsWith(event.release) && !event.release.startsWith(commit)) {
      warnings.push(`The crash came from release ${event.release.slice(0, 12)}; this fix is based on the latest ${gh.branch} (${commit.slice(0, 7)}). Lines may have moved since.`);
    }
    for (const path of new Set(plan.changes.map((c) => c.file))) {
      if (map.testsFor(path).length === 0) warnings.push(`No existing test imports ${path}: only the new test checks this change.`);
    }
    if (!rules) warnings.push("No TRACEWISE.md in the repo: the agent had no project rules to follow.");
    if (aiSources.length === 0) warnings.push("No AI analysis for this issue: the plan is based on the stack trace and the code only.");

    const validIds = new Set(aiSources.map((s) => s.id));
    const why = plan.why.map((w) => ({ text: w.text, sources: w.sources.filter((id) => validIds.has(id)) })).filter((w) => w.text.trim());

    const saved = await FixModel.updateOne(fixKey, {
      $set: { status: "ready", preparedAt: new Date(), plan, why, risks: plan.risks, files, safety: patch.safety, impact, warnings, rejected },
      $unset: { progress: 1 },
    });
    if (saved.matchedCount === 0) return "cancelled";
    log(`Preview ready: ${files.map((f) => `${f.path} +${f.added} -${f.removed}`).join(", ")}`);
    return "ready";
  } catch (err) {
    if (err instanceof Cancelled) return "cancelled";
    throw err;
  }
}

/** The job gave up (worker): show why on the issue page */
export function markFixFailed(fixId: string, error: string) {
  return FixModel.updateOne({ _id: fixId, status: "preparing" }, { $set: { status: "failed", failures: [error.slice(0, 500)], preparedAt: new Date() }, $unset: { progress: 1 } });
}
