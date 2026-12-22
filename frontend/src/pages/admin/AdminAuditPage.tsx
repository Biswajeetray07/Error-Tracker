import { useState } from "react";
import { Link } from "react-router";
import { EmptyState, ErrorBox, Loading, Pagination, TableFrame } from "../../components/ui";
import { ACTION_LABELS, type AdminActionEntry, type Paged } from "../../lib/admin-types";
import { dateTime } from "../../lib/format";
import { tbodyClass, tdClass, thClass, theadClass } from "../../lib/styles";
import { useApi } from "../../lib/useApi";
import { cn } from "../../lib/utils";

/** Every admin action, newest first */
export function AdminAuditPage() {
  const [page, setPage] = useState(1);
  const { data, error } = useApi<Paged & { actions: AdminActionEntry[] }>(`/api/admin/audit?page=${page}`);

  if (!data) return error ? <ErrorBox error={error} /> : <Loading />;
  if (data.actions.length === 0) return <EmptyState title="No admin actions yet">Disabling an account, pausing a project and the like show up here.</EmptyState>;

  return (
    <div className="space-y-3">
      <ErrorBox error={error} />
      <TableFrame>
        <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className={theadClass}>
            <tr>
              <th className={thClass}>When</th>
              <th className={thClass}>Admin</th>
              <th className={thClass}>Action</th>
              <th className={thClass}>On</th>
              <th className={thClass}>Details</th>
            </tr>
          </thead>
          <tbody className={tbodyClass}>
            {data.actions.map((a) => (
              <tr key={a.id}>
                <td className={cn(tdClass, "whitespace-nowrap text-muted-foreground")}>{dateTime(a.at ?? undefined)}</td>
                <td className={tdClass}>{a.admin}</td>
                <td className={cn(tdClass, (a.action.endsWith("delete") || a.action === "user.disable") && "text-danger")}>{ACTION_LABELS[a.action] ?? a.action}</td>
                <td className={tdClass}>
                  {a.targetType === "user" && a.action !== "user.delete" ? (
                    <Link to={`/admin/users/${a.targetId}`} className="text-brand hover:underline">
                      {a.targetLabel}
                    </Link>
                  ) : (
                    <span>
                      {a.targetLabel} <span className="text-xs text-faint">({a.targetType})</span>
                    </span>
                  )}
                </td>
                <td className={cn(tdClass, "text-muted-foreground")}>{a.details ?? ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
      </TableFrame>
      <Pagination page={data.page} limit={data.limit} total={data.total} onPage={setPage} />
    </div>
  );
}
