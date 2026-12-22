import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router";
import { useAuth } from "../auth/context";
import { ThemeToggle } from "../components/ThemeToggle";
import { Badge, Button, Card, ErrorBox, Field, PageHeader } from "../components/ui";
import { api, toApiError, type ApiError } from "../lib/api";
import { initials } from "../lib/format";
import { inputClass } from "../lib/styles";

/** The signed-in user's account: who you are, the theme, change password (signs out every device) */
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

  if (!user) return null;

  return (
    <div className="animate-rise">
      <PageHeader eyebrow="Your account" title="Account" />

      <div className="max-w-3xl space-y-6">
        <Card>
          <div className="flex items-center gap-4">
            <span className="grid h-14 w-14 shrink-0 place-items-center rounded-full bg-brand/10 text-lg font-semibold text-brand ring-1 ring-brand/20">
              {initials(user.name, user.email)}
            </span>
            <div className="min-w-0">
              <p className="flex flex-wrap items-center gap-2 text-base font-semibold text-foreground">
                {user.name || "No name"}
                {user.role === "admin" && <Badge className="bg-warning/10 text-warning ring-warning/25">Admin</Badge>}
              </p>
              <p className="truncate text-sm text-muted-foreground">{user.email}</p>
            </div>
          </div>
        </Card>

        <Card title="Appearance" description="Follows your device until you pick one." actions={<ThemeToggle />} />

        <form onSubmit={submit}>
          <Card
            title="Password"
            description="Changing it signs out every device, this one too."
            footer={{
              actions: (
                <Button type="submit" variant="primary" disabled={busy}>
                  {busy ? "Please wait…" : "Change password"}
                </Button>
              ),
            }}
          >
            <div className="space-y-4">
              <Field label="Current password" htmlFor="current-password">
                <input
                  id="current-password"
                  type="password"
                  className={inputClass}
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  required
                  autoComplete="current-password"
                />
              </Field>
              <Field label="New password" htmlFor="new-password" hint="At least 8 characters.">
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
              </Field>
              <ErrorBox error={error} />
            </div>
          </Card>
        </form>
      </div>
    </div>
  );
}
