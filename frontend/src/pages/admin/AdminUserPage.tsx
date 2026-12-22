import { useState } from "react";
import { useNavigate, useParams } from "react-router";
import { DangerConfirm } from "../../components/DangerConfirm";
import { Button, Card, ErrorBox, Field, Loading, Notice, PageHeader } from "../../components/ui";
import { ACTION_LABELS, type AdminUserDetail } from "../../lib/admin-types";
import { dateTime, plural, timeAgo } from "../../lib/format";
import { inputClass } from "../../lib/styles";
import { useAdminAction } from "../../lib/useAdminAction";
import { useApi, useNow } from "../../lib/useApi";
import { ProjectUsageTable } from "./AdminProjectsPage";
import { UserBadges } from "./AdminUsersPage";

export function AdminUserPage() {
  const { userId } = useParams();
  const navigate = useNavigate();
  const now = useNow();
  const { data, error, reload } = useApi<AdminUserDetail>(`/api/admin/users/${userId}`);
  const action = useAdminAction(reload);
  const [disabling, setDisabling] = useState(false);
  const [reason, setReason] = useState("");

  if (!data || data.user.id !== userId) {
    return (
      <div className="space-y-3">
        <PageHeader back={{ to: "/admin/users", label: "All users" }} title="User" />
        {error ? <ErrorBox error={error} /> : <Loading />}
      </div>
    );
  }

  const { user } = data;
  // Admins come from ADMIN_EMAILS in .env: the app can't disable or delete them
  const isAdmin = user.role === "admin";
  const base = `/api/admin/users/${user.id}`;

  return (
    <div className="space-y-6">
      <PageHeader
        back={{ to: "/admin/users", label: "All users" }}
        eyebrow="User"
        title={user.email}
        description={
          <div className="flex flex-wrap items-center gap-1.5">
            {user.name && <span>{user.name} ·</span>}
            <span>joined {dateTime(user.createdAt ?? undefined)}</span>
            <UserBadges user={user} />
          </div>
        }
      />

      {user.disabled && (
        <Notice tone="danger" title={`Disabled ${timeAgo(user.disabledAt ?? undefined, now)}`}>
          {user.disabledReason ?? "No reason given."}
        </Notice>
      )}
      <ErrorBox error={action.error} />
      {action.notice && <Notice tone="success">{action.notice}</Notice>}

      <Card title="Account actions">
        {isAdmin && <p className="mb-3 text-sm text-muted-foreground">An admin account (listed in ADMIN_EMAILS in backend/.env): it can't be disabled or deleted here.</p>}
        <div className="flex flex-wrap gap-2">
          {user.disabled ? (
            <Button variant="primary" disabled={!!action.busy} onClick={() => void action.run("enable", `${base}/enable`, {}, "Account enabled: they can sign in again.")}>
              Enable account
            </Button>
          ) : (
            !isAdmin &&
            !disabling && (
              <Button variant="danger" onClick={() => setDisabling(true)}>
                Disable account…
              </Button>
            )
          )}
          <Button
            disabled={!!action.busy || data.sessions.length === 0}
            title={data.sessions.length === 0 ? "Not signed in anywhere" : undefined}
            onClick={() => void action.run("sign-out", `${base}/sign-out`, {}, "Signed out on every device.")}
          >
            Sign out everywhere
          </Button>
          {!user.verified && (
            <Button disabled={!!action.busy} onClick={() => void action.run("verify", `${base}/verify-email`, {}, "Email marked as verified.")}>
              Mark email verified
            </Button>
          )}
          <Button disabled={!!action.busy} onClick={() => void action.run("reset", `${base}/send-password-reset`, {}, "Password-reset code sent.")}>
            Email a password reset
          </Button>
        </div>

        {disabling && !user.disabled && (
          <form
            className="mt-4 space-y-3 rounded-lg border border-danger/25 bg-danger/10 p-4 text-sm"
            onSubmit={(e) => {
              e.preventDefault();
              void action.run("disable", `${base}/disable`, { body: { reason: reason.trim() || undefined } }, "Account disabled and signed out everywhere.").then((ok) => {
                if (ok) {
                  setDisabling(false);
                  setReason("");
                }
              });
            }}
          >
            <p className="text-danger">They are signed out on every device at once and cannot sign in until enabled. Their projects keep collecting errors.</p>
            <Field label="Reason (optional, only admins see it)" htmlFor="disable-reason">
              <input id="disable-reason" className={inputClass} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} />
            </Field>
            <div className="flex gap-2">
              <Button type="submit" variant="danger" disabled={!!action.busy}>
                {action.busy === "disable" ? "Disabling…" : "Disable"}
              </Button>
              <Button variant="ghost" onClick={() => setDisabling(false)}>
                Cancel
              </Button>
            </div>
          </form>
        )}
      </Card>

      <Card title={`Projects (${data.projects.length})`} description={`${plural(data.fixes, "fix")} by the agent`} flush>
        {data.projects.length === 0 ? (
          <p className="p-5 text-sm text-muted-foreground">No projects.</p>
        ) : (
          <ProjectUsageTable projects={data.projects} onChanged={reload} />
        )}
      </Card>

      <Card title="Devices" description={`Signed in on ${plural(data.sessions.length, "device")}`}>
        {data.sessions.length === 0 ? (
          <p className="text-sm text-muted-foreground">Not signed in anywhere.</p>
        ) : (
          <ul className="divide-y divide-border/60 text-sm">
            {data.sessions.map((s) => (
              <li key={s.id} className="py-2">
                <p className="truncate text-foreground" title={s.userAgent ?? undefined}>
                  {s.userAgent ?? "Unknown browser"}
                </p>
                <p className="text-xs text-muted-foreground">
                  {s.ipAddress ?? "unknown address"} · since {timeAgo(s.createdAt, now)} · expires {dateTime(s.expiresAt)}
                </p>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card title="Admin actions on this account">
        {data.actions.length === 0 ? (
          <p className="text-sm text-muted-foreground">None yet.</p>
        ) : (
          <ul className="divide-y divide-border/60 text-sm">
            {data.actions.map((a) => (
              <li key={a.id} className="flex justify-between gap-3 py-2">
                <span>
                  {ACTION_LABELS[a.action] ?? a.action}
                  {a.details && <span className="text-muted-foreground"> ({a.details})</span>}
                  <span className="text-muted-foreground"> by {a.admin}</span>
                </span>
                <span className="shrink-0 text-xs text-muted-foreground">{timeAgo(a.at ?? undefined, now)}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {!isAdmin && (
        <Card title="Delete account" description="Removes the account and everything in it.">
          <DangerConfirm
            label="Delete account"
            confirmText={user.email}
            busy={action.busy === "delete"}
            explanation={`Deletes the account and its ${plural(data.projects.length, "project")} with all their errors, logs, issues and fixes. This cannot be undone.`}
            onConfirm={(typed) =>
              void action.run("delete", base, { method: "DELETE", body: { confirm: typed } }, "Account deleted.").then((ok) => {
                if (ok) navigate("/admin/users");
              })
            }
          />
        </Card>
      )}
    </div>
  );
}
