import { Fragment, useState } from "react";
import { Link } from "react-router";
import { DangerConfirm } from "../../components/DangerConfirm";
import { Badge, Button, EmptyState, ErrorBox, Loading, Notice, Pagination, SearchBox, Segmented, TableFrame } from "../../components/ui";
import type { AdminProject, AdminProjectRow, Paged } from "../../lib/admin-types";
import { timeAgo } from "../../lib/format";
import { tbodyClass, tdClass, thClass, theadClass } from "../../lib/styles";
import { useAdminAction } from "../../lib/useAdminAction";
import { useApi, useNow } from "../../lib/useApi";
import { cn } from "../../lib/utils";

/**
 * Projects with their usage, and the admin's buttons: pause / resume error collection, delete.
 * Used by the Projects tab (with owners) and by a user's page. Just the table: the caller puts it
 * in a TableFrame or a flush Card.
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
    <div>
      {(action.error || action.notice) && (
        <div className="space-y-2 border-b border-border/60 p-4">
          <ErrorBox error={action.error} />
          {action.notice && <Notice tone="success">{action.notice}</Notice>}
        </div>
      )}
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className={theadClass}>
            <tr>
              <th className={thClass}>Project</th>
              {showOwner && <th className={thClass}>Owner</th>}
              <th className={`${thClass} text-right`}>Errors, 24 h</th>
              <th className={`${thClass} text-right`}>Errors, 7 d</th>
              <th className={`${thClass} text-right`}>Logs, 7 d</th>
              <th className={`${thClass} text-right`}>Open issues</th>
              <th className={thClass}>Last error</th>
              <th className={thClass}>
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody className={tbodyClass}>
            {projects.map((p) => (
              <Fragment key={p.id}>
                <tr className={p.paused ? "bg-warning/5" : ""}>
                  <td className={tdClass}>
                    <span className="font-medium text-foreground">{p.name}</span>
                    <div className="mt-0.5 flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
                      {p.paused && <Badge className="bg-warning/10 text-warning ring-warning/30">paused</Badge>}
                      {p.repo && <span>{p.repo}</span>}
                    </div>
                  </td>
                  {showOwner && (
                    <td className={tdClass}>
                      {p.ownerId ? (
                        <Link to={`/admin/users/${p.ownerId}`} className="text-brand hover:underline">
                          {p.ownerEmail ?? "(deleted user)"}
                        </Link>
                      ) : (
                        <span className="text-faint">no owner</span>
                      )}
                    </td>
                  )}
                  <td className={`${tdClass} text-right tabular-nums`}>{p.events24h.toLocaleString()}</td>
                  <td className={`${tdClass} text-right tabular-nums`}>{p.events7d.toLocaleString()}</td>
                  <td className={`${tdClass} text-right tabular-nums`}>{p.logs7d.toLocaleString()}</td>
                  <td className={cn(tdClass, "text-right tabular-nums", p.openIssues > 0 && "text-danger")}>
                    {p.openIssues} <span className="text-faint">/ {p.issues}</span>
                  </td>
                  <td className={`${tdClass} text-muted-foreground`}>{p.lastErrorAt ? timeAgo(p.lastErrorAt, now) : "never"}</td>
                  <td className={`${tdClass} text-right whitespace-nowrap`}>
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
                    <td colSpan={columns} className="px-4 pb-4">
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

  function searchFor(text: string) {
    setQ(text);
    setPage(1);
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <Segmented
          label="Filter"
          value={filter}
          onChange={(v) => {
            setFilter(v);
            setPage(1);
          }}
          options={[
            { value: "all", label: "All" },
            { value: "paused", label: "Paused" },
          ]}
        />
        <div className="flex items-center gap-3">
          {data && <span className="shrink-0 text-xs text-muted-foreground">{loading ? "Loading…" : `${data.total.toLocaleString()} found`}</span>}
          <SearchBox
            label="Search projects"
            placeholder="Search project name…"
            value={search}
            onChange={setSearch}
            onSubmit={() => searchFor(search.trim())}
            onClear={
              q
                ? () => {
                    setSearch("");
                    searchFor("");
                  }
                : undefined
            }
          />
        </div>
      </div>

      <ErrorBox error={error} />
      {!data ? (
        !error && <Loading />
      ) : data.projects.length === 0 ? (
        <EmptyState title="No projects match" />
      ) : (
        <TableFrame>
          <ProjectUsageTable projects={data.projects} onChanged={reload} showOwner />
        </TableFrame>
      )}
      {data && <Pagination page={data.page} limit={data.limit} total={data.total} onPage={setPage} />}
    </div>
  );
}
