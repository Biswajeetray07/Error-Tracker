import { useEffect, useState } from "react";
import { Link } from "react-router";
import { api, toApiError, type ApiError } from "../lib/api";
import { dateTime, plural, timeAgo } from "../lib/format";
import type { AiAnalysis, AiSource, Issue } from "../lib/types";
import { Badge, Button, Card, ErrorBox } from "./ui";

const KIND_STYLE: Record<AiSource["kind"], string> = {
  frame: "bg-violet-50 text-violet-800 ring-violet-200 hover:bg-violet-100",
  log: "bg-sky-50 text-sky-800 ring-sky-200 hover:bg-sky-100",
  issue: "bg-emerald-50 text-emerald-800 ring-emerald-200 hover:bg-emerald-100",
};
const KIND_NAME: Record<AiSource["kind"], string> = { frame: "Stack frame", log: "Log line", issue: "Similar past issue" };

const CONFIDENCE_STYLE = {
  high: "bg-emerald-50 text-emerald-700 ring-emerald-200",
  medium: "bg-amber-50 text-amber-700 ring-amber-200",
  low: "bg-slate-100 text-slate-600 ring-slate-200",
} as const;

interface Props {
  projectId: string;
  issue: Issue;
  aiConfig: { summaries: boolean; embeddings: boolean };
  now: number;
  /** Re-load the issue (after "Regenerate", and every few seconds while the AI works) */
  onReload: () => void;
}

/**
 * AI root-cause analysis (Phase 11): likely cause, evidence and fix, each
 * statement citing the stack frames [F#], log lines [L#] and similar past
 * issues [I#] it is based on. Click a citation to see that source.
 */
export function AiPanel({ projectId, issue, aiConfig, now, onReload }: Props) {
  const ai = issue.ai;
  const pending = ai?.status === "pending";
  const [picked, setPicked] = useState<string | null>(null);
  const [requesting, setRequesting] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);

  // While the worker analyses the issue, check every 4 s for the result
  useEffect(() => {
    if (!pending) return;
    const timer = setInterval(onReload, 4000);
    return () => clearInterval(timer);
  }, [pending, onReload]);

  async function regenerate() {
    setError(null);
    setRequesting(true);
    try {
      await api(`/api/dashboard/projects/${projectId}/issues/${issue._id}/ai`, { method: "POST" });
      setPicked(null);
      onReload();
    } catch (err) {
      setError(toApiError(err));
    } finally {
      setRequesting(false);
    }
  }

  const hasAnswer = !!ai?.cause;
  const button = aiConfig.summaries && (
    <Button onClick={() => void regenerate()} disabled={requesting || pending}>
      {pending ? "Analysing…" : hasAnswer ? "Regenerate" : ai?.status === "failed" ? "Try again" : "Analyse"}
    </Button>
  );

  return (
    <Card title="AI root-cause analysis" actions={button}>
      <div className="space-y-3 text-sm">
        <ErrorBox error={error} />

        {!aiConfig.summaries && (!ai || ai.status === "off") && (
          <p className="text-slate-500">
            AI is off. Set <code className="font-mono text-xs">LLM_API_KEY</code> and <code className="font-mono text-xs">LLM_MODEL</code> (and{" "}
            <code className="font-mono text-xs">VOYAGE_API_KEY</code> for similar issues) in <code className="font-mono text-xs">backend/.env</code>, then restart the
            API and worker.
          </p>
        )}
        {aiConfig.summaries && !ai && <p className="text-slate-500">No analysis yet (this issue is older than the AI feature). Click Analyse.</p>}
        {aiConfig.summaries && ai?.status === "off" && <p className="text-slate-500">AI was off when this issue appeared. Click Analyse.</p>}

        {pending && (
          <p className="flex items-center gap-2 text-slate-600">
            <span className="h-4 w-4 animate-spin rounded-full border-2 border-slate-300 border-t-indigo-600" />
            Reading the stack trace, logs and similar past issues… (usually under a minute)
            {hasAnswer && <span className="text-slate-400">The previous answer is shown below until then.</span>}
          </p>
        )}

        {ai?.status === "failed" && (
          <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-red-800">
            <p className="font-medium">The analysis failed{ai.requestedAt && <> ({timeAgo(ai.requestedAt, now)})</>}</p>
            {ai.error && <p className="mt-0.5 wrap-break-word font-mono text-xs">{ai.error}</p>}
          </div>
        )}

        {ai && hasAnswer && <Answer ai={ai} projectId={projectId} now={now} picked={picked} onPick={(id) => setPicked(id === picked ? null : id)} />}
      </div>
    </Card>
  );
}

function Answer({
  ai,
  projectId,
  now,
  picked,
  onPick,
}: {
  ai: AiAnalysis;
  projectId: string;
  now: number;
  picked: string | null;
  onPick: (id: string) => void;
}) {
  const sources = new Map((ai.sources ?? []).map((s) => [s.id, s]));
  const pickedSource = picked ? sources.get(picked) : undefined;
  // `ids`: the sources the model listed for this statement. Some models put the
  // IDs only in that list, not in the sentence: show those as chips at the end.
  const cite = (text: string, ids: string[] = []) => {
    const inText = new Set([...text.matchAll(/\[([A-Z]\d+)\]/g)].map((m) => m[1]));
    const extra = ids.filter((id) => !inText.has(id) && sources.has(id));
    return (
      <>
        <Cited text={text} sources={sources} picked={picked} onPick={onPick} />
        {extra.map((id) => (
          <Chip key={id} id={id} source={sources.get(id)!} picked={picked === id} onPick={onPick} />
        ))}
      </>
    );
  };

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        {ai.confidence && <Badge className={CONFIDENCE_STYLE[ai.confidence]}>{ai.confidence} confidence</Badge>}
        {ai.inputs && (
          <span className="text-xs text-slate-500">
            from {plural(ai.inputs.frames ?? 0, "stack frame")}, {plural(ai.inputs.logs ?? 0, "log line")}, {plural(ai.inputs.issues ?? 0, "similar issue")}
          </span>
        )}
      </div>

      <section>
        <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Likely cause</h3>
        <p className="mt-1 leading-relaxed text-slate-800">{cite(ai.cause ?? "")}</p>
      </section>

      {ai.evidence && ai.evidence.length > 0 && (
        <section>
          <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Evidence</h3>
          <ul className="mt-1 list-disc space-y-1 pl-5 leading-relaxed text-slate-800">
            {ai.evidence.map((e, i) => (
              <li key={i}>{cite(e.text, e.sources)}</li>
            ))}
          </ul>
        </section>
      )}

      {ai.fix && (
        <section>
          <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Suggested fix</h3>
          <p className="mt-1 whitespace-pre-wrap leading-relaxed text-slate-800">{cite(ai.fix, ai.fixSources)}</p>
        </section>
      )}

      {pickedSource && <SourceView source={pickedSource} projectId={projectId} />}

      {ai.similar && ai.similar.length > 0 && (
        <section>
          <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Similar issues (vector search)</h3>
          <ul className="mt-1 space-y-1">
            {ai.similar.map((s) => (
              <li key={s.issueId} className="flex items-baseline justify-between gap-3 text-xs">
                <Link to={`/projects/${projectId}/issues/${s.issueId}`} className="min-w-0 truncate text-indigo-700 hover:underline">
                  {s.title}
                </Link>
                <span className="shrink-0 text-slate-500">
                  {s.status} · {s.score.toFixed(2)}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <p className="border-t border-slate-100 pt-2 text-xs text-slate-400">
        {ai.model && <>{ai.model} · </>}
        {ai.generatedAt && <span title={dateTime(ai.generatedAt)}>{timeAgo(ai.generatedAt, now)}</span>}
        {(ai.droppedCitations?.length ?? 0) > 0 && <> · removed {ai.droppedCitations!.length} made-up citation(s): {ai.droppedCitations!.join(", ")}</>}
        {(ai.droppedClaims ?? 0) > 0 && <> · removed {ai.droppedClaims} statement(s) with no valid source</>}
        <> · AI can be wrong: check the cited sources.</>
      </p>
    </>
  );
}

/** Text with [F1] / [L2] / [I1] turned into clickable chips */
function Cited({
  text,
  sources,
  picked,
  onPick,
}: {
  text: string;
  sources: Map<string, AiSource>;
  picked: string | null;
  onPick: (id: string) => void;
}) {
  return (
    <>
      {text.split(/(\[[A-Z]\d+\])/g).map((part, i) => {
        const id = /^\[([A-Z]\d+)\]$/.exec(part)?.[1];
        const source = id ? sources.get(id) : undefined;
        if (!id || !source) return <span key={i}>{part}</span>;
        return <Chip key={i} id={id} source={source} picked={picked === id} onPick={onPick} />;
      })}
    </>
  );
}

/** One clickable citation, e.g. [F1]; colour = kind of source */
function Chip({ id, source, picked, onPick }: { id: string; source: AiSource; picked: boolean; onPick: (id: string) => void }) {
  return (
    <button
      type="button"
      title={`${KIND_NAME[source.kind]}: ${source.label ?? id}`}
      onClick={() => onPick(id)}
      className={`mx-0.5 rounded px-1 py-px align-baseline font-mono text-[11px] font-semibold ring-1 ring-inset ${KIND_STYLE[source.kind]} ${picked ? "ring-2" : ""}`}
    >
      {id}
    </button>
  );
}

function SourceView({ source, projectId }: { source: AiSource; projectId: string }) {
  return (
    <div className="rounded-md border border-slate-200 bg-slate-50 p-3">
      <p className="mb-1.5 flex flex-wrap items-center gap-2 text-xs">
        <Badge className={KIND_STYLE[source.kind]}>{source.id}</Badge>
        <span className="font-medium text-slate-700">{KIND_NAME[source.kind]}</span>
        <span className="font-mono text-slate-500">{source.label}</span>
        {source.kind === "issue" && source.ref && (
          <Link to={`/projects/${projectId}/issues/${source.ref}`} className="text-indigo-700 hover:underline">
            open issue →
          </Link>
        )}
      </p>
      <pre className="overflow-x-auto whitespace-pre-wrap font-mono text-xs leading-relaxed text-slate-800">{source.text}</pre>
    </div>
  );
}
