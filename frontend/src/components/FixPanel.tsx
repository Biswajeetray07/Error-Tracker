import { Check, GitPullRequest, X } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { api, toApiError, type ApiError } from "../lib/api";
import { dateTime, plural, timeAgo } from "../lib/format";
import { inputClass } from "../lib/styles";
import type { AiSource, Fix, FixFile, FixResponse, FixRun, Issue } from "../lib/types";
import { useLiveUpdates } from "../lib/live";
import { useProject } from "../lib/project-outlet";
import { useApi } from "../lib/useApi";
import { cn } from "../lib/utils";
import { Badge, Button, Card, Disclosure, ErrorBox, LearnMore, Loading, Notice, Subsection, Working, type StepState } from "./ui";

const TITLE = (
  <span className="flex items-center gap-2">
    <GitPullRequest className="h-4 w-4 text-brand" aria-hidden />
    AI fix agent
  </span>
);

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

const STEPS = ["Fix prepared", "Tests passed", "Merged by you", "Confirmed live"];

/** Where the fix is on its way to production: one state per step of STEPS (null = no progress to show) */
function progress(status: Fix["status"]): StepState[] | null {
  switch (status) {
    case "preparing":
      return ["active", "todo", "todo", "todo"];
    case "failed":
      return ["failed", "todo", "todo", "todo"];
    case "ready":
      return ["done", "todo", "todo", "todo"];
    case "applying":
    case "testing":
      return ["done", "active", "todo", "todo"];
    case "not_fixed":
    case "outdated":
    case "needs_approval":
      return ["done", "failed", "todo", "todo"];
    case "pr_ready":
      return ["done", "done", "active", "todo"];
    case "closed":
      return ["done", "done", "failed", "todo"];
    case "merged":
      return ["done", "done", "done", "active"];
    case "confirmed":
      return ["done", "done", "done", "done"];
    case "regressed":
      return ["done", "done", "done", "failed"];
    default:
      return null;
  }
}

/** The four steps in a row, joined by lines */
function Progress({ states }: { states: StepState[] }) {
  return (
    <ol className="flex items-start">
      {STEPS.map((label, i) => {
        const state = states[i]!;
        return (
          <li key={label} className="relative flex flex-1 flex-col items-center text-center">
            {i > 0 && (
              <span
                className={cn("absolute top-3 right-1/2 h-px w-full -translate-y-1/2", state === "todo" ? "bg-border" : "bg-success/40")}
                aria-hidden
              />
            )}
            <span
              className={cn(
                "relative grid h-6 w-6 place-items-center rounded-full text-[11px] font-semibold",
                state === "done" && "bg-success text-white",
                state === "failed" && "bg-danger text-white",
                state === "active" && "bg-card text-brand ring-1 ring-brand/50",
                state === "todo" && "bg-card text-faint ring-1 ring-border",
              )}
            >
              {state === "done" ? (
                <Check className="h-3.5 w-3.5" aria-label="done" />
              ) : state === "failed" ? (
                <X className="h-3.5 w-3.5" aria-label="failed" />
              ) : state === "active" ? (
                <span className="h-2 w-2 animate-pulse rounded-full bg-brand" aria-label="in progress" />
              ) : (
                i + 1
              )}
            </span>
            <span
              className={cn(
                "mt-2 px-1 text-[11px] leading-tight sm:text-xs",
                state === "todo" ? "text-faint" : state === "failed" ? "font-medium text-danger" : "font-medium text-foreground",
              )}
            >
              {label}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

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
  // Live: the worker finished a step of this issue's fix (preview ready, tests, pull request, failed)
  const { live } = useProject();
  useLiveUpdates(live, (issues) => {
    if (issues.some((i) => i.id === issue._id && i.kinds.includes("fix"))) reload();
  });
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
        <Card title={TITLE}>{loadError ? <ErrorBox error={loadError} /> : <Loading />}</Card>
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
  const steps = fix ? progress(fix.status) : null;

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
      <Card title={TITLE} description="A fix on a new branch, tested, as a pull request. It never merges." actions={actions}>
        <div className="space-y-5 text-sm">
          <ErrorBox error={error ?? loadError} />

          {steps && (
            <div className="rounded-xl border border-border/70 bg-muted/30 px-2 py-4">
              <Progress states={steps} />
            </div>
          )}

          {!fix && !blocked && (
            <p className="text-muted-foreground">
              Reads <span className="font-mono text-xs text-foreground">{agent.github}</span>, writes a fix with a test that reproduces the crash, and shows it
              here first. <LearnMore section="fix-agent">How it works</LearnMore>
            </p>
          )}
          {blocked && (
            <Notice title="Not set up yet">
              {blocked}{" "}
              {agent.ai && (
                <Link to={`/projects/${projectId}/settings?tab=agent`} className="font-medium text-brand hover:underline">
                  Open Settings →
                </Link>
              )}
            </Notice>
          )}

          {fix?.status === "preparing" && (
            <Working title={`${fix.progress ?? "Working"}…`}>
              Started {timeAgo(fix.requestedAt ?? undefined, now)}. Usually a few minutes.
            </Working>
          )}

          {fix?.status === "failed" && <Failed fix={fix} now={now} />}
          {(fix?.status === "cancelled" || fix?.status === "replaced") && (
            <p className="text-muted-foreground">
              The last fix attempt was {STATUS_NAME[fix.status]} {timeAgo(fix.requestedAt ?? undefined, now)}.
            </p>
          )}

          {fix?.status === "ready" && (
            <>
              <Preview fix={fix} sources={issue.ai?.sources ?? []} now={now} />
              {confirming ? (
                <Notice tone="brand" title="Apply this fix?">
                  <p>
                    One commit on a new branch <span className="font-mono text-xs">tracewise/fix-{issue._id}</span> in <span className="font-mono text-xs">{repo}</span>.
                    GitHub Actions run your tests (up to 3 attempts); when they pass, a pull request is opened.
                  </p>
                  <p className="mt-2 text-xs text-muted-foreground">
                    <span className="font-mono">{fix.branch}</span> is not changed: you merge the pull request yourself.
                  </p>
                  <div className="mt-3 flex gap-2">
                    <Button variant="primary" onClick={() => void apply(fix.id)} disabled={busy}>
                      Apply now
                    </Button>
                    <Button variant="ghost" onClick={() => setConfirming(false)} disabled={busy}>
                      Back
                    </Button>
                  </div>
                </Notice>
              ) : (
                <div className="flex flex-col gap-3 rounded-lg border border-border bg-muted/40 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                  <span className="text-xs text-muted-foreground">Nothing is written to GitHub until you apply it.</span>
                  <div className="flex flex-wrap gap-2">
                    <Button variant="ghost" onClick={() => void cancel()} disabled={busy}>
                      Dismiss
                    </Button>
                    <Button onClick={() => setHintOpen((v) => !v)} disabled={busy}>
                      Try another way
                    </Button>
                    <Button variant="primary" onClick={() => setConfirming(true)} disabled={busy}>
                      Apply fix
                    </Button>
                  </div>
                </div>
              )}
            </>
          )}

          {(fix?.status === "applying" || fix?.status === "testing") && (
            <>
              <Working title={`${fix.progress ?? "Working"}…`}>
                {fix.fixBranch && (
                  <>
                    Branch{" "}
                    <a href={`https://github.com/${repo}/tree/${fix.fixBranch}`} target="_blank" rel="noreferrer" className="font-mono text-brand hover:underline">
                      {fix.fixBranch}
                    </a>
                    . Cancel deletes the branch; no pull request is opened.
                  </>
                )}
              </Working>
              <Runs fix={fix} repo={repo} now={now} />
              <ApprovedFix fix={fix} sources={issue.ai?.sources ?? []} now={now} />
            </>
          )}

          {fix?.status === "pr_ready" && (
            <>
              <Notice
                tone="success"
                title={
                  <>
                    Fix ready on branch <span className="font-mono text-xs">{fix.fixBranch}</span>: review and merge it
                  </>
                }
              >
                <p>
                  The tests passed on attempt {fix.testAttempt ?? 1} of 3.{" "}
                  {fix.prUrl && (
                    <a href={fix.prUrl} target="_blank" rel="noreferrer" className="font-medium text-brand hover:underline">
                      Open pull request #{fix.prNumber} →
                    </a>
                  )}
                </p>
                <p className="mt-1 text-xs text-muted-foreground">After you merge it, Tracewise watches production for the crash.</p>
              </Notice>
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
              <Notice
                tone={fix.status === "not_fixed" ? "danger" : "warning"}
                title={fix.status === "not_fixed" ? "The agent couldn't fix it" : fix.status === "outdated" ? "The code changed since this preview" : "Needs your approval again"}
              >
                <Reasons items={fix.failures} />
              </Notice>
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
            <Disclosure title={`Earlier attempts (${data.earlier.length})`}>
              <ul className="space-y-2.5 text-xs">
                {data.earlier.map((e) => (
                  <li key={e.id}>
                    <span className="font-medium text-foreground">#{e.attempt}</span> <span className="text-muted-foreground">{STATUS_NAME[e.status]} · {timeAgo(e.requestedAt ?? undefined, now)}</span>
                    {e.hint && <span className="text-muted-foreground"> · note: “{e.hint}”</span>}
                    {e.approach && <span className="mt-0.5 block text-foreground/80">{e.approach}</span>}
                    {!e.approach && e.failure && <span className="mt-0.5 block text-danger">{e.failure}</span>}
                  </li>
                ))}
              </ul>
            </Disclosure>
          )}
        </div>
      </Card>
    </div>
  );
}

function HintForm({ hint, onHint, busy, onSubmit, label }: { hint: string; onHint: (v: string) => void; busy: boolean; onSubmit: () => void; label: string }) {
  return (
    <div className="animate-fade-in space-y-3 rounded-lg border border-border bg-muted/40 p-4">
      <div className="space-y-1.5">
        <label className="block text-sm font-medium text-foreground" htmlFor="fix-hint">
          Note for the agent <span className="font-normal text-muted-foreground">(optional)</span>
        </label>
        <textarea id="fix-hint" rows={2} maxLength={1000} value={hint} onChange={(e) => onHint(e.target.value)} className={inputClass} />
        <p className="text-xs text-muted-foreground">For example: “fix it in the caller instead”, “reject unknown codes with a 400”.</p>
      </div>
      <Button variant="primary" onClick={onSubmit} disabled={busy}>
        {label}
      </Button>
    </div>
  );
}

function Failed({ fix, now }: { fix: Fix; now: number }) {
  return (
    <div className="space-y-3">
      <Notice tone="danger" title={<>No safe fix this time{fix.preparedAt && <> ({timeAgo(fix.preparedAt, now)})</>}</>}>
        <Reasons items={fix.failures} />
      </Notice>
      <Rejected fix={fix} />
    </div>
  );
}

/** Why the agent stopped, as a list */
function Reasons({ items }: { items: string[] }) {
  return (
    <ul className="list-disc space-y-1 pl-5 text-xs marker:text-faint">
      {items.map((f, i) => (
        <li key={i} className="wrap-break-word">
          {f}
        </li>
      ))}
    </ul>
  );
}

/** Drafts the checks sent back to the model: shows the checks at work */
function Rejected({ fix }: { fix: Fix }) {
  if (fix.rejected.length === 0) return null;
  return (
    <Disclosure title={`The checks sent back ${plural(fix.rejected.length, "draft")} before ${fix.status === "ready" ? "this one passed" : "giving up"}`}>
      <ol className="list-decimal space-y-1.5 pl-5 text-xs text-muted-foreground marker:text-faint">
        {fix.rejected.map((r, i) => (
          <li key={i}>
            <span className="font-medium text-foreground">{r.step === "plan" ? "Plan" : "Code"}:</span> {r.problems.join("; ")}
          </li>
        ))}
      </ol>
    </Disclosure>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return <Subsection title={title}>{children}</Subsection>;
}

function Preview({ fix, sources, now }: { fix: Fix; sources: AiSource[]; now: number }) {
  const plan = fix.plan;
  const byId = new Map(sources.map((s) => [s.id, s]));
  const appFiles = fix.files.filter((f) => !f.isTest);
  const testFiles = fix.files.filter((f) => f.isTest);
  const passed = fix.safety.filter((s) => s.ok).length;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-2">
        {fix.status === "ready" && <Badge className="bg-warning/10 text-warning ring-warning/30">Preview: nothing written to GitHub yet</Badge>}
        <Badge className="bg-success/10 text-success ring-success/30">
          {passed}/{fix.safety.length} safety checks passed
        </Badge>
        {fix.attempt > 1 && <Badge>attempt {fix.attempt}</Badge>}
        {fix.crash && (
          <span className="text-xs text-muted-foreground">
            crash: <span className="font-mono">{fix.crash.symbol}</span> in <span className="font-mono">{fix.crash.path}:{fix.crash.line}</span>
          </span>
        )}
      </div>

      {fix.hint && (
        <p className="text-xs text-muted-foreground">
          Your note: “{fix.hint}”
        </p>
      )}

      {plan && (
        <>
          <Section title="What's wrong">
            <p className="leading-relaxed text-foreground">{plan.cause}</p>
          </Section>
          <Section title="The fix">
            <p className="leading-relaxed text-foreground">{plan.approach}</p>
            {plan.changes.length > 0 && (
              <ul className="mt-2 list-disc space-y-1 pl-5 text-foreground/80 marker:text-faint">
                {plan.changes.map((c, i) => (
                  <li key={i}>
                    <span className="font-mono text-xs">{c.symbol}</span> <span className="text-xs text-muted-foreground">({c.file})</span>
                    {c.change && <>: {c.change}</>}
                  </li>
                ))}
              </ul>
            )}
          </Section>
          {plan.behaviourChange && (
            <Section title="What changes for users">
              <p className="leading-relaxed text-foreground">{plan.behaviourChange}</p>
            </Section>
          )}
        </>
      )}

      {fix.why.length > 0 && (
        <Section title="Why (from the AI analysis)">
          <ul className="list-disc space-y-1.5 pl-5 leading-relaxed text-foreground marker:text-faint">
            {fix.why.map((w, i) => (
              <li key={i}>
                {w.text}
                {w.sources.map((id) => (
                  <span
                    key={id}
                    title={byId.get(id)?.label ?? id}
                    className="mx-0.5 rounded bg-muted px-1 py-px align-baseline font-mono text-[11px] font-semibold text-foreground/80 ring-1 ring-inset ring-border"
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
            <p className="mb-2 text-foreground/80">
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
          <p className="text-xs text-muted-foreground">Nothing else in the app calls the changed code (route handlers are called by the web server).</p>
        ) : (
          <ul className="space-y-1">
            {fix.impact.map((u, i) => (
              <li key={i} className="text-xs">
                <span className="font-mono text-foreground">{u.from}</span>{" "}
                <span className="text-muted-foreground">
                  ({u.path}:{u.line}) {u.kind === "call" ? "calls" : "uses"} <span className="font-mono">{u.symbol}</span>
                </span>
                {u.isTest && <Badge className="ml-1 bg-muted text-muted-foreground ring-border">test</Badge>}
                {u.effect && <span className="block pl-3 text-muted-foreground">→ {u.effect}</span>}
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="Safety checks">
        <ul className="space-y-1.5 text-xs">
          {fix.safety.map((s) => (
            <li key={s.name} className={`flex gap-2 ${s.ok ? "text-foreground/80" : "text-danger"}`}>
              {s.ok ? <Check className="mt-px h-3.5 w-3.5 shrink-0 text-success" aria-label="passed" /> : <X className="mt-px h-3.5 w-3.5 shrink-0 text-danger" aria-label="failed" />}
              <span>
                <span className="font-medium">{s.name}</span>
                {s.detail && <span className="text-muted-foreground">: {s.detail}</span>}
              </span>
            </li>
          ))}
        </ul>
        <p className="mt-2 text-xs text-muted-foreground">The tests themselves run in the repo's GitHub Actions once the fix is applied.</p>
      </Section>

      {(fix.risks.length > 0 || fix.warnings.length > 0) && (
        <Section title="Risks and warnings">
          <ul className="list-disc space-y-1 pl-5 text-foreground/80 marker:text-faint">
            {fix.risks.map((r, i) => (
              <li key={`r${i}`}>{r}</li>
            ))}
            {fix.warnings.map((w, i) => (
              <li key={`w${i}`} className="text-warning">
                {w}
              </li>
            ))}
          </ul>
        </Section>
      )}

      <Rejected fix={fix} />

      <p className="border-t border-border/60 pt-3 text-xs text-muted-foreground">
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
  add: "bg-success/10 text-success",
  del: "bg-danger/10 text-danger",
  context: "text-foreground/80",
} as const;
const SIGN = { add: "+", del: "-", context: " " } as const;

/** One file's diff with old and new line numbers */
function FileDiff({ file }: { file: FixFile }) {
  return (
    <div className="overflow-hidden rounded-lg border border-border">
      <div className="flex items-center justify-between gap-2 border-b border-border bg-muted/60 px-3.5 py-2 text-xs">
        <span className="font-mono font-medium text-foreground">
          {file.path}
          {file.created && <Badge className="ml-2 bg-info/10 text-info ring-info/30">new file</Badge>}
        </span>
        <span className="shrink-0 font-mono">
          <span className="text-success">+{file.added}</span> <span className="text-danger">-{file.removed}</span>
        </span>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full border-collapse font-mono text-xs leading-5">
          <tbody>
            {file.hunks.map((h, hi) => [
              <tr key={`h${hi}`} className="bg-muted text-muted-foreground">
                <td colSpan={4} className="px-3 py-0.5">
                  @@ -{h.oldStart},{h.oldLines} +{h.newStart},{h.newLines} @@
                </td>
              </tr>,
              ...h.lines.map((l, li) => (
                <tr key={`${hi}-${li}`} className={ROW_STYLE[l.kind]}>
                  <td className="w-10 select-none px-2 text-right text-faint">{l.oldLine ?? ""}</td>
                  <td className="w-10 select-none px-2 text-right text-faint">{l.newLine ?? ""}</td>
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
  waiting: "bg-muted text-muted-foreground ring-border",
  running: "bg-info/10 text-info ring-info/30",
  passed: "bg-success/10 text-success ring-success/30",
  failed: "bg-danger/10 text-danger ring-danger/30",
};

/** Every commit the agent pushed and its GitHub Actions result (kept after the fix ends) */
function Runs({ fix, repo, now }: { fix: Fix; repo: string; now: number }) {
  if (fix.runs.length === 0) return null;
  return (
    <Section title="Test attempts (GitHub Actions)">
      <ol className="divide-y divide-border/60 overflow-hidden rounded-lg border border-border">
        {fix.runs.map((r) => (
          <li key={r.attempt} className="px-3.5 py-2.5 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium text-foreground">Attempt {r.attempt}/3</span>
              <Badge className={RUN_STYLE[r.status]}>{r.status}</Badge>
              {r.commit && (
                <a href={`https://github.com/${repo}/commit/${r.commit}`} target="_blank" rel="noreferrer" className="font-mono text-brand hover:underline">
                  {r.commit.slice(0, 7)}
                </a>
              )}
              {r.runUrl && (
                <a href={r.runUrl} target="_blank" rel="noreferrer" className="text-brand hover:underline">
                  view run →
                </a>
              )}
              {r.startedAt && <span className="text-faint">{timeAgo(r.startedAt, now)}</span>}
            </div>
            {r.changes.length > 0 && <p className="mt-0.5 font-mono text-muted-foreground">{r.changes.join(", ")}</p>}
            {r.failedStep && <p className="mt-0.5 text-danger">Failed step: {r.failedStep}</p>}
            {r.output && (
              <Disclosure title="Test output" className="mt-2">
                <pre className="max-h-80 overflow-auto rounded-md bg-code p-3 font-mono text-[11px] leading-relaxed text-code-foreground">{r.output}</pre>
              </Disclosure>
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
    <Disclosure title={`${title} (${plural(fix.files.length, "file")})`}>
      <Preview fix={fix} sources={sources} now={now} />
    </Disclosure>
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
    <a href={fix.prUrl} target="_blank" rel="noreferrer" className="font-medium text-brand hover:underline">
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
        <Notice tone="brand" title="Merged: waiting to see the fix in production">
          <p>
            You merged {pr} {timeAgo(fix.mergedAt ?? undefined, now)}
            {merge && <> (commit {merge})</>}.
          </p>
          {fix.productionRelease ? (
            <p className="mt-1">
              Release <ReleaseName release={fix.productionRelease} repo={repo} /> contains the fix and is running since{" "}
              {timeAgo(fix.productionSeenAt ?? undefined, now)}. If it doesn't crash with this error by {dateTime(fix.confirmBy ?? undefined)}, the fix is
              confirmed and the issue resolved.
            </p>
          ) : (
            <p className="mt-1">
              No release with the fix has been seen yet. Deploy it: Tracewise sees each new release in the app's events and logs, asks GitHub whether it
              contains the merge commit, and then watches it for {plural(confirmMinutes, "minute")}.
            </p>
          )}
        </Notice>
      )}

      {fix.status === "confirmed" && (
        <Notice tone="success" title="Fix confirmed in production">
          <p>
            Release {fix.productionRelease && <ReleaseName release={fix.productionRelease} repo={repo} />} contains {pr} and ran
            {ranMinutes !== null ? ` ${plural(ranMinutes, "minute")}` : ""} without this error, so the issue was resolved{" "}
            {timeAgo(fix.confirmedAt ?? undefined, now)}. If the error comes back in a release with the fix, the issue reopens and you get an alert.
          </p>
        </Notice>
      )}

      {fix.status === "regressed" && (
        <Notice tone="danger" title="The error came back after the fix">
          <p>
            Release {fix.regressedRelease && <ReleaseName release={fix.regressedRelease} repo={repo} />} contains {pr}, but this error happened in it{" "}
            {timeAgo(fix.regressedAt ?? undefined, now)}. The fix didn't cover every case: try another fix.
          </p>
        </Notice>
      )}

      {fix.status === "closed" && (
        <Notice title="Pull request closed without merging">
          <p>
            {pr} was closed {timeAgo(fix.closedAt ?? undefined, now)}. The branch <span className="font-mono">{fix.fixBranch}</span> is kept, so you can
            reopen it on GitHub.
          </p>
        </Notice>
      )}

      {fix.releaseChecks.length > 0 && (
        <Disclosure title={`Releases seen since the merge (${fix.releaseChecks.length})`}>
          <ul className="space-y-1.5 text-xs text-muted-foreground">
            {fix.releaseChecks.map((c) => (
              <li key={c.release}>
                <ReleaseName release={c.release} repo={repo} /> ·{" "}
                {c.contains === true ? (
                  <span className="text-success">has the fix</span>
                ) : c.contains === false ? (
                  <span className="text-muted-foreground">older code, without the fix</span>
                ) : (
                  <span className="text-muted-foreground">GitHub doesn't know this release</span>
                )}{" "}
                · first seen {timeAgo(c.firstSeen ?? undefined, now)}
              </li>
            ))}
          </ul>
        </Disclosure>
      )}
    </>
  );
}
