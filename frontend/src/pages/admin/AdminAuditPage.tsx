import { useState } from "react";
import { Link } from "react-router";
import { EmptyState, ErrorBox, Loading, Pagination } from "../../components/ui";
import { ACTION_LABELS, type AdminActionEntry, type Paged } from "../../lib/admin-types";
import { dateTime } from "../../lib/format";
import { useApi } from "../../lib/useApi";

/** Every admin action, newest first */
export function AdminAuditPage() {
  const [page, setPage] = useState(1);
  const { data, error } = useApi<Paged & { actions: AdminActionEntry[] }>(`/api/admin/audit?page=${page}`);

  if (!data) return error ? <ErrorBox error={error} /> : <Loading />;
  if (data.actions.length === 0) return <EmptyState title="No admin actions yet">Disabling an account, pausing a project and the like show up here.</EmptyState>;

  return (
    <div className="space-y-3">
      <ErrorBox error={error} />
      <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white shadow-sm">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-4 py-2 font-medium">When</th>
              <th className="px-4 py-2 font-medium">Admin</th>
              <th className="px-4 py-2 font-medium">Action</th>
              <th className="px-4 py-2 font-medium">On</th>
              <th className="px-4 py-2 font-medium">Details</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {data.actions.map((a) => (
              <tr key={a.id}>
                <td className="whitespace-nowrap px-4 py-2 text-slate-600">{dateTime(a.at ?? undefined)}</td>
                <td className="px-4 py-2">{a.admin}</td>
                <td className={`px-4 py-2 ${a.action.endsWith("delete") || a.action === "user.disable" ? "text-red-700" : ""}`}>{ACTION_LABELS[a.action] ?? a.action}</td>
                <td className="px-4 py-2">
                  {a.targetType === "user" && a.action !== "user.delete" ? (
                    <Link to={`/admin/users/${a.targetId}`} className="text-indigo-700 hover:underline">
                      {a.targetLabel}
                    </Link>
                  ) : (
                    <span>
                      {a.targetLabel} <span className="text-xs text-slate-400">({a.targetType})</span>
                    </span>
                  )}
                </td>
                <td className="px-4 py-2 text-slate-600">{a.details ?? ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Pagination page={data.page} limit={data.limit} total={data.total} onPage={setPage} />
    </div>
  );
}
