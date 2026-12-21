// The texts the fix agent writes to GitHub (Phase 12d): commit messages and
// the pull request. Pure functions (unit-tested in apply.test.ts).
import type { Plan } from "./fix-prompt.js";

/** Commits GitHub Actions may test before the agent gives up */
export const MAX_TEST_ATTEMPTS = 3;

export function commitMessage(symbol: string | null, issueTitle: string, approach: string, link: string): string {
  const subject = `Fix ${symbol ? `crash in ${symbol}` : "crash"}: ${issueTitle}`;
  return [subject.length > 72 ? `${subject.slice(0, 71)}…` : subject, "", approach, "", `Tracewise issue: ${link}`].join("\n");
}

export interface PullRequestInput {
  issueTitle: string;
  issueUrl: string;
  plan: Plan;
  files: { path: string; isTest: boolean; added: number; removed: number }[];
  impact: { from: string; path: string; line: number; isTest: boolean; effect: string }[];
  safety: { name: string; ok: boolean; detail: string }[];
  attempt: number;
  runUrl: string;
  model: string | null;
}

export function pullRequestText(p: PullRequestInput): { title: string; body: string } {
  const title = `Fix: ${p.issueTitle}`;
  const lines = [
    `Fixes the crash **${p.issueTitle}** ([Tracewise issue](${p.issueUrl})).`,
    "",
    "## Cause",
    p.plan.cause,
    "",
    "## The fix",
    p.plan.approach,
    ...p.plan.changes.map((c) => `- \`${c.symbol}\` (${c.file})${c.change ? `: ${c.change}` : ""}`),
    ...(p.plan.behaviourChange ? ["", "## What changes for users", p.plan.behaviourChange] : []),
    "",
    "## Files",
    ...p.files.map((f) => `- ${f.path} (+${f.added} -${f.removed})${f.isTest ? " (test)" : ""}`),
    "",
    "## New test",
    `"${p.plan.test.name}" in ${p.plan.test.file}${p.plan.test.checks ? `: ${p.plan.test.checks}` : ""}`,
  ];
  const callers = p.impact.filter((u) => !u.isTest);
  if (callers.length > 0) lines.push("", "## Who uses the changed code", ...callers.map((u) => `- ${u.from} (${u.path}:${u.line})${u.effect ? `: ${u.effect}` : ""}`));
  lines.push(
    "",
    "## Checks",
    `- GitHub Actions passed on attempt ${p.attempt} of ${MAX_TEST_ATTEMPTS} ([run](${p.runUrl}))`,
    `- Safety checks before committing: ${p.safety.filter((s) => s.ok).length}/${p.safety.length} passed`,
    ...p.safety.map((s) => `  - ${s.ok ? "✓" : "✗"} ${s.name}`),
  );
  if (p.plan.risks.length > 0) lines.push("", "## Review notes", ...p.plan.risks.map((r) => `- ${r}`));
  lines.push(
    "",
    "---",
    `Prepared by the Tracewise fix agent${p.model ? ` (${p.model})` : ""}. Tests only prove what they cover: please review before merging. The agent never merges.`,
  );
  return { title: title.length > 120 ? `${title.slice(0, 119)}…` : title, body: lines.join("\n") };
}
