import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router";
import { useAuth } from "../auth/context";
import { Button, Card, ErrorBox } from "../components/ui";
import { api, toApiError, type ApiError } from "../lib/api";
import { inputClass, labelClass } from "../lib/styles";

/** The signed-in user's account: change password (signs out every device) */
export function AccountPage() {
  const { user, signedOut } = useAuth();
  const navigate = useNavigate();
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [error, setError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ message: string }>("/api/auth/change-password", { method: "PATCH", body: { currentPassword, newPassword } });
      // Every session was revoked, this one too: log in again with the new password
      signedOut();
      navigate("/login", { replace: true, state: { message: res.message } });
    } catch (err) {
      setError(toApiError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="max-w-lg space-y-5">
      <h1 className="text-xl font-semibold text-slate-900">Account</h1>
      <Card title="Signed in as">
        <p className="text-sm text-slate-700">
          {user?.name && <strong className="text-slate-900">{user.name} </strong>}
          {user?.email}
        </p>
      </Card>
      <Card title="Change password">
        <form onSubmit={submit} className="space-y-3">
          <div>
            <label className={labelClass} htmlFor="current-password">
              Current password
            </label>
            <input
              id="current-password"
              type="password"
              className={inputClass}
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              required
              autoComplete="current-password"
            />
          </div>
          <div>
            <label className={labelClass} htmlFor="new-password">
              New password
            </label>
            <input
              id="new-password"
              type="password"
              className={inputClass}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              required
              minLength={8}
              autoComplete="new-password"
            />
            <p className="mt-1 text-xs text-slate-500">At least 8 characters. Every device, this one too, is signed out.</p>
          </div>
          <ErrorBox error={error} />
          <Button type="submit" variant="primary" disabled={busy}>
            {busy ? "Please wait…" : "Change password"}
          </Button>
        </form>
      </Card>
    </div>
  );
}
