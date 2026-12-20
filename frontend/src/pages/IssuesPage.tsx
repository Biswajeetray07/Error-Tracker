import { useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router";
import { Badge, Button, EmptyState, ErrorBox, Loading, Pagination, StatusBadge } from "../components/ui";
import { plural, serviceColor, timeAgo } from "../lib/format";
import { useProject } from "../lib/project-outlet";
import { inputClass, selectClass } from "../lib/styles";
import type { IssueListResponse } from "../lib/types";
import { useApi, useNow } from "../lib/useApi";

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

export function IssuesPage() {
  const { project } = useProject();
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

  const { data, error, loading } = useApi<IssueListResponse>(`/api/dashboard/projects/${project.id}/issues?${query}`);
  const [search, setSearch] = useState(params.get("q") ?? "");

  /** Change one filter; any filter change goes back to page 1 */
  function setParam(key: string, value: string | null) {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    if (key !== "page") next.delete("page");
    setParams(next);
  }

  function submitSearch(e: FormEvent) {
    e.preventDefault();
    setParam("q", search.trim() || null);
  }

  const filterSelect = (key: "service" | "release" | "environment", label: string, values: string[] = []) => (
    <select
      className={selectClass}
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
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="inline-flex rounded-md bg-slate-100 p-0.5">
          {STATUS_TABS.map((t) => (
            <button
              key={t.value}
              type="button"
              onClick={() => setParam("status", t.value === "unresolved" ? null : t.value)}
              className={`rounded px-3 py-1 text-sm font-medium ${status === t.value ? "bg-white text-slate-900 shadow-sm" : "text-slate-600 hover:text-slate-900"}`}
            >
              {t.label}
            </button>
          ))}
        </div>
        {filterSelect("service", "Service", data?.filters.services)}
        {filterSelect("release", "Release", data?.filters.releases)}
        {filterSelect("environment", "Environment", data?.filters.environments)}
        <select className={selectClass} value={sort} onChange={(e) => setParam("sort", e.target.value)} aria-label="Sort">
          {SORTS.map((s) => (
            <option key={s.value} value={s.value}>
              Sort: {s.label}
            </option>
          ))}
        </select>
        <form onSubmit={submitSearch} className="ml-auto flex gap-2">
          <input className={`${inputClass} w-56`} placeholder="Search titles" value={search} onChange={(e) => setSearch(e.target.value)} />
          <Button type="submit">Search</Button>
        </form>
      </div>

      <ErrorBox error={error} />

      {!data ? (
        !error && <Loading />
      ) : data.issues.length === 0 ? (
        <EmptyState title={status === "unresolved" && !hasFilters ? "No unresolved issues" : "No issues match these filters"}>
          Errors from your apps appear here. See <Link className="text-indigo-600 hover:underline" to={`/projects/${project.id}/settings`}>Settings & setup</Link> to connect the SDK.
        </EmptyState>
      ) : (
        <div className={`overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm transition-opacity ${loading ? "opacity-60" : ""}`}>
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-2">Issue</th>
                <th className="px-4 py-2 text-right">Events</th>
                <th className="px-4 py-2">Last seen</th>
                <th className="px-4 py-2">First seen</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {data.issues.map((issue) => (
                <tr key={issue._id} className="hover:bg-slate-50">
                  <td className="max-w-0 px-4 py-3">
                    <Link to={`/projects/${project.id}/issues/${issue._id}`} className="block">
                      <span className="block truncate font-medium text-slate-900 hover:text-indigo-700">{issue.title}</span>
                      <span className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
                        {issue.status !== "unresolved" && <StatusBadge status={issue.status} />}
                        {issue.culprit && <span className="truncate font-mono">{issue.culprit}</span>}
                        {issue.services.map((s) => (
                          <Badge key={s} className={serviceColor(s)}>
                            {s}
                          </Badge>
                        ))}
                      </span>
                    </Link>
                  </td>
                  <td className="px-4 py-3 text-right font-medium tabular-nums text-slate-900">{issue.eventCount.toLocaleString()}</td>
                  <td className="whitespace-nowrap px-4 py-3 text-slate-600">{timeAgo(issue.lastSeen, now)}</td>
                  <td className="whitespace-nowrap px-4 py-3 text-slate-600">{timeAgo(issue.firstSeen, now)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="border-t border-slate-100 px-4 pb-3 text-xs text-slate-500">
            <Pagination page={data.page} limit={data.limit} total={data.total} onPage={(p) => setParam("page", String(p))} />
            <p className="pt-2">{plural(data.total, "issue")}</p>
          </div>
        </div>
      )}
    </div>
  );
}
