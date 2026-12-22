import { useState } from "react";
import { Link } from "react-router";
import { Badge, EmptyState, ErrorBox, Loading, Pagination, SearchBox, Segmented, TableFrame } from "../../components/ui";
import type { AdminUser, AdminUserRow, Paged } from "../../lib/admin-types";
import { timeAgo } from "../../lib/format";
import { tbodyClass, tdClass, thClass, theadClass } from "../../lib/styles";
import { useApi, useNow } from "../../lib/useApi";

/** admin / disabled / unverified chips */
export function UserBadges({ user }: { user: Pick<AdminUser, "role" | "disabled" | "verified"> }) {
  return (
    <>
      {user.role === "admin" && <Badge className="bg-warning/10 text-warning ring-warning/30">admin</Badge>}
      {user.disabled && <Badge className="bg-danger/10 text-danger ring-danger/30">disabled</Badge>}
      {!user.verified && <Badge className="bg-muted text-muted-foreground ring-border">unverified</Badge>}
    </>
  );
}

const FILTERS = [
  { value: "all", label: "All" },
  { value: "admins", label: "Admins" },
  { value: "disabled", label: "Disabled" },
  { value: "unverified", label: "Unverified" },
];

export function AdminUsersPage() {
  const [search, setSearch] = useState("");
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState("all");
  const [page, setPage] = useState(1);
  const now = useNow();

  const params = new URLSearchParams({ page: String(page), filter });
  if (q) params.set("q", q);
  const { data, error, loading } = useApi<Paged & { users: AdminUserRow[] }>(`/api/admin/users?${params}`);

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
          options={FILTERS}
        />
        <div className="flex items-center gap-3">
          {data && <span className="shrink-0 text-xs text-muted-foreground">{loading ? "Loading…" : `${data.total.toLocaleString()} found`}</span>}
          <SearchBox
            label="Search users"
            placeholder="Search email or name…"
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
      ) : data.users.length === 0 ? (
        <EmptyState title="No users match" />
      ) : (
        <TableFrame>
          <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className={theadClass}>
              <tr>
                <th className={thClass}>User</th>
                <th className={`${thClass} text-right`}>Projects</th>
                <th className={`${thClass} text-right`}>Errors, 7 d</th>
                <th className={`${thClass} text-right`}>Signed in on</th>
                <th className={thClass}>Last active</th>
                <th className={thClass}>Joined</th>
              </tr>
            </thead>
            <tbody className={tbodyClass}>
              {data.users.map((u) => (
                <tr key={u.id} className={u.disabled ? "bg-danger/5" : ""}>
                  <td className={tdClass}>
                    <Link to={`/admin/users/${u.id}`} className="font-medium text-brand hover:underline">
                      {u.email}
                    </Link>
                    <div className="mt-0.5 flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
                      {u.name && <span>{u.name}</span>}
                      <UserBadges user={u} />
                    </div>
                  </td>
                  <td className={`${tdClass} text-right tabular-nums`}>{u.projects}</td>
                  <td className={`${tdClass} text-right tabular-nums`}>{u.events7d.toLocaleString()}</td>
                  <td className={`${tdClass} text-right tabular-nums`} title="Devices still signed in">
                    {u.activeSessions}
                  </td>
                  <td className={`${tdClass} text-muted-foreground`}>{u.lastActiveAt ? timeAgo(u.lastActiveAt, now) : "never"}</td>
                  <td className={`${tdClass} text-muted-foreground`}>{timeAgo(u.createdAt ?? undefined, now)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        </TableFrame>
      )}
      {data && <Pagination page={data.page} limit={data.limit} total={data.total} onPage={setPage} />}
    </div>
  );
}
