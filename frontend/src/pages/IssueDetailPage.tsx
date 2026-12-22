import { Activity, Clock, Globe, History, Server, Tag } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { AiPanel } from "../components/AiPanel";
import { Breadcrumbs } from "../components/Breadcrumbs";
import { EventsChart } from "../components/EventsChart";
import { FixPanel } from "../components/FixPanel";
import { RequestLogs } from "../components/RequestLogs";
import { ResolveDialog } from "../components/ResolveDialog";
import { StackTrace } from "../components/StackTrace";
import {
  Badge,
  Button,
  Card,
  DetailList,
  EmptyState,
  ErrorBox,
  Loading,
  Notice,
  PageHeader,
  Pagination,
  StatStrip,
  StatusBadge,
  TabBar,
} from "../components/ui";
import { api, toApiError, type ApiError } from "../lib/api";
import { dateTime, plural, serviceColor, timeAgo } from "../lib/format";
import { useProject } from "../lib/project-outlet";
import type { EventContext, EventListItem, IssueDetailResponse, TrackedEvent } from "../lib/types";
import { useLiveUpdates, type LiveConnection } from "../lib/live";
import { useEventsPerDay } from "../lib/stats";
import { useApi, useNow } from "../lib/useApi";
import { cn } from "../lib/utils";

// One column: header, summary strip, then tabs. The tab lives in the URL (?tab=), so a
// refresh or a shared link opens the same tab. Logs and the events list load only when
// their tab is open.

const TABS = ["ai", "trace", "logs", "breadcrumbs", "events", "alerts"] as const;
type Tab = (typeof TABS)[number];
const isTab = (v: string | null): v is Tab => !!v && (TABS as readonly string[]).includes(v);

export function IssueDetailPage() {
  const { project, live } = useProject();
  const { issueId = "" } = useParams();
  const [params, setParams] = useSearchParams();
  const now = useNow();
  const base = `/api/dashboard/projects/${project.id}`;

  const tabParam = params.get("tab");
  const tab: Tab = isTab(tabParam) ? tabParam : "ai";

  const detail = useApi<IssueDetailResponse>(`${base}/issues/${issueId}`);
  const current = detail.data?.issue._id === issueId ? detail.data : undefined;

  // Which occurrence to show: ?event=<id>, else the latest one
  const selectedId = params.get("event") ?? current?.latestEvent?._id ?? null;
  const usingLatest = !!current?.latestEvent && selectedId === current.latestEvent._id;
  const fetched = useApi<{ event: TrackedEvent }>(selectedId && current && !usingLatest ? `${base}/events/${selectedId}` : null);
  const event = usingLatest ? current?.latestEvent ?? undefined : fetched.data?.event._id === selectedId ? fetched.data.event : undefined;

  const context = useApi<EventContext>(event && tab === "logs" ? `${base}/events/${event._id}/context` : null);
  const eventContext = context.data?.event.id === event?._id ? context.data : undefined;

  const eventsPage = Number(params.get("eventsPage") ?? 1);
  const events = useApi<{ events: EventListItem[]; page: number; limit: number; total: number }>(
    tab === "events" ? `${base}/issues/${issueId}/events?page=${eventsPage}&limit=20` : null,
  );

  const [resolving, setResolving] = useState(false);
  const [actionError, setActionError] = useState<ApiError | null>(null);

  // Live: this issue got a new event or its AI analysis finished -> load it again
  // (the events list too, when open). The fix card listens for its own steps.
  const reloadDetail = detail.reload;
  const reloadEvents = events.reload;
  useLiveUpdates(live, (issues) => {
    const mine = issues.find((i) => i.id === issueId);
    if (!mine || (mine.kinds.length === 1 && mine.kinds[0] === "fix")) return;
    reloadDetail();
    if (tab === "events" && mine.kinds.includes("event")) reloadEvents();
  });

  if (detail.error?.status === 404) {
    return (
      <EmptyState title="Issue not found">
        <Link className="font-medium text-brand hover:underline" to={`/projects/${project.id}`}>
          Back to issues
        </Link>
      </EmptyState>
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

  function update(changes: Record<string, string | null>) {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(changes)) {
      if (v === null) next.delete(k);
      else next.set(k, v);
    }
    setParams(next, { replace: true });
  }

  const showTab = (t: Tab) => update({ tab: t === "ai" ? null : t });
  const selectEvent = (id: string | null) => update({ event: id, tab: "trace" });

  const latest = current.latestEvent;

  /** On the trace / logs / breadcrumbs tabs: which occurrence you're looking at */
  const eventBar = latest && event && (
    <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
      <span>
        Showing {usingLatest ? "the latest event" : "an older event"} ·{" "}
        <span className="text-foreground">{dateTime(event.timestamp)}</span>
      </span>
      {usingLatest ? (
        <Button variant="ghost" onClick={() => showTab("events")}>
          Pick another event
        </Button>
      ) : (
        <Button onClick={() => selectEvent(null)}>Back to latest</Button>
      )}
    </div>
  );

  /** The selected event, or why it isn't there */
  function withEvent(render: (e: TrackedEvent) => ReactNode) {
    if (!latest) {
      return (
        <Card>
          <p className="text-sm text-muted-foreground">No stored events (events are kept for 90 days).</p>
        </Card>
      );
    }
    if (!event) return fetched.error ? <ErrorBox error={fetched.error} /> : <Loading label="Loading event…" />;
    return (
      <div className="space-y-4">
        {eventBar}
        {render(event)}
      </div>
    );
  }

  return (
    <div>
      <PageHeader
        back={{ to: `/projects/${project.id}`, label: "Issues" }}
        eyebrow={project.name}
        title={<IssueTitle title={issue.title} status={issue.status} />}
        description={
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <StatusBadge status={issue.status} />
            {issue.culprit && <span className="font-mono text-[13px] break-all">{issue.culprit}</span>}
          </div>
        }
        actions={
          <>
            {issue.status === "unresolved" && <Button onClick={() => void setStatus("ignore")}>Ignore</Button>}
            {issue.status !== "unresolved" && <Button onClick={() => void setStatus("reopen")}>Reopen</Button>}
            {issue.status !== "resolved" && (
              <Button variant="primary" onClick={() => setResolving(true)}>
                Resolve…
              </Button>
            )}
          </>
        }
      />

      <div className="space-y-6">
        <ErrorBox error={actionError} />

        {issue.resolution && (
          <Notice
            tone={issue.status === "resolved" ? "success" : "warning"}
            title={
              <>
                {issue.status === "resolved" ? "Resolved" : "Previously resolved"} {timeAgo(issue.resolution.resolvedAt, now)}
                {issue.resolution.fixedInRelease && <> · fix in {issue.resolution.fixedInRelease}</>}
                {issue.status !== "resolved" &&
                  // A new event after the fix means the error really came back; otherwise someone clicked Reopen
                  (new Date(issue.lastSeen) > new Date(issue.resolution.resolvedAt)
                    ? ` · it came back ${timeAgo(issue.lastSeen, now)}`
                    : " · reopened by hand")}
              </>
            }
          >
            <p className="whitespace-pre-wrap">{issue.resolution.note}</p>
            {issue.resolution.link && (
              <a href={issue.resolution.link} target="_blank" rel="noreferrer noopener" className="mt-1 inline-block font-medium break-all text-brand hover:underline">
                {issue.resolution.link}
              </a>
            )}
          </Notice>
        )}

        <div className="space-y-4">
          <StatStrip
            items={[
              { label: "Events", icon: Activity, tone: "danger", value: <span className="tabular-nums">{issue.eventCount.toLocaleString()}</span> },
              { label: "First seen", icon: History, value: <span title={dateTime(issue.firstSeen)}>{timeAgo(issue.firstSeen, now)}</span> },
              { label: "Last seen", icon: Clock, value: <span title={dateTime(issue.lastSeen)}>{timeAgo(issue.lastSeen, now)}</span> },
              { label: "Services", icon: Server, value: badges(issue.services, (s) => serviceColor(s)) },
              { label: "Releases", icon: Tag, value: badges(issue.releases) },
              { label: "Environments", icon: Globe, value: badges(issue.environments) },
            ]}
          />
          <IssueChart projectId={project.id} issueId={issue._id} live={live} />
        </div>

        <TabBar
          label="Issue sections"
          value={tab}
          onChange={showTab}
          tabs={[
            { value: "ai", label: "AI analysis & fix" },
            { value: "trace", label: "Stack trace" },
            { value: "logs", label: "Logs" },
            { value: "breadcrumbs", label: "Breadcrumbs" },
            { value: "events", label: "Events", count: issue.eventCount },
            { value: "alerts", label: "Alerts", count: alerts.length },
          ]}
        />

        <div key={tab} className="animate-fade-in space-y-6" role="tabpanel">
          {tab === "ai" && (
            <>
              <AiPanel key={issue._id} projectId={project.id} issue={issue} aiConfig={current.aiConfig} now={now} onReload={detail.reload} />
              <FixPanel key={`fix-${issue._id}`} projectId={project.id} issue={issue} now={now} />
            </>
          )}

          {tab === "trace" &&
            withEvent((e) => (
              <>
                <Card title="Event">
                  <p className="mb-4 rounded-lg border border-border bg-muted/40 px-3.5 py-3 font-mono text-[13px] break-words">
                    <span className="font-semibold text-danger">{e.exceptionType}</span>
                    <span className="text-foreground/80">: {e.message}</span>
                  </p>
                  <EventFacts event={e} />
                </Card>
                <Card title="Stack trace" description="Your code first; library frames are folded.">
                  <StackTrace frames={e.stacktrace} />
                </Card>
              </>
            ))}

          {tab === "logs" &&
            withEvent((e) => (
              <Card title="Logs" description="Every service's log lines for this request, around the crash.">
                {context.error ? (
                  <ErrorBox error={context.error} />
                ) : !eventContext ? (
                  <Loading label="Loading logs…" />
                ) : (
                  <RequestLogs key={e._id} context={eventContext} crashedAt={e.timestamp} crashService={e.service} />
                )}
              </Card>
            ))}

          {tab === "breadcrumbs" &&
            withEvent((e) => (
              <Card title="Breadcrumbs" description="What happened before the error.">
                <Breadcrumbs crumbs={e.breadcrumbs ?? []} errorAt={e.timestamp} errorText={`${e.exceptionType}: ${e.message}`} />
              </Card>
            ))}

          {tab === "events" && (
            <Card title="Events" description="Every stored occurrence, newest first. Pick one to see its stack trace, logs and breadcrumbs." flush>
              {events.error ? (
                <div className="p-5">
                  <ErrorBox error={events.error} />
                </div>
              ) : !events.data ? (
                <div className="px-5">
                  <Loading />
                </div>
              ) : events.data.events.length === 0 ? (
                <p className="p-5 text-sm text-muted-foreground">No stored events (events are kept for 90 days).</p>
              ) : (
                <>
                  <ul className="divide-y divide-border/60">
                    {events.data.events.map((e) => {
                      const selected = e._id === event?._id;
                      return (
                        <li key={e._id}>
                          <button
                            type="button"
                            onClick={() => selectEvent(e._id === latest?._id ? null : e._id)}
                            className={cn(
                              "flex w-full flex-col gap-0.5 border-l-2 px-5 py-3 text-left text-sm transition-colors sm:flex-row sm:items-center sm:gap-4",
                              selected ? "border-brand bg-brand/5" : "border-transparent hover:bg-muted/50",
                            )}
                          >
                            <span className={cn("shrink-0 font-medium sm:w-48", selected ? "text-brand" : "text-foreground")}>{dateTime(e.timestamp)}</span>
                            <span className="min-w-0 truncate text-muted-foreground">
                              {[e.service, e.release, e.environment, userId(e.user)].filter(Boolean).join(" · ") || "—"}
                            </span>
                            {e._id === latest?._id && <span className="text-xs text-muted-foreground sm:ml-auto">latest</span>}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                  {events.data.total > events.data.limit && (
                    <div className="border-t border-border/60 px-5 pb-3">
                      <Pagination
                        page={events.data.page}
                        limit={events.data.limit}
                        total={events.data.total}
                        onPage={(p) => update({ eventsPage: String(p) })}
                      />
                    </div>
                  )}
                </>
              )}
            </Card>
          )}

          {tab === "alerts" && (
            <Card title="Alerts" description="Webhook alerts sent for this issue." flush>
              {alerts.length === 0 ? (
                <p className="p-5 text-sm text-muted-foreground">None sent for this issue.</p>
              ) : (
                <ul className="divide-y divide-border/60">
                  {alerts.map((a) => (
                    <li key={a._id} className="flex items-center justify-between gap-3 px-5 py-3 text-sm">
                      <span className="min-w-0">
                        <span className="font-medium text-foreground">{a.reason === "regression" ? "Regression" : "New issue"}</span>
                        {a.release && <span className="ml-2 text-muted-foreground">{a.release}</span>}
                      </span>
                      <span
                        className={cn("shrink-0 text-xs", a.status === "sent" ? "text-success" : a.status === "failed" ? "text-danger" : "text-muted-foreground")}
                        title={dateTime(a.createdAt)}
                      >
                        {a.status} {timeAgo(a.createdAt, now)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          )}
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

/** "TypeError: x is undefined": the type in red (while unresolved), the message after it */
function IssueTitle({ title, status }: { title: string; status: string }) {
  const at = title.indexOf(": ");
  const typed = at > 0 && at < 60 && /^[A-Za-z_$][\w$.]*$/.test(title.slice(0, at));
  return (
    <span className="block text-2xl leading-snug sm:text-[28px]">
      {typed ? (
        <>
          <span className={status === "unresolved" ? "text-danger" : undefined}>{title.slice(0, at)}</span>
          <span className="text-faint">: </span>
          <span>{title.slice(at + 2)}</span>
        </>
      ) : (
        title
      )}
    </span>
  );
}

/** This issue's errors per day (14 days), small */
function IssueChart({ projectId, issueId, live }: { projectId: string; issueId: string; live: LiveConnection }) {
  const stats = useEventsPerDay(projectId, issueId);
  useLiveUpdates(live, (issues) => {
    if (issues.some((i) => i.id === issueId && i.kinds.includes("event"))) stats.reload();
  });
  return (
    <div className="rounded-2xl border border-border bg-card px-5 py-4">
      <div className="flex items-baseline justify-between">
        <p className="text-xs text-muted-foreground">Last 14 days</p>
        <p className="text-sm font-semibold text-foreground tabular-nums">{stats.data ? plural(stats.data.total, "event") : "–"}</p>
      </div>
      <div className="mt-3">
        <EventsChart days={stats.data?.days} height="h-12" />
      </div>
    </div>
  );
}

/** Up to 2 badges, then "+N" (the full list is in the tooltip) */
/** A git commit SHA is shown short, like GitHub does (the full value is in the tooltip) */
const shortValue = (v: string) => (/^[0-9a-f]{40}$/i.test(v) ? v.slice(0, 7) : v);

function badges(values: string[], color?: (v: string) => string) {
  if (values.length === 0) return <span className="text-muted-foreground">—</span>;
  const shown = values.slice(0, 2);
  return (
    <span className="flex w-full min-w-0 flex-wrap items-center gap-1" title={values.join(", ")}>
      {shown.map((v) => (
        // max-w-full + truncate: a long name ends in "…" inside its cell instead of spilling out
        <Badge key={v} className={cn("max-w-full", color?.(v) ?? "bg-muted text-foreground/80 ring-border")}>
          <span className="min-w-0 truncate">{shortValue(v)}</span>
        </Badge>
      ))}
      {values.length > 2 && <span className="text-xs text-muted-foreground">+{values.length - 2}</span>}
    </span>
  );
}

function userId(user: Record<string, unknown> | undefined): string | null {
  const id = user?.["id"];
  return typeof id === "string" ? id : null;
}

/** Release, environment, user, request ID, tags of one occurrence */
function EventFacts({ event }: { event: TrackedEvent }) {
  const user = event.user ?? {};
  const userText = Object.entries(user)
    .map(([k, v]) => `${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`)
    .join(", ");
  const tags = Object.entries(event.tags ?? {});
  return (
    <DetailList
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
