import { useState, type FormEvent } from "react";
import { Link, Navigate, useLocation } from "react-router";
import { useAuth } from "../auth/context";
import { Button, ErrorBox, Field, Notice } from "../components/ui";
import { toApiError, type ApiError } from "../lib/api";
import { inputClass } from "../lib/styles";
import { AuthShell } from "./AuthShell";

export function LoginPage() {
  const { user, checking, login } = useAuth();
  const location = useLocation();
  const state = location.state as { from?: string; message?: string } | null;
  // An admin picks "My projects" or "Admin" first (/start); everyone else goes to their projects
  const from = state?.from ?? (user?.role === "admin" ? "/start" : "/projects");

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
      title="Welcome back"
      description="Log in to see your projects' errors."
      footer={
        <>
          No account yet?{" "}
          <Link className="font-medium text-brand hover:underline" to="/signup" state={location.state}>
            Sign up
          </Link>
        </>
      }
    >
      {state?.message && <Notice tone="success">{state.message}</Notice>}
      <form onSubmit={submit} className="space-y-4">
        <Field label="Email" htmlFor="email">
          <input id="email" type="email" className={inputClass} value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" />
        </Field>
        <Field
          label="Password"
          htmlFor="password"
          aside={
            <Link className="text-xs text-muted-foreground hover:text-foreground hover:underline" to="/forgot-password">
              Forgot password?
            </Link>
          }
        >
          <input
            id="password"
            type="password"
            className={inputClass}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            autoComplete="current-password"
          />
        </Field>
        <ErrorBox error={error} />
        {/* 403 = an account made before sign-ups were verified (not a disabled account) */}
        {error?.status === 403 && !error.message.includes("disabled") && (
          <p className="text-sm text-muted-foreground">
            <Link className="font-medium text-brand hover:underline" to="/signup">
              Sign up again with this email
            </Link>{" "}
            : your account and projects are kept.
          </p>
        )}
        <Button type="submit" variant="primary" className="h-9 w-full" disabled={busy}>
          {busy ? "Please wait…" : "Log in"}
        </Button>
      </form>
    </AuthShell>
  );
}
