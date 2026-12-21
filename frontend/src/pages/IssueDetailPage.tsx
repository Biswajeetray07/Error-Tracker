import { useState, type ReactNode } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { AiPanel } from "../components/AiPanel";
import { Breadcrumbs } from "../components/Breadcrumbs";
import { FixPanel } from "../components/FixPanel";
import { RequestLogs } from "../components/RequestLogs";
import { ResolveDialog } from "../components/ResolveDialog";
import { StackTrace } from "../components/StackTrace";
import { Badge, Button, Card, ErrorBox, Loading, Pagination, StatusBadge } from "../components/ui";
import { api, toApiError, type ApiError } from "../lib/api";
import { dateTime, plural, serviceColor, timeAgo } from "../lib/format";
import { useProject } from "../lib/project-outlet";
import type { EventContext, EventListItem, IssueDetailResponse, TrackedEvent } from "../lib/types";
import { useApi, useNow } from "../lib/useApi";

export function IssueDetailPage() {
  const { project } = useProject();
  const { issueId = "" } = useParams();
  const [params, setParams] = useSearchParams();
  const now = useNow();
  const base = `/api/dashboard/projects/${project.id}`;

  const detail = useApi<IssueDetailResponse>(`${base}/issues/${issueId}`);
  const current = detail.data?.issue._id === issueId ? detail.data : undefined;

  // Which occurrence to show: ?event=<id>, else the latest one
  const selectedId = params.get("event") ?? current?.latestEvent?._id ?? null;
  const usingLatest = !!current?.latestEvent && selectedId === current.latestEvent._id;
  const fetched = useApi<{ event: TrackedEvent }>(selectedId && current && !usingLatest ? `${base}/events/${selectedId}` : null);
  const event = usingLatest ? current?.latestEvent ?? undefined : fetched.data?.event._id === selectedId ? fetched.data.event : undefined;

  const context = useApi<EventContext>(event ? `${base}/events/${event._id}/context` : null);
  const eventContext = context.data?.event.id === event?._id ? context.data : undefined;

  const eventsPage = Number(params.get("eventsPage") ?? 1);
  const events = useApi<{ events: EventListItem[]; page: number; limit: number; total: number }>(
    `${base}/issues/${issueId}/events?page=${eventsPage}&limit=10`,
  );

  const [resolving, setResolving] = useState(false);
  const [actionError, setActionError] = useState<ApiError | null>(null);

  if (detail.error?.status === 404) {
    return (
      <Card>
        <p className="text-sm">
          Issue not found. <Link className="text-indigo-600 hover:underline" to={`/projects/${project.id}`}>Back to issues</Link>
        </p>
      </Card>
    );
  }
  if (detail.error) return <ErrorBox error={detail.error} />;
  if (!current) return <Loading />;
  const { issue, alerts } = current;

  async function setStatus(action: "ignore" | "reopen") {
    setActionError(null);
    try {
      await api(`${base}/issues/${issueId}/${action}`, { method: "POST" });
      detail.reload();
    } catch (err) {
      setActionError(toApiError(err));
    }
  }

  function selectEvent(id: string) {
    const next = new URLSearchParams(params);
    next.set("event", id);
    setParams(next);
  }

  return (
    <div className="space-y-5">
      {/* --- Header ---------------------------------------------------------- */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <p className="text-sm">
            <Link to={`/projects/${project.id}`} className="text-slate-500 hover:underline">
              ← Issues
            </Link>
          </p>
          <h2 className="mt-1 wrap-break-word text-lg font-semibold text-slate-900">{issue.title}</h2>
          {issue.culprit && <p className="mt-0.5 font-mono text-sm text-slate-500">{issue.culprit}</p>}
          <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-slate-600">
            <StatusBadge status={issue.status} />
            <span>{plural(issue.eventCount, "event")}</span>
            <span>·</span>
            <span title={dateTime(issue.firstSeen)}>first seen {timeAgo(issue.firstSeen, now)}</span>
            <span>·</span>
            <span title={dateTime(issue.lastSeen)}>last seen {timeAgo(issue.lastSeen, now)}</span>
          </div>
        </div>
        <div className="flex gap-2">
          {issue.status !== "resolved" && (
            <Button variant="primary" onClick={() => setResolving(true)}>
              Resolve…
            </Button>
          )}
          {issue.status === "unresolved" && <Button onClick={() => void setStatus("ignore")}>Ignore</Button>}
          {issue.status !== "unresolved" && <Button onClick={() => void setStatus("reopen")}>Reopen</Button>}
        </div>
      </div>
      <ErrorBox error={actionError} />

      {issue.resolution && (
        <div className={`rounded-lg border px-4 py-3 text-sm ${issue.status === "resolved" ? "border-emerald-200 bg-emerald-50" : "border-amber-200 bg-amber-50"}`}>
          <p className="font-medium text-slate-900">
            {issue.status === "resolved" ? "Resolved" : "Previously resolved"} {timeAgo(issue.resolution.resolvedAt, now)}
            {issue.resolution.fixedInRelease && <> · fix in {issue.resolution.fixedInRelease}</>}
          </p>
          {issue.status !== "resolved" && (
            <p className="text-xs text-amber-800">
              {/* A new event after the fix means the error really came back; otherwise someone clicked Reopen */}
              {new Date(issue.lastSeen) > new Date(issue.resolution.resolvedAt)
                ? `It came back: new event ${timeAgo(issue.lastSeen, now)}.`
                : "Reopened by hand (no new events since the fix)."}
            </p>
          )}
          <p className="mt-1 whitespace-pre-wrap text-slate-700">{issue.resolution.note}</p>
          {issue.resolution.link && (
            <a href={issue.resolution.link} target="_blank" rel="noreferrer noopener" className="mt-1 inline-block text-indigo-700 hover:underline">
              {issue.resolution.link}
            </a>
          )}
        </div>
      )}

      <AiPanel key={issue._id} projectId={project.id} issue={issue} aiConfig={current.aiConfig} now={now} onReload={detail.reload} />
      <FixPanel key={`fix-${issue._id}`} projectId={project.id} issue={issue} now={now} />

      <div className="grid gap-5 lg:grid-cols-[1fr_18rem]">
        {/* --- The selected occurrence ---------------------------------------- */}
        <div className="min-w-0 space-y-5">
          {!current.latestEvent ? (
            <Card>
              <p className="text-sm text-slate-500">No stored events (events are kept for 90 days).</p>
            </Card>
          ) : !event ? (
            fetched.error ? <ErrorBox error={fetched.error} /> : <Loading label="Loading event…" />
          ) : (
            <>
              <Card
                title={
                  <span className="flex items-center gap-2">
                    {usingLatest ? "Latest event" : "Event"} <span className="font-normal text-slate-500">{dateTime(event.timestamp)}</span>
                  </span>
                }
                actions={!usingLatest && <Button onClick={() => selectEvent(current.latestEvent!._id)}>Show latest</Button>}
              >
                <p className="mb-3 font-mono text-sm">
                  <span className="font-semibold text-red-700">{event.exceptionType}</span>: {event.message}
                </p>
                <EventFacts event={event} />
              </Card>

              <Card title="Stack trace">
                <StackTrace frames={event.stacktrace} />
              </Card>

              <Card title="Logs">
                {context.error ? (
                  <ErrorBox error={context.error} />
                ) : !eventContext ? (
                  <Loading label="Loading logs…" />
                ) : (
                  <RequestLogs key={event._id} context={eventContext} crashedAt={event.timestamp} crashService={event.service} />
                )}
              </Card>

              <Card title="Breadcrumbs (what happened before)">
                <Breadcrumbs crumbs={event.breadcrumbs ?? []} errorAt={event.timestamp} errorText={`${event.exceptionType}: ${event.message}`} />
              </Card>
            </>
          )}
        </div>

        {/* --- Side column ---------------------------------------------------- */}
        <div className="space-y-5">
          <Card title="Seen in">
            <Facts
              rows={[
                ["Services", issue.services.map((s) => <Badge key={s} className={serviceColor(s)}>{s}</Badge>)],
                ["Releases", issue.releases.map((r) => <Badge key={r}>{r}</Badge>)],
                ["Environments", issue.environments.map((e) => <Badge key={e}>{e}</Badge>)],
              ]}
            />
          </Card>

          <Card title={`Events (${events.data?.total ?? "…"})`}>
            {events.error ? (
              <ErrorBox error={events.error} />
            ) : !events.data ? (
              <Loading />
            ) : (
              <>
                <ul className="-mx-2 space-y-px">
                  {events.data.events.map((e) => (
                    <li key={e._id}>
                      <button
                        type="button"
                        onClick={() => selectEvent(e._id)}
                        className={`w-full rounded px-2 py-1.5 text-left text-xs ${e._id === event?._id ? "bg-indigo-50 text-indigo-800" : "hover:bg-slate-50"}`}
                      >
                        <span className="block font-medium">{dateTime(e.timestamp)}</span>
                        <span className="block truncate text-slate-500">
                          {[e.service, e.release, userId(e.user)].filter(Boolean).join(" · ")}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
                <Pagination
                  page={events.data.page}
                  limit={events.data.limit}
                  total={events.data.total}
                  onPage={(p) => {
                    const next = new URLSearchParams(params);
                    next.set("eventsPage", String(p));
                    setParams(next);
                  }}
                />
              </>
            )}
          </Card>

          <Card title="Alerts">
            {alerts.length === 0 ? (
              <p className="text-sm text-slate-500">None sent for this issue.</p>
            ) : (
              <ul className="space-y-1.5 text-xs">
                {alerts.map((a) => (
                  <li key={a._id} className="flex justify-between gap-2">
                    <span>
                      {a.reason === "regression" ? "Regression" : "New issue"}
                      {a.release && <span className="text-slate-500"> · {a.release}</span>}
                    </span>
                    <span className={a.status === "sent" ? "text-emerald-700" : a.status === "failed" ? "text-red-700" : "text-slate-500"}>
                      {a.status} {timeAgo(a.createdAt, now)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>

      {resolving && (
        <ResolveDialog
          projectId={project.id}
          issue={issue}
          onClose={() => setResolving(false)}
          onResolved={() => {
            setResolving(false);
            detail.reload();
          }}
        />
      )}
    </div>
  );
}

function userId(user: Record<string, unknown> | undefined): string | null {
  const id = user?.["id"];
  return typeof id === "string" ? id : null;
}

function Facts({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[7rem_1fr] gap-x-3 gap-y-2 text-sm">
      {rows.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-slate-500">{label}</dt>
          <dd className="flex min-w-0 flex-wrap gap-1 break-all text-slate-800">
            {value === undefined || value === null || value === "" || (Array.isArray(value) && value.length === 0) ? <span className="text-slate-400">-</span> : value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** Release, environment, user, request ID, tags of one occurrence */
function EventFacts({ event }: { event: TrackedEvent }) {
  const user = event.user ?? {};
  const userText = Object.entries(user)
    .map(([k, v]) => `${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`)
    .join(", ");
  const tags = Object.entries(event.tags ?? {});
  return (
    <Facts
      rows={[
        ["Release", event.release],
        ["Environment", event.environment],
        ["Service", event.service && <Badge className={serviceColor(event.service)}>{event.service}</Badge>],
        ["Platform", event.platform],
        ["User", userText],
        ["Request ID", event.requestId && <span className="font-mono text-xs">{event.requestId}</span>],
        [
          "Tags",
          tags.map(([k, v]) => (
            <Badge key={k}>
              {k}: {v}
            </Badge>
          )),
        ],
      ]}
    />
  );
}
