import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { api, toApiError, type ApiError } from "../lib/api";
import { dateTime, plural, timeAgo } from "../lib/format";
import { inputClass } from "../lib/styles";
import type { AiSource, Fix, FixFile, FixResponse, FixRun, Issue } from "../lib/types";
import { useApi } from "../lib/useApi";
import { Badge, Button, Card, ErrorBox, Loading } from "./ui";

interface Props {
  projectId: string;
  issue: Issue;
  now: number;
}

const STATUS_NAME: Record<Fix["status"], string> = {
  preparing: "preparing",
  ready: "ready for review",
  failed: "failed",
  cancelled: "cancelled",
  replaced: "replaced by a newer attempt",
  applying: "being applied",
  testing: "being tested",
  pr_ready: "pull request opened",
  not_fixed: "not fixed",
  outdated: "outdated (the code changed)",
  needs_approval: "waiting for your approval",
  merged: "merged, waiting for production",
  closed: "pull request closed without merging",
  confirmed: "confirmed in production",
  regressed: "came back after the fix",
};

/** Statuses where the worker is busy: the card checks for news */
const WORKING: Fix["status"][] = ["preparing", "applying", "testing"];
/** Statuses that end with a reason the user should read */
const STOPPED: Fix["status"][] = ["not_fixed", "outdated", "needs_approval"];
/** After the pull request: the worker's fix tracker checks these once a minute */
const TRACKED: Fix["status"][] = ["pr_ready", "merged"];
/** The pull request's story after it was opened */
const AFTER_PR: Fix["status"][] = ["merged", "closed", "confirmed", "regressed"];

/**
 * The AI fix agent. "Fix the error" prepares a fix and shows it here (plan,
 * diff, new test, who is affected, safety checks): nothing is written to
 * GitHub (12c). "Apply fix" commits it to a tracewise/ branch, waits for the
 * repo's GitHub Actions (up to 3 attempts) and opens a pull request (12d).
 * After that the card follows the PR: merged or closed, then "Fix confirmed in
 * production" or "came back" (12d-2). Alerts link here with #fix.
 */
export function FixPanel({ projectId, issue, now }: Props) {
  const base = `/api/dashboard/projects/${projectId}/issues/${issue._id}/fix`;
  const { data, error: loadError, reload } = useApi<FixResponse>(base);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [hintOpen, setHintOpen] = useState(false);
  const [hint, setHint] = useState("");
  const [confirming, setConfirming] = useState(false);

  const fix = data?.fix ?? null;
  const working = fix !== null && WORKING.includes(fix.status);
  const tracked = fix !== null && TRACKED.includes(fix.status);
  const loaded = Boolean(data);

  // While the worker prepares or applies the fix, check every 3 s.
  // After the PR, the worker looks once a minute: check every 15 s.
  useEffect(() => {
    if (!working && !tracked) return;
    const timer = setInterval(reload, working ? 3000 : 15_000);
    return () => clearInterval(timer);
  }, [working, tracked, reload]);

  // Alerts link to <issue page>#fix: scroll here once the card has loaded
  useEffect(() => {
    if (loaded && window.location.hash === "#fix") document.getElementById("fix")?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [loaded]);

  async function send(path: string, body?: unknown) {
    setError(null);
    setBusy(true);
    try {
      await api(path, { method: "POST", body });
      setHintOpen(false);
      setHint("");
      setConfirming(false);
      reload();
    } catch (err) {
      setError(toApiError(err));
    } finally {
      setBusy(false);
    }
  }
  /** `another`: "Try another way" (the agent is told not to repeat the open preview's approach) */
  const start = (withHint?: string, another = false) => send(base, { ...(withHint ? { hint: withHint } : {}), ...(another ? { another: true } : {}) });
  const cancel = () => send(`${base}/cancel`);
  const apply = (fixId: string) => send(`${base}/apply`, { fixId });

  if (!data) {
    return (
      <div id="fix" className="scroll-mt-4">
        <Card title="AI fix agent">{loadError ? <ErrorBox error={loadError} /> : <Loading />}</Card>
      </div>
    );
  }

  const { agent } = data;
  const blocked = !agent.ai
    ? "AI is off: set LLM_API_KEY and LLM_MODEL in backend/.env, then restart the API and worker."
    : !agent.github
      ? "Connect the app's GitHub repository first."
      : !agent.ready
        ? "The GitHub connection check isn't passing."
        : null;
  const open = working || fix?.status === "ready" || fix?.status === "pr_ready" || fix?.status === "merged" || fix?.status === "confirmed";
  const repo = agent.github ?? "";

  const actions = working ? (
    <Button onClick={() => void cancel()} disabled={busy} title={fix?.fixBranch ? `Stops the agent and deletes ${fix.fixBranch}` : undefined}>
      Cancel
    </Button>
  ) : (
    !open &&
    !blocked && (
      <Button variant="primary" onClick={() => void start()} disabled={busy}>
        {fix?.status === "failed" ? "Try again" : fix?.status === "regressed" ? "Try another fix" : "Fix the error"}
      </Button>
    )
  );

  return (
    <div id="fix" className="scroll-mt-4">
      <Card title="AI fix agent" actions={actions}>
        <div className="space-y-3 text-sm">
          <ErrorBox error={error ?? loadError} />

          {!fix && !blocked && (
            <p className="text-slate-600">
              Want the agent to fix this? It reads the code in <span className="font-mono text-xs">{agent.github}</span>, plans a fix, writes it with a test
              that reproduces the crash, and shows it to you here. Nothing is written to GitHub until you approve it.
            </p>
          )}
          {blocked && (
            <p className="text-slate-500">
              {blocked}{" "}
              {agent.ai && (
                <Link to={`/projects/${projectId}/settings`} className="text-indigo-700 hover:underline">
                  Open Settings →
                </Link>
              )}
            </p>
          )}

          {fix?.status === "preparing" && (
            <div className="space-y-1">
              <p className="flex items-center gap-2 text-slate-700">
                <span className="h-4 w-4 animate-spin rounded-full border-2 border-slate-300 border-t-indigo-600" />
                {fix.progress ?? "Working"}…
              </p>
              <p className="text-xs text-slate-500">
                Started {timeAgo(fix.requestedAt ?? undefined, now)}. Usually a few minutes on the free AI tier (it waits when the rate limit is hit).
              </p>
            </div>
          )}

          {fix?.status === "failed" && <Failed fix={fix} now={now} />}
          {(fix?.status === "cancelled" || fix?.status === "replaced") && (
            <p className="text-slate-500">
              The last fix attempt was {STATUS_NAME[fix.status]} {timeAgo(fix.requestedAt ?? undefined, now)}.
            </p>
          )}

          {fix?.status === "ready" && (
            <>
              <Preview fix={fix} sources={issue.ai?.sources ?? []} now={now} />
              {confirming ? (
                <div className="space-y-2 rounded-md border border-indigo-200 bg-indigo-50 p-3 text-slate-800">
                  <p>
                    This creates the branch <span className="font-mono text-xs">tracewise/fix-{issue._id}</span> in <span className="font-mono text-xs">{repo}</span>{" "}
                    with one commit on top of the latest <span className="font-mono text-xs">{fix.branch}</span>. GitHub Actions then run your tests (up to 3
                    attempts; after a failure the agent may change only the files shown above). When they pass, a pull request is opened.
                  </p>
                  <p className="text-xs text-slate-600">
                    Your <span className="font-mono">{fix.branch}</span> branch is not changed: you review and merge the pull request yourself.
                  </p>
                  <div className="flex gap-2">
                    <Button variant="primary" onClick={() => void apply(fix.id)} disabled={busy}>
                      Apply now
                    </Button>
                    <Button variant="ghost" onClick={() => setConfirming(false)} disabled={busy}>
                      Back
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
                  <Button variant="primary" onClick={() => setConfirming(true)} disabled={busy}>
                    Apply fix
                  </Button>
                  <Button onClick={() => setHintOpen((v) => !v)} disabled={busy}>
                    Try another way
                  </Button>
                  <Button variant="ghost" onClick={() => void cancel()} disabled={busy}>
                    Dismiss
                  </Button>
                  <span className="text-xs text-slate-500">Nothing is written to GitHub until you apply it.</span>
                </div>
              )}
            </>
          )}

          {(fix?.status === "applying" || fix?.status === "testing") && (
            <>
              <div className="space-y-1">
                <p className="flex items-center gap-2 text-slate-700">
                  <span className="h-4 w-4 animate-spin rounded-full border-2 border-slate-300 border-t-indigo-600" />
                  {fix.progress ?? "Working"}…
                </p>
                {fix.fixBranch && (
                  <p className="text-xs text-slate-500">
                    Branch{" "}
                    <a href={`https://github.com/${repo}/tree/${fix.fixBranch}`} target="_blank" rel="noreferrer" className="font-mono text-indigo-700 hover:underline">
                      {fix.fixBranch}
                    </a>
                    . Cancel deletes the branch; no pull request is opened.
                  </p>
                )}
              </div>
              <Runs fix={fix} repo={repo} now={now} />
              <ApprovedFix fix={fix} sources={issue.ai?.sources ?? []} now={now} />
            </>
          )}

          {fix?.status === "pr_ready" && (
            <>
              <div className="rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-emerald-900">
                <p className="font-medium">
                  Fix ready on branch <span className="font-mono text-xs">{fix.fixBranch}</span>: review and merge it
                </p>
                <p className="mt-0.5 text-xs">
                  The tests passed on attempt {fix.testAttempt ?? 1} of 3.{" "}
                  {fix.prUrl && (
                    <a href={fix.prUrl} target="_blank" rel="noreferrer" className="font-medium text-emerald-800 underline">
                      Open pull request #{fix.prNumber} →
                    </a>
                  )}
                </p>
                <p className="mt-1 text-xs text-emerald-800">
                  Tracewise never merges. It checks once a minute whether you merged it, then watches production for the crash.
                </p>
              </div>
              <Runs fix={fix} repo={repo} now={now} />
              <ApprovedFix fix={fix} sources={issue.ai?.sources ?? []} now={now} title="The fix in the pull request" />
            </>
          )}

          {fix && AFTER_PR.includes(fix.status) && (
            <>
              <AfterPullRequest fix={fix} repo={repo} confirmMinutes={agent.confirmMinutes} now={now} />
              <ApprovedFix fix={fix} sources={issue.ai?.sources ?? []} now={now} title={fix.status === "closed" ? "The fix in the closed pull request" : "The merged fix"} />
            </>
          )}

          {fix && STOPPED.includes(fix.status) && (
            <>
              <div
                className={`rounded-md border px-3 py-2 ${fix.status === "not_fixed" ? "border-red-200 bg-red-50 text-red-800" : "border-amber-200 bg-amber-50 text-amber-900"}`}
              >
                <p className="font-medium">
                  {fix.status === "not_fixed" ? "The agent couldn't fix it" : fix.status === "outdated" ? "The code changed since this preview" : "Needs your approval again"}
                </p>
                <ul className="mt-1 list-disc space-y-0.5 pl-5 text-xs">
                  {fix.failures.map((f, i) => (
                    <li key={i} className="wrap-break-word">
                      {f}
                    </li>
                  ))}
                </ul>
              </div>
              <Runs fix={fix} repo={repo} now={now} />
            </>
          )}

          {(hintOpen || fix?.status === "failed") && !working && !blocked && (
            <HintForm
              hint={hint}
              onHint={setHint}
              busy={busy}
              onSubmit={() => void start(hint.trim(), fix?.status === "ready")}
              label={fix?.status === "ready" ? "Prepare a different fix" : "Try again with a note"}
            />
          )}

          {data.earlier.length > 0 && (
            <details className="text-xs text-slate-600">
              <summary className="cursor-pointer select-none text-slate-500">Earlier attempts ({data.earlier.length})</summary>
              <ul className="mt-1.5 space-y-1">
                {data.earlier.map((e) => (
                  <li key={e.id}>
                    <span className="font-medium">#{e.attempt}</span> {STATUS_NAME[e.status]} · {timeAgo(e.requestedAt ?? undefined, now)}
                    {e.hint && <> · note: “{e.hint}”</>}
                    {e.approach && <span className="block text-slate-500">{e.approach}</span>}
                    {!e.approach && e.failure && <span className="block text-red-700">{e.failure}</span>}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      </Card>
    </div>
  );
}

function HintForm({ hint, onHint, busy, onSubmit, label }: { hint: string; onHint: (v: string) => void; busy: boolean; onSubmit: () => void; label: string }) {
  return (
    <div className="space-y-2 rounded-md border border-slate-200 bg-slate-50 p-3">
      <label className="block text-xs font-medium text-slate-700" htmlFor="fix-hint">
        Optional note for the agent (e.g. "fix it in the caller instead", "reject unknown codes with a 400")
      </label>
      <textarea id="fix-hint" rows={2} maxLength={1000} value={hint} onChange={(e) => onHint(e.target.value)} className={inputClass} />
      <Button variant="primary" onClick={onSubmit} disabled={busy}>
        {label}
      </Button>
    </div>
  );
}

function Failed({ fix, now }: { fix: Fix; now: number }) {
  return (
    <div className="space-y-2">
      <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-red-800">
        <p className="font-medium">No safe fix this time{fix.preparedAt && <> ({timeAgo(fix.preparedAt, now)})</>}</p>
        <ul className="mt-1 list-disc space-y-0.5 pl-5 text-xs">
          {fix.failures.map((f, i) => (
            <li key={i} className="wrap-break-word">
              {f}
            </li>
          ))}
        </ul>
      </div>
      <Rejected fix={fix} />
    </div>
  );
}

/** Drafts the checks sent back to the model: shows the checks at work */
function Rejected({ fix }: { fix: Fix }) {
  if (fix.rejected.length === 0) return null;
  return (
    <details className="text-xs text-slate-600">
      <summary className="cursor-pointer select-none text-slate-500">
        The checks sent back {plural(fix.rejected.length, "draft")} before {fix.status === "ready" ? "this one passed" : "giving up"}
      </summary>
      <ol className="mt-1.5 list-decimal space-y-1 pl-5">
        {fix.rejected.map((r, i) => (
          <li key={i}>
            <span className="font-medium">{r.step === "plan" ? "Plan" : "Code"}:</span> {r.problems.join("; ")}
          </li>
        ))}
      </ol>
    </details>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">{title}</h3>
      <div className="mt-1">{children}</div>
    </section>
  );
}

function Preview({ fix, sources, now }: { fix: Fix; sources: AiSource[]; now: number }) {
  const plan = fix.plan;
  const byId = new Map(sources.map((s) => [s.id, s]));
  const appFiles = fix.files.filter((f) => !f.isTest);
  const testFiles = fix.files.filter((f) => f.isTest);
  const passed = fix.safety.filter((s) => s.ok).length;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        {fix.status === "ready" && <Badge className="bg-amber-50 text-amber-800 ring-amber-200">Preview: nothing written to GitHub yet</Badge>}
        <Badge className="bg-emerald-50 text-emerald-700 ring-emerald-200">
          {passed}/{fix.safety.length} safety checks passed
        </Badge>
        {fix.attempt > 1 && <Badge>attempt {fix.attempt}</Badge>}
        {fix.crash && (
          <span className="text-xs text-slate-500">
            crash: <span className="font-mono">{fix.crash.symbol}</span> in <span className="font-mono">{fix.crash.path}:{fix.crash.line}</span>
          </span>
        )}
      </div>

      {fix.hint && (
        <p className="text-xs text-slate-500">
          Your note: “{fix.hint}”
        </p>
      )}

      {plan && (
        <>
          <Section title="What's wrong">
            <p className="leading-relaxed text-slate-800">{plan.cause}</p>
          </Section>
          <Section title="The fix">
            <p className="leading-relaxed text-slate-800">{plan.approach}</p>
            {plan.changes.length > 0 && (
              <ul className="mt-1.5 list-disc space-y-0.5 pl-5 text-slate-700">
                {plan.changes.map((c, i) => (
                  <li key={i}>
                    <span className="font-mono text-xs">{c.symbol}</span> <span className="text-xs text-slate-500">({c.file})</span>
                    {c.change && <>: {c.change}</>}
                  </li>
                ))}
              </ul>
            )}
          </Section>
          {plan.behaviourChange && (
            <Section title="What changes for users">
              <p className="leading-relaxed text-slate-800">{plan.behaviourChange}</p>
            </Section>
          )}
        </>
      )}

      {fix.why.length > 0 && (
        <Section title="Why (from the AI analysis)">
          <ul className="list-disc space-y-1 pl-5 leading-relaxed text-slate-800">
            {fix.why.map((w, i) => (
              <li key={i}>
                {w.text}
                {w.sources.map((id) => (
                  <span
                    key={id}
                    title={byId.get(id)?.label ?? id}
                    className="mx-0.5 rounded bg-slate-100 px-1 py-px align-baseline font-mono text-[11px] font-semibold text-slate-700 ring-1 ring-inset ring-slate-200"
                  >
                    {id}
                  </span>
                ))}
              </li>
            ))}
          </ul>
        </Section>
      )}

      <Section title={`Code changes (${plural(appFiles.length, "file")})`}>
        <div className="space-y-3">
          {appFiles.map((f) => (
            <FileDiff key={f.path} file={f} />
          ))}
        </div>
      </Section>

      {testFiles.length > 0 && (
        <Section title="New test">
          {plan && (
            <p className="mb-2 text-slate-700">
              <span className="font-medium">“{plan.test.name}”</span>
              {plan.test.checks && <>: {plan.test.checks}</>}
            </p>
          )}
          <div className="space-y-3">
            {testFiles.map((f) => (
              <FileDiff key={f.path} file={f} />
            ))}
          </div>
        </Section>
      )}

      <Section title="Who uses the changed code">
        {fix.impact.length === 0 ? (
          <p className="text-xs text-slate-500">Nothing else in the app calls the changed code (route handlers are called by the web server).</p>
        ) : (
          <ul className="space-y-1">
            {fix.impact.map((u, i) => (
              <li key={i} className="text-xs">
                <span className="font-mono text-slate-800">{u.from}</span>{" "}
                <span className="text-slate-500">
                  ({u.path}:{u.line}) {u.kind === "call" ? "calls" : "uses"} <span className="font-mono">{u.symbol}</span>
                </span>
                {u.isTest && <Badge className="ml-1 bg-slate-100 text-slate-600 ring-slate-200">test</Badge>}
                {u.effect && <span className="block pl-3 text-slate-600">→ {u.effect}</span>}
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="Safety checks">
        <ul className="space-y-0.5 text-xs">
          {fix.safety.map((s) => (
            <li key={s.name} className={s.ok ? "text-slate-700" : "text-red-700"}>
              <span className={s.ok ? "text-emerald-600" : "text-red-600"}>{s.ok ? "✓" : "✗"}</span> <span className="font-medium">{s.name}</span>
              {s.detail && <span className="text-slate-500">: {s.detail}</span>}
            </li>
          ))}
        </ul>
        <p className="mt-1.5 text-xs text-slate-500">The tests themselves run in the repo's GitHub Actions once the fix is applied.</p>
      </Section>

      {(fix.risks.length > 0 || fix.warnings.length > 0) && (
        <Section title="Risks and warnings">
          <ul className="list-disc space-y-0.5 pl-5 text-slate-700">
            {fix.risks.map((r, i) => (
              <li key={`r${i}`}>{r}</li>
            ))}
            {fix.warnings.map((w, i) => (
              <li key={`w${i}`} className="text-amber-800">
                {w}
              </li>
            ))}
          </ul>
        </Section>
      )}

      <Rejected fix={fix} />

      <p className="border-t border-slate-100 pt-2 text-xs text-slate-400">
        {fix.model && <>{fix.model} · </>}
        {fix.branch && fix.commit && (
          <>
            based on {fix.branch} @ <span className="font-mono">{fix.commit.slice(0, 7)}</span> ·{" "}
          </>
        )}
        {fix.preparedAt && <span title={dateTime(fix.preparedAt)}>{timeAgo(fix.preparedAt, now)}</span>}
        <> · AI can be wrong: read the diff before applying.</>
      </p>
    </div>
  );
}

const ROW_STYLE = {
  add: "bg-emerald-50 text-emerald-900",
  del: "bg-red-50 text-red-900",
  context: "text-slate-700",
} as const;
const SIGN = { add: "+", del: "-", context: " " } as const;

/** One file's diff with old and new line numbers */
function FileDiff({ file }: { file: FixFile }) {
  return (
    <div className="overflow-hidden rounded-md border border-slate-200">
      <div className="flex items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-3 py-1.5 text-xs">
        <span className="font-mono font-medium text-slate-800">
          {file.path}
          {file.created && <Badge className="ml-2 bg-sky-50 text-sky-700 ring-sky-200">new file</Badge>}
        </span>
        <span className="shrink-0 font-mono">
          <span className="text-emerald-700">+{file.added}</span> <span className="text-red-700">-{file.removed}</span>
        </span>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full border-collapse font-mono text-xs leading-5">
          <tbody>
            {file.hunks.map((h, hi) => [
              <tr key={`h${hi}`} className="bg-slate-100 text-slate-500">
                <td colSpan={4} className="px-3 py-0.5">
                  @@ -{h.oldStart},{h.oldLines} +{h.newStart},{h.newLines} @@
                </td>
              </tr>,
              ...h.lines.map((l, li) => (
                <tr key={`${hi}-${li}`} className={ROW_STYLE[l.kind]}>
                  <td className="w-10 select-none px-2 text-right text-slate-400">{l.oldLine ?? ""}</td>
                  <td className="w-10 select-none px-2 text-right text-slate-400">{l.newLine ?? ""}</td>
                  <td className="w-4 select-none text-center">{SIGN[l.kind]}</td>
                  <td className="whitespace-pre pr-3">{l.text}</td>
                </tr>
              )),
            ])}
          </tbody>
        </table>
      </div>
    </div>
  );
}

const RUN_STYLE: Record<FixRun["status"], string> = {
  waiting: "bg-slate-100 text-slate-600 ring-slate-200",
  running: "bg-sky-50 text-sky-700 ring-sky-200",
  passed: "bg-emerald-50 text-emerald-700 ring-emerald-200",
  failed: "bg-red-50 text-red-700 ring-red-200",
};

/** Every commit the agent pushed and its GitHub Actions result (kept after the fix ends) */
function Runs({ fix, repo, now }: { fix: Fix; repo: string; now: number }) {
  if (fix.runs.length === 0) return null;
  return (
    <Section title="Test attempts (GitHub Actions)">
      <ol className="space-y-2">
        {fix.runs.map((r) => (
          <li key={r.attempt} className="text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium text-slate-800">Attempt {r.attempt}/3</span>
              <Badge className={RUN_STYLE[r.status]}>{r.status}</Badge>
              {r.commit && (
                <a href={`https://github.com/${repo}/commit/${r.commit}`} target="_blank" rel="noreferrer" className="font-mono text-indigo-700 hover:underline">
                  {r.commit.slice(0, 7)}
                </a>
              )}
              {r.runUrl && (
                <a href={r.runUrl} target="_blank" rel="noreferrer" className="text-indigo-700 hover:underline">
                  view run →
                </a>
              )}
              {r.startedAt && <span className="text-slate-400">{timeAgo(r.startedAt, now)}</span>}
            </div>
            {r.changes.length > 0 && <p className="mt-0.5 font-mono text-slate-500">{r.changes.join(", ")}</p>}
            {r.failedStep && <p className="mt-0.5 text-red-700">Failed step: {r.failedStep}</p>}
            {r.output && (
              <details className="mt-1">
                <summary className="cursor-pointer select-none text-slate-500">Test output</summary>
                <pre className="mt-1 max-h-80 overflow-auto rounded-md bg-slate-900 p-2 font-mono text-[11px] leading-relaxed text-slate-100">{r.output}</pre>
              </details>
            )}
          </li>
        ))}
      </ol>
    </Section>
  );
}

/** The fix as it is on the branch now (retries may have changed it), folded away */
function ApprovedFix({ fix, sources, now, title = "The approved fix" }: { fix: Fix; sources: AiSource[]; now: number; title?: string }) {
  return (
    <details className="rounded-md border border-slate-200 p-3">
      <summary className="cursor-pointer select-none text-sm font-medium text-slate-700">
        {title} ({plural(fix.files.length, "file")})
      </summary>
      <div className="mt-3">
        <Preview fix={fix} sources={sources} now={now} />
      </div>
    </details>
  );
}

const shortSha = (release: string) => (/^[0-9a-f]{40}$/i.test(release) ? release.slice(0, 7) : release);

/** A release name; git commits link to GitHub */
function ReleaseName({ release, repo }: { release: string; repo: string }) {
  if (!/^[0-9a-f]{40}$/i.test(release) || !repo) return <span className="font-mono text-xs">{release}</span>;
  return (
    <a href={`https://github.com/${repo}/commit/${release}`} target="_blank" rel="noreferrer" className="font-mono text-xs underline">
      {shortSha(release)}
    </a>
  );
}

/** After the pull request (12d-2): merged or closed, then confirmed in production or back again */
function AfterPullRequest({ fix, repo, confirmMinutes, now }: { fix: Fix; repo: string; confirmMinutes: number; now: number }) {
  const pr = fix.prUrl ? (
    <a href={fix.prUrl} target="_blank" rel="noreferrer" className="font-medium underline">
      pull request #{fix.prNumber}
    </a>
  ) : (
    <>pull request #{fix.prNumber}</>
  );
  const merge = fix.mergeCommit ? <ReleaseName release={fix.mergeCommit} repo={repo} /> : null;
  const ranMinutes =
    fix.productionSeenAt && fix.confirmedAt ? Math.round((new Date(fix.confirmedAt).getTime() - new Date(fix.productionSeenAt).getTime()) / 60_000) : null;

  return (
    <>
      {fix.status === "merged" && (
        <div className="rounded-md border border-indigo-200 bg-indigo-50 px-3 py-2 text-indigo-950">
          <p className="font-medium">Merged: waiting to see the fix in production</p>
          <p className="mt-0.5 text-xs">
            You merged {pr} {timeAgo(fix.mergedAt ?? undefined, now)}
            {merge && <> (commit {merge})</>}.
          </p>
          {fix.productionRelease ? (
            <p className="mt-1 text-xs">
              Release <ReleaseName release={fix.productionRelease} repo={repo} /> contains the fix and is running since{" "}
              {timeAgo(fix.productionSeenAt ?? undefined, now)}. If it doesn't crash with this error by {dateTime(fix.confirmBy ?? undefined)}, the fix is
              confirmed and the issue resolved.
            </p>
          ) : (
            <p className="mt-1 text-xs">
              No release with the fix has been seen yet. Deploy it: Tracewise sees each new release in the app's events and logs, asks GitHub whether it
              contains the merge commit, and then watches it for {plural(confirmMinutes, "minute")}.
            </p>
          )}
        </div>
      )}

      {fix.status === "confirmed" && (
        <div className="rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-emerald-900">
          <p className="font-medium">Fix confirmed in production</p>
          <p className="mt-0.5 text-xs">
            Release {fix.productionRelease && <ReleaseName release={fix.productionRelease} repo={repo} />} contains {pr} and ran
            {ranMinutes !== null ? ` ${plural(ranMinutes, "minute")}` : ""} without this error, so the issue was resolved{" "}
            {timeAgo(fix.confirmedAt ?? undefined, now)}. If the error comes back in a release with the fix, the issue reopens and you get an alert.
          </p>
        </div>
      )}

      {fix.status === "regressed" && (
        <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-red-800">
          <p className="font-medium">The error came back after the fix</p>
          <p className="mt-0.5 text-xs">
            Release {fix.regressedRelease && <ReleaseName release={fix.regressedRelease} repo={repo} />} contains {pr}, but this error happened in it{" "}
            {timeAgo(fix.regressedAt ?? undefined, now)}. The fix didn't cover every case: try another fix.
          </p>
        </div>
      )}

      {fix.status === "closed" && (
        <div className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-slate-700">
          <p className="font-medium">Pull request closed without merging</p>
          <p className="mt-0.5 text-xs">
            {pr} was closed {timeAgo(fix.closedAt ?? undefined, now)}. The branch <span className="font-mono">{fix.fixBranch}</span> is kept, so you can
            reopen it on GitHub.
          </p>
        </div>
      )}

      {fix.releaseChecks.length > 0 && (
        <details className="text-xs text-slate-600">
          <summary className="cursor-pointer select-none text-slate-500">Releases seen since the merge ({fix.releaseChecks.length})</summary>
          <ul className="mt-1.5 space-y-1">
            {fix.releaseChecks.map((c) => (
              <li key={c.release}>
                <ReleaseName release={c.release} repo={repo} /> ·{" "}
                {c.contains === true ? (
                  <span className="text-emerald-700">has the fix</span>
                ) : c.contains === false ? (
                  <span className="text-slate-500">older code, without the fix</span>
                ) : (
                  <span className="text-slate-500">GitHub doesn't know this release</span>
                )}{" "}
                · first seen {timeAgo(c.firstSeen ?? undefined, now)}
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}
