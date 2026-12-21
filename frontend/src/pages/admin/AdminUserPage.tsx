import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { DangerConfirm } from "../../components/AdminLayout";
import { Button, Card, ErrorBox, Loading } from "../../components/ui";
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
        <BackLink />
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
      <BackLink />

      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">{user.email}</h2>
          <div className="mt-1 flex flex-wrap items-center gap-1.5 text-sm text-slate-500">
            {user.name && <span>{user.name} ·</span>}
            <span>joined {dateTime(user.createdAt ?? undefined)}</span>
            <UserBadges user={user} />
          </div>
          {user.disabled && (
            <p className="mt-2 text-sm text-red-700">
              Disabled {timeAgo(user.disabledAt ?? undefined, now)}
              {user.disabledReason ? `: ${user.disabledReason}` : " (no reason given)"}
            </p>
          )}
        </div>
      </div>

      <ErrorBox error={action.error} />
      {action.notice && <p className="rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{action.notice}</p>}

      <Card title="Account actions">
        {isAdmin && <p className="mb-3 text-sm text-slate-500">An admin account (listed in ADMIN_EMAILS in backend/.env): it can't be disabled or deleted here.</p>}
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
            className="mt-4 space-y-2 rounded-md border border-red-200 bg-red-50 p-3 text-sm"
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
            <p className="text-red-800">They are signed out on every device at once and cannot sign in until enabled. Their projects keep collecting errors.</p>
            <input className={inputClass} placeholder="Reason (optional, only admins see it)" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} />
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

      <Card title={`Projects (${data.projects.length}) · ${plural(data.fixes, "fix")} by the agent`}>
        {data.projects.length === 0 ? (
          <p className="text-sm text-slate-500">No projects.</p>
        ) : (
          <ProjectUsageTable projects={data.projects} onChanged={reload} />
        )}
      </Card>

      <Card title={`Signed in on ${plural(data.sessions.length, "device")}`}>
        {data.sessions.length === 0 ? (
          <p className="text-sm text-slate-500">Not signed in anywhere.</p>
        ) : (
          <ul className="divide-y divide-slate-100 text-sm">
            {data.sessions.map((s) => (
              <li key={s.id} className="py-2">
                <p className="truncate text-slate-800" title={s.userAgent ?? undefined}>
                  {s.userAgent ?? "Unknown browser"}
                </p>
                <p className="text-xs text-slate-500">
                  {s.ipAddress ?? "unknown address"} · since {timeAgo(s.createdAt, now)} · expires {dateTime(s.expiresAt)}
                </p>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card title="Admin actions on this account">
        {data.actions.length === 0 ? (
          <p className="text-sm text-slate-500">None yet.</p>
        ) : (
          <ul className="divide-y divide-slate-100 text-sm">
            {data.actions.map((a) => (
              <li key={a.id} className="flex justify-between gap-3 py-2">
                <span>
                  {ACTION_LABELS[a.action] ?? a.action}
                  {a.details && <span className="text-slate-500"> ({a.details})</span>}
                  <span className="text-slate-500"> by {a.admin}</span>
                </span>
                <span className="shrink-0 text-xs text-slate-500">{timeAgo(a.at ?? undefined, now)}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {!isAdmin && (
        <Card title="Delete account">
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

function BackLink() {
  return (
    <Link to="/admin/users" className="text-sm text-indigo-600 hover:underline">
      ← All users
    </Link>
  );
}
