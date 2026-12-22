import { ChevronRight, PartyPopper, SearchX } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { EventsChart } from "../components/EventsChart";
import { Badge, EmptyState, ErrorBox, LiveBadge, PageHeader, Pagination, SearchBox, Segmented, Skeleton, StatusBadge } from "../components/ui";
import { useLiveUpdates, type LiveConnection } from "../lib/live";
import { plural, serviceColor, timeAgo } from "../lib/format";
import { useProject } from "../lib/project-outlet";
import { selectClass } from "../lib/styles";
import type { IssueListItem, IssueListResponse } from "../lib/types";
import { useEventsPerDay } from "../lib/stats";
import { useApi, useNow } from "../lib/useApi";
import { cn } from "../lib/utils";

const STATUS_TABS = [
  { value: "unresolved", label: "Unresolved" },
  { value: "resolved", label: "Resolved" },
  { value: "ignored", label: "Ignored" },
  { value: "all", label: "All" },
] as const;

const SORTS = [
  { value: "lastSeen", label: "Last seen" },
  { value: "firstSeen", label: "First seen" },
  { value: "eventCount", label: "Most events" },
] as const;

/** "TypeError: x is undefined" → ["TypeError", "x is undefined"]; other titles stay whole */
function splitTitle(title: string): [string | null, string] {
  const at = title.indexOf(": ");
  if (at > 0 && at < 60 && /^[A-Za-z_$][\w$.]*$/.test(title.slice(0, at))) return [title.slice(0, at), title.slice(at + 2)];
  return [null, title];
}

function IssueRow({ issue, projectId, now, fresh }: { issue: IssueListItem; projectId: string; now: number; fresh: boolean }) {
  const [type, message] = splitTitle(issue.title);
  const dot = issue.status === "unresolved" ? "bg-danger" : issue.status === "resolved" ? "bg-success" : "bg-faint";
  return (
    <li>
      <Link
        to={`/projects/${projectId}/issues/${issue._id}`}
        className={cn(
          "group grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-3 px-4 py-3.5 transition-[background-color,box-shadow] duration-700 hover:bg-muted/40 hover:shadow-[inset_2px_0_0_var(--brand)] sm:grid-cols-[auto_minmax(0,1fr)_5.5rem_7rem_auto]",
          // Just changed (live update): a short teal glow
          fresh && "bg-brand/5 shadow-[inset_2px_0_0_var(--brand)]",
        )}
      >
        <span className={cn("mt-1.5 h-2 w-2 rounded-full", dot)} aria-label={issue.status} />
        <div className="min-w-0">
          <p className="truncate text-sm">
            {type && <span className={cn("font-semibold", issue.status === "unresolved" ? "text-danger" : "text-foreground")}>{type}</span>}
            {type && <span className="text-faint">: </span>}
            <span className={type ? "text-foreground/80" : "font-medium text-foreground"}>{message}</span>
          </p>
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
            {issue.status !== "unresolved" && <StatusBadge status={issue.status} />}
            {issue.culprit && <span className="max-w-full truncate font-mono text-[11px]">{issue.culprit}</span>}
            {issue.services.map((s) => (
              <Badge key={s} className={serviceColor(s)}>
                {s}
              </Badge>
            ))}
            {/* On phones the numbers go here */}
            <span className="sm:hidden">
              · {plural(issue.eventCount, "event")} · {timeAgo(issue.lastSeen, now)}
            </span>
          </div>
        </div>
        <div className="hidden text-right sm:block">
          <p className="text-sm font-semibold tabular-nums text-foreground">{issue.eventCount.toLocaleString()}</p>
          <p className="text-[11px] text-faint">events</p>
        </div>
        <div className="hidden text-right sm:block">
          <p className="text-sm text-foreground/80">{timeAgo(issue.lastSeen, now)}</p>
          <p className="text-[11px] text-faint">first {timeAgo(issue.firstSeen, now)}</p>
        </div>
        <ChevronRight className="mt-1 h-4 w-4 text-faint transition-transform group-hover:translate-x-0.5" aria-hidden />
      </Link>
    </li>
  );
}

/** Errors over the last 14 days: totals on the left, bars on the right */
function Overview({ projectId, live }: { projectId: string; live: LiveConnection }) {
  const stats = useEventsPerDay(projectId);
  // A new error: the totals and today's bar change
  useLiveUpdates(live, (issues) => {
    if (issues.some((i) => i.kinds.includes("new") || i.kinds.includes("event"))) stats.reload();
  });
  const days = stats.data?.days;
  const today = days?.[days.length - 1]?.events ?? 0;
  const peak = days?.reduce((best, d) => (d.events > best.events ? d : best), days[0]!);
  return (
    <section className="grid gap-6 rounded-2xl border border-border bg-card p-6 shadow-[0_1px_2px_rgb(0_0_0/0.04)] lg:grid-cols-[13rem_minmax(0,1fr)] lg:gap-10">
      <div className="flex gap-8 lg:flex-col lg:gap-5">
        <div>
          <p className="text-xs text-muted-foreground">Errors · 14 days</p>
          <p className="mt-1 text-3xl font-semibold tracking-tight text-foreground tabular-nums">{stats.data ? stats.data.total.toLocaleString() : "–"}</p>
        </div>
        <div className="flex gap-8">
          <div>
            <p className="text-xs text-muted-foreground">Today</p>
            <p className={cn("mt-1 text-lg font-semibold tabular-nums", today > 0 ? "text-danger" : "text-foreground")}>{stats.data ? today.toLocaleString() : "–"}</p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">Peak day</p>
            <p className="mt-1 text-lg font-semibold text-foreground tabular-nums">{peak ? peak.events.toLocaleString() : "–"}</p>
          </div>
        </div>
      </div>
      <div className="min-w-0 self-end">
        {stats.error ? <p className="text-sm text-muted-foreground">Chart unavailable.</p> : <EventsChart days={days} height="h-28" />}
      </div>
    </section>
  );
}

export function IssuesPage() {
  const { project, live } = useProject();
  const now = useNow();
  // Filters live in the URL: a filtered view can be bookmarked or shared
  const [params, setParams] = useSearchParams();
  const status = params.get("status") ?? "unresolved";
  const sort = params.get("sort") ?? "lastSeen";
  const page = Number(params.get("page") ?? 1);

  const query = new URLSearchParams();
  if (status !== "all") query.set("status", status);
  let hasFilters = false;
  for (const key of ["service", "release", "environment", "q"] as const) {
    const value = params.get(key);
    if (value) {
      query.set(key, value);
      hasFilters = true;
    }
  }
  query.set("sort", sort);
  query.set("page", String(page));

  const { data, error, changing, reload } = useApi<IssueListResponse>(`/api/dashboard/projects/${project.id}/issues?${query}`);
  // Live: re-load the list when errors arrive; the issues that changed glow for a few seconds
  const [fresh, setFresh] = useState<ReadonlySet<string>>(new Set());
  useLiveUpdates(live, (issues) => {
    const changed = issues.filter((i) => i.kinds.includes("new") || i.kinds.includes("event")).map((i) => i.id);
    if (changed.length === 0) return;
    reload();
    setFresh(new Set(changed));
  });
  useEffect(() => {
    if (fresh.size === 0) return;
    const timer = setTimeout(() => setFresh(new Set()), 4000);
    return () => clearTimeout(timer);
  }, [fresh]);
  const [search, setSearch] = useState(params.get("q") ?? "");

  /** Change one filter; any filter change goes back to page 1 */
  function setParam(key: string, value: string | null) {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    if (key !== "page") next.delete("page");
    setParams(next);
  }

  const filterSelect = (key: "service" | "release" | "environment", label: string, values: string[] = []) => (
    <select
      className={cn(selectClass, "h-8 py-0 text-xs", params.get(key) && "border-ring/50 text-foreground")}
      value={params.get(key) ?? ""}
      onChange={(e) => setParam(key, e.target.value || null)}
      aria-label={label}
    >
      <option value="">All {label.toLowerCase()}s</option>
      {values.map((v) => (
        <option key={v} value={v}>
          {v}
        </option>
      ))}
    </select>
  );

  return (
    <div>
      <PageHeader eyebrow={project.name} title="Issues" actions={<LiveBadge state={live.state} />} />
      <div className="space-y-6">
      <Overview projectId={project.id} live={live} />
      <div className="space-y-3">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <Segmented
          label="Status"
          value={status}
          onChange={(v) => setParam("status", v === "unresolved" ? null : v)}
          options={STATUS_TABS.map((t) => ({ value: t.value as string, label: t.label }))}
        />
        <SearchBox
          className="lg:w-72"
          label="Search issue titles"
          placeholder="Search issues"
          value={search}
          onChange={setSearch}
          onSubmit={() => setParam("q", search.trim() || null)}
          onClear={
            params.get("q")
              ? () => {
                  setSearch("");
                  setParam("q", null);
                }
              : undefined
          }
        />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {filterSelect("service", "Service", data?.filters.services)}
        {filterSelect("release", "Release", data?.filters.releases)}
        {filterSelect("environment", "Environment", data?.filters.environments)}
        <select className={cn(selectClass, "h-8 py-0 text-xs")} value={sort} onChange={(e) => setParam("sort", e.target.value)} aria-label="Sort">
          {SORTS.map((s) => (
            <option key={s.value} value={s.value}>
              Sort: {s.label}
            </option>
          ))}
        </select>
        {data && <span className="ml-auto text-xs text-muted-foreground tabular-nums">{plural(data.total, "issue")}</span>}
      </div>
      </div>

      <ErrorBox error={error} />

      {!data ? (
        !error && (
          <div className="overflow-hidden rounded-2xl border border-border bg-card">
            {[0, 1, 2, 3, 4].map((i) => (
              <div key={i} className="flex items-center gap-3 border-b border-border/60 px-4 py-4 last:border-0">
                <Skeleton className="h-2 w-2 rounded-full" />
                <div className="flex-1 space-y-2">
                  <Skeleton className="h-3.5 w-2/3" />
                  <Skeleton className="h-3 w-1/3" />
                </div>
                <Skeleton className="h-6 w-12" />
              </div>
            ))}
          </div>
        )
      ) : data.issues.length === 0 ? (
        <EmptyState
          icon={status === "unresolved" && !hasFilters ? PartyPopper : SearchX}
          tone={status === "unresolved" && !hasFilters ? "success" : "neutral"}
          title={status === "unresolved" && !hasFilters ? "No unresolved issues" : "No issues match these filters"}
        >
          {status === "unresolved" && !hasFilters ? (
            <>
              New errors show up here within seconds.{" "}
              <Link className="font-medium text-brand hover:underline" to={`/projects/${project.id}/setup`}>
                Not connected yet?
              </Link>
            </>
          ) : (
            "Try another status or filter."
          )}
        </EmptyState>
      ) : (
        <div className={cn("overflow-hidden rounded-2xl border border-border bg-card shadow-[0_1px_2px_rgb(0_0_0/0.04)] transition-opacity", changing && "opacity-60")}>
          <div className="hidden grid-cols-[auto_minmax(0,1fr)_5.5rem_7rem_auto] gap-x-3 border-b border-border/60 bg-muted/40 px-4 py-2 text-[11px] font-medium tracking-wide text-faint uppercase sm:grid">
            <span className="w-2" />
            <span>Issue</span>
            <span className="text-right">Events</span>
            <span className="text-right">Last seen</span>
            <span className="w-4" />
          </div>
          <ul className="divide-y divide-border/60">
            {data.issues.map((issue) => (
              <IssueRow key={issue._id} issue={issue} projectId={project.id} now={now} fresh={fresh.has(issue._id)} />
            ))}
          </ul>
          {data.total > data.limit && (
            <div className="border-t border-border/60 px-4 pb-3">
              <Pagination page={data.page} limit={data.limit} total={data.total} onPage={(p) => setParam("page", String(p))} />
            </div>
          )}
        </div>
      )}
      </div>
    </div>
  );
}
