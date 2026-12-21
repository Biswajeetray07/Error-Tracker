import { Link } from "react-router";
import { Stat } from "../../components/AdminLayout";
import { Badge, Button, Card, ErrorBox, Loading } from "../../components/ui";
import type { AdminOverview } from "../../lib/admin-types";
import { timeAgo } from "../../lib/format";
import { useApi, useNow } from "../../lib/useApi";
import { UserBadges } from "./AdminUsersPage";

const UP = "bg-emerald-50 text-emerald-700 ring-emerald-200";
const DOWN = "bg-red-50 text-red-700 ring-red-200";

export function AdminOverviewPage() {
  const { data, error, loading, reload } = useApi<AdminOverview>("/api/admin/overview");
  const now = useNow();

  if (!data) return error ? <ErrorBox error={error} /> : <Loading />;
  const { users, projects, usage, ai, system } = data;
  const maxDay = Math.max(1, ...data.perDay.map((d) => d.events));

  return (
    <div className="space-y-6">
      <ErrorBox error={error} />

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Users" value={users.total} hint={`${users.new7d} new this week · ${users.admins} admin${users.admins === 1 ? "" : "s"}`} />
        <Stat
          label="Disabled / unverified"
          value={`${users.disabled} / ${users.total - users.verified}`}
          tone={users.disabled > 0 ? "bad" : "default"}
          hint="Unverified = made before sign-up codes"
        />
        <Stat label="Projects" value={projects.total} hint={projects.paused ? `${projects.paused} paused` : "None paused"} />
        <Stat label="Open issues" value={usage.openIssues} hint={`${usage.issues.toLocaleString()} issues in all`} tone={usage.openIssues > 0 ? "bad" : "good"} />
        <Stat label="Errors, 24 h" value={usage.events24h} hint={`${usage.events7d.toLocaleString()} in 7 days`} />
        <Stat label="Logs, 24 h" value={usage.logs24h} hint={`${usage.logs7d.toLocaleString()} in 7 days`} />
        <Stat label="AI analyses" value={ai.analysesDone} hint={ai.analysesFailed ? `${ai.analysesFailed} failed` : "None failed"} />
        <Stat label="Fix agent" value={`${ai.merged} merged`} hint={`${ai.fixes} fixes · ${ai.prsOpened} PRs · ${ai.confirmed} confirmed in production`} />
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card
          title="System"
          actions={
            <Button variant="ghost" onClick={reload} disabled={loading}>
              {loading ? "Refreshing…" : "Refresh"}
            </Button>
          }
        >
          <dl className="grid grid-cols-3 gap-3 text-sm">
            <div>
              <dt className="text-slate-500">MongoDB</dt>
              <dd className="mt-1">
                <Badge className={system.db === "up" ? UP : DOWN}>{system.db}</Badge>
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">Redis</dt>
              <dd className="mt-1">
                <Badge className={system.redis === "up" ? UP : DOWN}>{system.redis}</Badge>
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">Email</dt>
              <dd className="mt-1">
                <Badge className={system.mail === "set up" ? UP : DOWN}>{system.mail}</Badge>
              </dd>
            </div>
          </dl>
          {system.queues ? (
            <table className="mt-4 w-full text-sm">
              <thead className="text-left text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="py-1 font-medium">Queue</th>
                  <th className="py-1 text-right font-medium">Waiting</th>
                  <th className="py-1 text-right font-medium">Running</th>
                  <th className="py-1 text-right font-medium">Delayed</th>
                  <th className="py-1 text-right font-medium">Failed</th>
                </tr>
              </thead>
              <tbody className="tabular-nums">
                {Object.entries(system.queues).map(([name, q]) => (
                  <tr key={name} className="border-t border-slate-100">
                    <td className="py-1.5">{name}</td>
                    <td className="py-1.5 text-right">{q.waiting}</td>
                    <td className="py-1.5 text-right">{q.active}</td>
                    <td className="py-1.5 text-right">{q.delayed}</td>
                    <td className={`py-1.5 text-right ${q.failed ? "text-red-700" : ""}`}>{q.failed}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="mt-4 text-sm text-red-700">Queues unknown: Redis is not reachable (start it in WSL).</p>
          )}
          <p className="mt-3 text-xs text-slate-500">
            Alerts this week: {data.alerts7d.sent} sent, {data.alerts7d.failed} failed, {data.alerts7d.pending} waiting.
          </p>
        </Card>

        <Card title="Errors received, last 7 days (UTC)">
          <table className="w-full text-sm">
            <tbody className="tabular-nums">
              {data.perDay.map((d) => (
                <tr key={d.day}>
                  <td className="w-24 py-1 text-slate-500">{d.day.slice(5)}</td>
                  <td className="py-1">
                    <div className="h-3 rounded-sm bg-indigo-500" style={{ width: `${(d.events / maxDay) * 100}%`, minWidth: d.events ? 2 : 0 }} />
                  </td>
                  <td className="w-20 py-1 text-right">{d.events.toLocaleString()}</td>
                  <td className="w-28 py-1 text-right text-slate-500">{d.logs.toLocaleString()} logs</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>

        <Card title="Busiest projects, last 7 days" actions={<Link className="text-sm text-indigo-600 hover:underline" to="/admin/projects">All projects</Link>}>
          {data.topProjects.length === 0 ? (
            <p className="text-sm text-slate-500">No errors received this week.</p>
          ) : (
            <ul className="divide-y divide-slate-100 text-sm">
              {data.topProjects.map((p) => (
                <li key={p.id} className="flex items-center justify-between gap-3 py-2">
                  <div className="min-w-0">
                    <p className="truncate font-medium text-slate-900">{p.name}</p>
                    <p className="truncate text-xs text-slate-500">{p.owner ?? "no owner"}</p>
                  </div>
                  <span className="tabular-nums text-slate-700">{p.events7d.toLocaleString()} errors</span>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card title="Newest accounts" actions={<Link className="text-sm text-indigo-600 hover:underline" to="/admin/users">All users</Link>}>
          <ul className="divide-y divide-slate-100 text-sm">
            {data.recentSignups.map((u) => (
              <li key={u.id} className="flex items-center justify-between gap-3 py-2">
                <div className="min-w-0">
                  <Link to={`/admin/users/${u.id}`} className="truncate font-medium text-indigo-700 hover:underline">
                    {u.email}
                  </Link>
                  <div className="mt-0.5 flex gap-1">
                    <UserBadges user={u} />
                  </div>
                </div>
                <span className="shrink-0 text-xs text-slate-500">{timeAgo(u.createdAt ?? undefined, now)}</span>
              </li>
            ))}
          </ul>
        </Card>
      </div>
    </div>
  );
}
