import { useState, type FormEvent } from "react";
import { Link, Navigate, useLocation } from "react-router";
import { useAuth } from "../auth/context";
import { Button, ErrorBox } from "../components/ui";
import { toApiError, type ApiError } from "../lib/api";
import { inputClass, labelClass } from "../lib/styles";
import { AuthShell } from "./AuthShell";

export function LoginPage() {
  const { user, checking, login } = useAuth();
  const location = useLocation();
  const state = location.state as { from?: string; message?: string } | null;
  // An admin picks "My projects" or "Admin" first (/start); everyone else goes to their projects
  const from = state?.from ?? (user?.role === "admin" ? "/start" : "/");

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);

  if (!checking && user) return <Navigate to={from} replace />;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      // Signed in: the <Navigate> above takes over (it knows by then whether this is an admin)
      await login(email, password);
    } catch (err) {
      setError(toApiError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthShell
      title="Log in"
      footer={
        <>
          No account yet?{" "}
          <Link className="font-medium text-indigo-600 hover:underline" to="/signup" state={location.state}>
            Sign up
          </Link>
        </>
      }
    >
      {state?.message && <p className="rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{state.message}</p>}
      <form onSubmit={submit} className="space-y-4">
        <div>
          <label className={labelClass} htmlFor="email">
            Email
          </label>
          <input id="email" type="email" className={inputClass} value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" />
        </div>
        <div>
          <div className="flex items-baseline justify-between">
            <label className={labelClass} htmlFor="password">
              Password
            </label>
            <Link className="text-xs text-indigo-600 hover:underline" to="/forgot-password">
              Forgot password?
            </Link>
          </div>
          <input
            id="password"
            type="password"
            className={inputClass}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            autoComplete="current-password"
          />
        </div>
        <ErrorBox error={error} />
        {/* 403 = an account made before sign-ups were verified (not a disabled account) */}
        {error?.status === 403 && !error.message.includes("disabled") && (
          <p className="text-sm text-slate-600">
            <Link className="font-medium text-indigo-600 hover:underline" to="/signup">
              Sign up again with this email
            </Link>{" "}
            : your account and projects are kept.
          </p>
        )}
        <Button type="submit" variant="primary" className="w-full" disabled={busy}>
          {busy ? "Please wait…" : "Log in"}
        </Button>
      </form>
    </AuthShell>
  );
}
