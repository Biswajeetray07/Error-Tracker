import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { api, toApiError, type ApiError } from "../lib/api";
import { dateTime, plural, timeAgo } from "../lib/format";
import { inputClass } from "../lib/styles";
import type { AiSource, Fix, FixFile, FixResponse, Issue } from "../lib/types";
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
};

/**
 * The AI fix agent (Phase 12c): "Fix the error" prepares a fix and shows it
 * here (plan, diff, new test, who is affected, safety checks). Nothing is
 * written to GitHub: applying the fix is a separate step.
 */
export function FixPanel({ projectId, issue, now }: Props) {
  const base = `/api/dashboard/projects/${projectId}/issues/${issue._id}/fix`;
  const { data, error: loadError, reload } = useApi<FixResponse>(base);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [hintOpen, setHintOpen] = useState(false);
  const [hint, setHint] = useState("");

  const fix = data?.fix ?? null;
  const preparing = fix?.status === "preparing";

  // While the worker prepares the fix, check every 3 s
  useEffect(() => {
    if (!preparing) return;
    const timer = setInterval(reload, 3000);
    return () => clearInterval(timer);
  }, [preparing, reload]);

  async function send(path: string, body?: unknown) {
    setError(null);
    setBusy(true);
    try {
      await api(path, { method: "POST", body });
      setHintOpen(false);
      setHint("");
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

  if (!data) {
    return (
      <Card title="AI fix agent">
        {loadError ? <ErrorBox error={loadError} /> : <Loading />}
      </Card>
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
  const open = fix?.status === "preparing" || fix?.status === "ready";

  const actions = preparing ? (
    <Button onClick={() => void cancel()} disabled={busy}>
      Cancel
    </Button>
  ) : (
    !open &&
    !blocked && (
      <Button variant="primary" onClick={() => void start()} disabled={busy}>
        {fix?.status === "failed" ? "Try again" : "Fix the error"}
      </Button>
    )
  );

  return (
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
            <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
              <Button variant="primary" disabled title="Applying the fix (branch, commit, tests, pull request) is the next step: not built yet">
                Apply fix
              </Button>
              <Button onClick={() => setHintOpen((v) => !v)} disabled={busy}>
                Try another way
              </Button>
              <Button variant="ghost" onClick={() => void cancel()} disabled={busy}>
                Dismiss
              </Button>
              <span className="text-xs text-slate-500">Apply is not available yet: this preview changes nothing.</span>
            </div>
          </>
        )}

        {(hintOpen || fix?.status === "failed") && !preparing && !blocked && (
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
        <Badge className="bg-amber-50 text-amber-800 ring-amber-200">Preview: nothing written to GitHub yet</Badge>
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
