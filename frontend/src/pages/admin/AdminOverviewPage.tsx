import { Bug, CircleAlert, FolderKanban, GitPullRequest, ScrollText, Sparkles, UserX, Users } from "lucide-react";
import { Link } from "react-router";
import { Stat, StatGrid } from "../../components/AdminLayout";
import { EventsChart } from "../../components/EventsChart";
import { Badge, Button, Card, ErrorBox, Loading } from "../../components/ui";
import type { AdminOverview } from "../../lib/admin-types";
import { timeAgo } from "../../lib/format";
import { useApi, useNow } from "../../lib/useApi";
import { UserBadges } from "./AdminUsersPage";

const UP = "bg-success/10 text-success ring-success/30";
const DOWN = "bg-danger/10 text-danger ring-danger/30";

export function AdminOverviewPage() {
  const { data, error, loading, reload } = useApi<AdminOverview>("/api/admin/overview");
  const now = useNow();

  if (!data) return error ? <ErrorBox error={error} /> : <Loading />;
  const { users, projects, usage, ai, system } = data;
  const weekErrors = data.perDay.reduce((sum, d) => sum + d.events, 0);
  const weekLogs = data.perDay.reduce((sum, d) => sum + d.logs, 0);

  return (
    <div className="space-y-8">
      <ErrorBox error={error} />

      <StatGrid>
        <Stat icon={Users} label="Users" value={users.total} hint={`${users.new7d} new this week · ${users.admins} admin${users.admins === 1 ? "" : "s"}`} />
        <Stat
          icon={UserX}
          label="Disabled / unverified"
          value={`${users.disabled} / ${users.total - users.verified}`}
          tone={users.disabled > 0 ? "bad" : "default"}
          hint="Unverified = made before sign-up codes"
        />
        <Stat icon={FolderKanban} label="Projects" value={projects.total} hint={projects.paused ? `${projects.paused} paused` : "None paused"} />
        <Stat icon={CircleAlert} label="Open issues" value={usage.openIssues} hint={`${usage.issues.toLocaleString()} issues in all`} tone={usage.openIssues > 0 ? "bad" : "good"} />
        <Stat icon={Bug} label="Errors, 24 h" value={usage.events24h} hint={`${usage.events7d.toLocaleString()} in 7 days`} />
        <Stat icon={ScrollText} label="Logs, 24 h" value={usage.logs24h} hint={`${usage.logs7d.toLocaleString()} in 7 days`} />
        <Stat icon={Sparkles} label="AI analyses" value={ai.analysesDone} hint={ai.analysesFailed ? `${ai.analysesFailed} failed` : "None failed"} />
        <Stat icon={GitPullRequest} label="Fix agent" value={`${ai.merged} merged`} hint={`${ai.fixes} fixes · ${ai.prsOpened} PRs · ${ai.confirmed} confirmed in production`} />
      </StatGrid>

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
              <dt className="text-muted-foreground">MongoDB</dt>
              <dd className="mt-1">
                <Badge className={system.db === "up" ? UP : DOWN}>{system.db}</Badge>
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Redis</dt>
              <dd className="mt-1">
                <Badge className={system.redis === "up" ? UP : DOWN}>{system.redis}</Badge>
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Email</dt>
              <dd className="mt-1">
                <Badge className={system.mail === "set up" ? UP : DOWN}>{system.mail}</Badge>
              </dd>
            </div>
          </dl>
          {system.queues ? (
            <div className="-mx-6 mt-4 overflow-x-auto px-6">
              <table className="w-full min-w-[22rem] text-sm">
                <thead className="text-left text-xs text-muted-foreground">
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
                    <tr key={name} className="border-t border-border/60">
                      <td className="py-1.5">{name}</td>
                      <td className="py-1.5 text-right">{q.waiting}</td>
                      <td className="py-1.5 text-right">{q.active}</td>
                      <td className="py-1.5 text-right">{q.delayed}</td>
                      <td className={`py-1.5 text-right ${q.failed ? "text-danger" : ""}`}>{q.failed}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="mt-4 text-sm text-danger">Queues unknown: Redis is not reachable (start it in WSL).</p>
          )}
          <p className="mt-3 text-xs text-muted-foreground">
            Alerts this week: {data.alerts7d.sent} sent, {data.alerts7d.failed} failed, {data.alerts7d.pending} waiting.
          </p>
        </Card>

        <Card title="Errors · 7 days" description="Every project, by UTC day.">
          <p className="text-3xl font-semibold tracking-tight tabular-nums text-foreground">{weekErrors.toLocaleString()}</p>
          <p className="mt-1 text-xs text-faint">{weekLogs.toLocaleString()} log lines</p>
          <div className="mt-5">
            <EventsChart days={data.perDay} height="h-28" />
          </div>
        </Card>

        <Card title="Busiest projects, last 7 days" actions={<Link className="text-sm text-brand hover:underline" to="/admin/projects">All projects</Link>}>
          {data.topProjects.length === 0 ? (
            <p className="text-sm text-muted-foreground">No errors received this week.</p>
          ) : (
            <ul className="divide-y divide-border/60 text-sm">
              {data.topProjects.map((p) => (
                <li key={p.id} className="flex items-center justify-between gap-3 py-2">
                  <div className="min-w-0">
                    <p className="truncate font-medium text-foreground">{p.name}</p>
                    <p className="truncate text-xs text-muted-foreground">{p.owner ?? "no owner"}</p>
                  </div>
                  <span className="tabular-nums text-foreground/80">{p.events7d.toLocaleString()} errors</span>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card title="Newest accounts" actions={<Link className="text-sm text-brand hover:underline" to="/admin/users">All users</Link>}>
          <ul className="divide-y divide-border/60 text-sm">
            {data.recentSignups.map((u) => (
              <li key={u.id} className="flex items-center justify-between gap-3 py-2">
                <div className="min-w-0">
                  <Link to={`/admin/users/${u.id}`} className="truncate font-medium text-brand hover:underline">
                    {u.email}
                  </Link>
                  <div className="mt-0.5 flex gap-1">
                    <UserBadges user={u} />
                  </div>
                </div>
                <span className="shrink-0 text-xs text-muted-foreground">{timeAgo(u.createdAt ?? undefined, now)}</span>
              </li>
            ))}
          </ul>
        </Card>
      </div>
    </div>
  );
}
