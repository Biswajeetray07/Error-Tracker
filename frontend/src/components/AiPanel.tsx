import { ArrowUpRight, Sparkles } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { api, toApiError, type ApiError } from "../lib/api";
import { dateTime, plural, timeAgo } from "../lib/format";
import type { AiAnalysis, AiSource, Issue } from "../lib/types";
import { Badge, Button, Card, ErrorBox, Notice, Subsection, Working } from "./ui";

const KIND_STYLE: Record<AiSource["kind"], string> = {
  frame: "bg-brand/10 text-brand ring-brand/30 hover:bg-brand/15",
  log: "bg-info/10 text-info ring-info/30 hover:bg-info/15",
  issue: "bg-success/10 text-success ring-success/30 hover:bg-success/15",
};
const KIND_NAME: Record<AiSource["kind"], string> = { frame: "Stack frame", log: "Log line", issue: "Similar past issue" };

const CONFIDENCE_STYLE = {
  high: "bg-success/10 text-success ring-success/30",
  medium: "bg-warning/10 text-warning ring-warning/30",
  low: "bg-muted text-muted-foreground ring-border",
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

  const meta = ai && hasAnswer ? <AnswerMeta ai={ai} now={now} /> : undefined;

  return (
    <Card
      title={
        <span className="flex items-center gap-2">
          <Sparkles className="h-4 w-4 text-brand" aria-hidden />
          AI root-cause analysis
        </span>
      }
      description="From the stack trace, the logs and similar issues. Every claim cites its source."
      actions={button}
      footer={meta && { hint: meta }}
    >
      <div className="space-y-5 text-sm">
        <ErrorBox error={error} />

        {!aiConfig.summaries && (!ai || ai.status === "off") && (
          <Notice title="AI is off">
            Set <code className="font-mono text-xs">LLM_API_KEY</code> and <code className="font-mono text-xs">LLM_MODEL</code> (and{" "}
            <code className="font-mono text-xs">VOYAGE_API_KEY</code> for similar issues) in <code className="font-mono text-xs">backend/.env</code>, then restart the
            API and worker.
          </Notice>
        )}
        {aiConfig.summaries && !ai && <Hint>No analysis yet (this issue is older than the AI feature). Click Analyse.</Hint>}
        {aiConfig.summaries && ai?.status === "off" && <Hint>AI was off when this issue appeared. Click Analyse.</Hint>}

        {pending && (
          <Working title="Reading the stack trace, logs and similar past issues…">
            Usually under a minute.{hasAnswer && " The previous answer stays below until then."}
          </Working>
        )}

        {ai?.status === "failed" && (
          <Notice tone="danger" title={<>The analysis failed{ai.requestedAt && <> ({timeAgo(ai.requestedAt, now)})</>}</>}>
            {ai.error && <p className="font-mono text-xs wrap-break-word">{ai.error}</p>}
          </Notice>
        )}

        {ai && hasAnswer && <Answer ai={ai} projectId={projectId} picked={picked} onPick={(id) => setPicked(id === picked ? null : id)} />}
      </div>
    </Card>
  );
}

function Hint({ children }: { children: ReactNode }) {
  return <p className="text-muted-foreground">{children}</p>;
}

/** Model, age, what the checks removed: the card's footer */
function AnswerMeta({ ai, now }: { ai: AiAnalysis; now: number }) {
  return (
    <>
      {ai.model && <>{ai.model} · </>}
      {ai.generatedAt && <span title={dateTime(ai.generatedAt)}>{timeAgo(ai.generatedAt, now)}</span>}
      {(ai.droppedCitations?.length ?? 0) > 0 && <> · removed {ai.droppedCitations!.length} made-up citation(s): {ai.droppedCitations!.join(", ")}</>}
      {(ai.droppedClaims ?? 0) > 0 && <> · removed {ai.droppedClaims} statement(s) with no valid source</>}
      <> · AI can be wrong: check the cited sources.</>
    </>
  );
}

function Answer({
  ai,
  projectId,
  picked,
  onPick,
}: {
  ai: AiAnalysis;
  projectId: string;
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
          <span className="text-xs text-muted-foreground">
            from {plural(ai.inputs.frames ?? 0, "stack frame")}, {plural(ai.inputs.logs ?? 0, "log line")}, {plural(ai.inputs.issues ?? 0, "similar issue")}
          </span>
        )}
      </div>

      <Subsection title="Likely cause">
        <p className="rounded-lg border border-border bg-muted/40 px-4 py-3 text-[15px] leading-7 text-foreground">{cite(ai.cause ?? "")}</p>
      </Subsection>

      {ai.evidence && ai.evidence.length > 0 && (
        <Subsection title="Evidence">
          <ul className="list-disc space-y-1.5 pl-5 leading-relaxed text-foreground marker:text-faint">
            {ai.evidence.map((e, i) => (
              <li key={i}>{cite(e.text, e.sources)}</li>
            ))}
          </ul>
        </Subsection>
      )}

      {ai.fix && (
        <Subsection title="Suggested fix">
          <p className="leading-relaxed whitespace-pre-wrap text-foreground">{cite(ai.fix, ai.fixSources)}</p>
        </Subsection>
      )}

      {pickedSource && <SourceView source={pickedSource} projectId={projectId} />}

      {ai.similar && ai.similar.length > 0 && (
        <Subsection title="Similar issues">
          <ul className="divide-y divide-border/60 overflow-hidden rounded-lg border border-border">
            {ai.similar.map((s) => (
              <li key={s.issueId}>
                <Link
                  to={`/projects/${projectId}/issues/${s.issueId}`}
                  className="group flex items-center justify-between gap-3 px-3.5 py-2.5 transition-colors hover:bg-muted/40"
                >
                  <span className="min-w-0 truncate text-foreground group-hover:text-brand">{s.title}</span>
                  <span className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
                    {s.status}
                    <Badge title="Similarity (vector search)">{s.score.toFixed(2)}</Badge>
                    <ArrowUpRight className="h-3.5 w-3.5 text-faint group-hover:text-brand" aria-hidden />
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </Subsection>
      )}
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
    <div className="animate-fade-in rounded-lg border border-border bg-muted/40 p-4">
      <p className="mb-2 flex flex-wrap items-center gap-2 text-xs">
        <Badge className={KIND_STYLE[source.kind]}>{source.id}</Badge>
        <span className="font-medium text-foreground/80">{KIND_NAME[source.kind]}</span>
        <span className="font-mono text-muted-foreground">{source.label}</span>
        {source.kind === "issue" && source.ref && (
          <Link to={`/projects/${projectId}/issues/${source.ref}`} className="text-brand hover:underline">
            open issue →
          </Link>
        )}
      </p>
      <pre className="overflow-x-auto whitespace-pre-wrap font-mono text-xs leading-relaxed text-foreground">{source.text}</pre>
    </div>
  );
}
