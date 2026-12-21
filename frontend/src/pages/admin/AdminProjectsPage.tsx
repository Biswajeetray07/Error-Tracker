import { Fragment, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { DangerConfirm } from "../../components/AdminLayout";
import { Badge, Button, EmptyState, ErrorBox, Loading, Pagination } from "../../components/ui";
import type { AdminProject, AdminProjectRow, Paged } from "../../lib/admin-types";
import { timeAgo } from "../../lib/format";
import { inputClass, selectClass } from "../../lib/styles";
import { useAdminAction } from "../../lib/useAdminAction";
import { useApi, useNow } from "../../lib/useApi";

/**
 * Projects with their usage, and the admin's buttons: pause / resume error collection, delete.
 * Used by the Projects tab (with owners) and by a user's page.
 */
export function ProjectUsageTable({
  projects,
  onChanged,
  showOwner = false,
}: {
  projects: (AdminProject & { ownerEmail?: string | null })[];
  onChanged: () => void;
  showOwner?: boolean;
}) {
  const now = useNow();
  const action = useAdminAction(onChanged);
  const [deleting, setDeleting] = useState<string | null>(null);
  const columns = showOwner ? 8 : 7;

  return (
    <div className="space-y-3">
      <ErrorBox error={action.error} />
      {action.notice && <p className="rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{action.notice}</p>}
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="text-left text-xs uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-2 py-2 font-medium">Project</th>
              {showOwner && <th className="px-2 py-2 font-medium">Owner</th>}
              <th className="px-2 py-2 text-right font-medium">Errors 24 h</th>
              <th className="px-2 py-2 text-right font-medium">Errors 7 d</th>
              <th className="px-2 py-2 text-right font-medium">Logs 7 d</th>
              <th className="px-2 py-2 text-right font-medium">Open issues</th>
              <th className="px-2 py-2 font-medium">Last error</th>
              <th className="px-2 py-2 font-medium" />
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {projects.map((p) => (
              <Fragment key={p.id}>
                <tr className={p.paused ? "bg-amber-50/50" : ""}>
                  <td className="px-2 py-2">
                    <span className="font-medium text-slate-900">{p.name}</span>
                    <div className="mt-0.5 flex flex-wrap items-center gap-1 text-xs text-slate-500">
                      {p.paused && <Badge className="bg-amber-50 text-amber-800 ring-amber-200">paused</Badge>}
                      {p.repo && <span>{p.repo}</span>}
                    </div>
                  </td>
                  {showOwner && (
                    <td className="px-2 py-2">
                      {p.ownerId ? (
                        <Link to={`/admin/users/${p.ownerId}`} className="text-indigo-700 hover:underline">
                          {p.ownerEmail ?? "(deleted user)"}
                        </Link>
                      ) : (
                        <span className="text-slate-400">no owner</span>
                      )}
                    </td>
                  )}
                  <td className="px-2 py-2 text-right tabular-nums">{p.events24h.toLocaleString()}</td>
                  <td className="px-2 py-2 text-right tabular-nums">{p.events7d.toLocaleString()}</td>
                  <td className="px-2 py-2 text-right tabular-nums">{p.logs7d.toLocaleString()}</td>
                  <td className={`px-2 py-2 text-right tabular-nums ${p.openIssues ? "text-red-700" : ""}`}>
                    {p.openIssues} <span className="text-slate-400">/ {p.issues}</span>
                  </td>
                  <td className="px-2 py-2 text-slate-600">{p.lastErrorAt ? timeAgo(p.lastErrorAt, now) : "never"}</td>
                  <td className="whitespace-nowrap px-2 py-2 text-right">
                    <div className="flex justify-end gap-1.5">
                      {p.paused ? (
                        <Button
                          disabled={!!action.busy}
                          onClick={() => void action.run(`resume-${p.id}`, `/api/admin/projects/${p.id}/resume`, {}, `${p.name}: collecting errors again.`)}
                        >
                          Resume
                        </Button>
                      ) : (
                        <Button
                          disabled={!!action.busy}
                          title="The SDK's errors and logs for this project are refused until resumed"
                          onClick={() => void action.run(`pause-${p.id}`, `/api/admin/projects/${p.id}/pause`, {}, `${p.name}: paused (its SDK now gets 403).`)}
                        >
                          Pause
                        </Button>
                      )}
                      <Button variant="danger" disabled={!!action.busy || deleting === p.id} onClick={() => setDeleting(p.id)}>
                        Delete…
                      </Button>
                    </div>
                  </td>
                </tr>
                {deleting === p.id && (
                  <tr>
                    <td colSpan={columns} className="px-2 pb-3">
                      <DangerConfirm
                        startOpen
                        label="Delete project"
                        confirmText={p.name}
                        busy={action.busy === `delete-${p.id}`}
                        explanation="Deletes the project with all its errors, logs, issues, releases and fixes. Its API key stops working. This cannot be undone."
                        onCancel={() => setDeleting(null)}
                        onConfirm={(typed) =>
                          void action
                            .run(`delete-${p.id}`, `/api/admin/projects/${p.id}`, { method: "DELETE", body: { confirm: typed } }, `${p.name} deleted.`)
                            .then((ok) => ok && setDeleting(null))
                        }
                      />
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function AdminProjectsPage() {
  const [search, setSearch] = useState("");
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState("all");
  const [page, setPage] = useState(1);

  const params = new URLSearchParams({ page: String(page), filter });
  if (q) params.set("q", q);
  const { data, error, loading, reload } = useApi<Paged & { projects: AdminProjectRow[] }>(`/api/admin/projects?${params}`);

  function submit(e: FormEvent) {
    e.preventDefault();
    setQ(search.trim());
    setPage(1);
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <form onSubmit={submit} className="flex gap-2">
          <input className={`${inputClass} w-64`} placeholder="Search project name" value={search} onChange={(e) => setSearch(e.target.value)} />
          <Button type="submit">Search</Button>
        </form>
        <select
          className={selectClass}
          value={filter}
          onChange={(e) => {
            setFilter(e.target.value);
            setPage(1);
          }}
        >
          <option value="all">All projects</option>
          <option value="paused">Paused</option>
        </select>
        {data && <span className="text-sm text-slate-500">{data.total.toLocaleString()} found</span>}
        {loading && data && <span className="text-sm text-slate-400">Loading…</span>}
      </div>

      <ErrorBox error={error} />
      {!data ? (
        !error && <Loading />
      ) : data.projects.length === 0 ? (
        <EmptyState title="No projects match" />
      ) : (
        <div className="rounded-lg border border-slate-200 bg-white p-2 shadow-sm">
          <ProjectUsageTable projects={data.projects} onChanged={reload} showOwner />
        </div>
      )}
      {data && <Pagination page={data.page} limit={data.limit} total={data.total} onPage={setPage} />}
    </div>
  );
}
