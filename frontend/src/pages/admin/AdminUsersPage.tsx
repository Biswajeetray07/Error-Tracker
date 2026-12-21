import { useState, type FormEvent } from "react";
import { Link } from "react-router";
import { Badge, Button, EmptyState, ErrorBox, Loading, Pagination } from "../../components/ui";
import type { AdminUser, AdminUserRow, Paged } from "../../lib/admin-types";
import { timeAgo } from "../../lib/format";
import { inputClass, selectClass } from "../../lib/styles";
import { useApi, useNow } from "../../lib/useApi";

/** admin / disabled / unverified chips */
export function UserBadges({ user }: { user: Pick<AdminUser, "role" | "disabled" | "verified"> }) {
  return (
    <>
      {user.role === "admin" && <Badge className="bg-amber-50 text-amber-800 ring-amber-200">admin</Badge>}
      {user.disabled && <Badge className="bg-red-50 text-red-700 ring-red-200">disabled</Badge>}
      {!user.verified && <Badge className="bg-slate-100 text-slate-600 ring-slate-200">unverified</Badge>}
    </>
  );
}

const FILTERS = [
  { value: "all", label: "All users" },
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

  function submit(e: FormEvent) {
    e.preventDefault();
    setQ(search.trim());
    setPage(1);
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <form onSubmit={submit} className="flex gap-2">
          <input className={`${inputClass} w-64`} placeholder="Search email or name" value={search} onChange={(e) => setSearch(e.target.value)} />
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
          {FILTERS.map((f) => (
            <option key={f.value} value={f.value}>
              {f.label}
            </option>
          ))}
        </select>
        {data && <span className="text-sm text-slate-500">{data.total.toLocaleString()} found</span>}
        {loading && data && <span className="text-sm text-slate-400">Loading…</span>}
      </div>

      <ErrorBox error={error} />
      {!data ? (
        !error && <Loading />
      ) : data.users.length === 0 ? (
        <EmptyState title="No users match" />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white shadow-sm">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-2 font-medium">User</th>
                <th className="px-4 py-2 text-right font-medium">Projects</th>
                <th className="px-4 py-2 text-right font-medium">Errors, 7 d</th>
                <th className="px-4 py-2 text-right font-medium">Signed in on</th>
                <th className="px-4 py-2 font-medium">Last active</th>
                <th className="px-4 py-2 font-medium">Joined</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {data.users.map((u) => (
                <tr key={u.id} className={u.disabled ? "bg-red-50/40" : ""}>
                  <td className="px-4 py-2">
                    <Link to={`/admin/users/${u.id}`} className="font-medium text-indigo-700 hover:underline">
                      {u.email}
                    </Link>
                    <div className="mt-0.5 flex flex-wrap items-center gap-1 text-xs text-slate-500">
                      {u.name && <span>{u.name}</span>}
                      <UserBadges user={u} />
                    </div>
                  </td>
                  <td className="px-4 py-2 text-right tabular-nums">{u.projects}</td>
                  <td className="px-4 py-2 text-right tabular-nums">{u.events7d.toLocaleString()}</td>
                  <td className="px-4 py-2 text-right tabular-nums" title="Devices still signed in">
                    {u.activeSessions}
                  </td>
                  <td className="px-4 py-2 text-slate-600">{u.lastActiveAt ? timeAgo(u.lastActiveAt, now) : "never"}</td>
                  <td className="px-4 py-2 text-slate-600">{timeAgo(u.createdAt ?? undefined, now)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data && <Pagination page={data.page} limit={data.limit} total={data.total} onPage={setPage} />}
    </div>
  );
}
