import { useState, type FormEvent } from "react";
import { Link, Navigate, useLocation, useNavigate } from "react-router";
import { useAuth } from "../auth/context";
import { Button, ErrorBox } from "../components/ui";
import { api, toApiError, type ApiError } from "../lib/api";
import { inputClass, labelClass } from "../lib/styles";
import type { PendingSignup } from "../lib/types";
import { formatSeconds, useSecondsLeft } from "../lib/countdown";
import { AuthShell, CodeInput } from "./AuthShell";

/** The sign-up waiting for its code, kept across a page refresh (this tab only) */
const PENDING_KEY = "tw_pending_signup";

interface StoredSignup {
  registrationToken: string;
  email: string;
  /** ms since epoch */
  codeExpiresAt: number;
  resendAt: number;
  /** The whole sign-up can be finished for 24 hours */
  startedAt: number;
}

function loadPending(): StoredSignup | null {
  try {
    const stored = JSON.parse(sessionStorage.getItem(PENDING_KEY) ?? "null") as StoredSignup | null;
    return stored && Date.now() - stored.startedAt < 24 * 3600 * 1000 ? stored : null;
  } catch {
    return null;
  }
}

function savePending(value: StoredSignup | null) {
  if (value) sessionStorage.setItem(PENDING_KEY, JSON.stringify(value));
  else sessionStorage.removeItem(PENDING_KEY);
}

/** Sign-up in two steps: details, then the 6-digit code emailed to that address */
export function SignupPage() {
  const { user, checking, register, verify } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const from = (location.state as { from?: string } | null)?.from ?? "/";

  const [pending, setPendingState] = useState<StoredSignup | null>(loadPending);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [otp, setOtp] = useState("");
  const [error, setError] = useState<ApiError | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const codeLeft = useSecondsLeft(pending?.codeExpiresAt ?? null);
  const resendLeft = useSecondsLeft(pending?.resendAt ?? null);

  if (!checking && user) return <Navigate to={from} replace />;

  const setPending = (value: StoredSignup | null) => {
    savePending(value);
    setPendingState(value);
  };

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await action();
    } catch (err) {
      setError(toApiError(err));
    } finally {
      setBusy(false);
    }
  }

  const start = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const res: PendingSignup = await register(name, email, password);
      const now = Date.now();
      setPending({
        registrationToken: res.registrationToken,
        email: res.email,
        codeExpiresAt: now + res.codeExpiresInSeconds * 1000,
        resendAt: now + res.resendAvailableInSeconds * 1000,
        startedAt: now,
      });
      setPassword("");
    });
  };

  const submitCode = (e: FormEvent) => {
    e.preventDefault();
    if (!pending) return;
    void run(async () => {
      try {
        await verify(pending.registrationToken, otp);
      } catch (err) {
        // 404: this sign-up expired or was finished: start again
        if (toApiError(err).status === 404) setPending(null);
        throw err;
      }
      setPending(null);
      navigate(from, { replace: true });
    });
  };

  const resend = () => {
    if (!pending) return;
    void run(async () => {
      try {
        const res = await api<{ codeExpiresInSeconds: number; resendAvailableInSeconds: number }>("/api/auth/resend-verification", {
          body: { registrationToken: pending.registrationToken },
        });
        const now = Date.now();
        setPending({ ...pending, codeExpiresAt: now + res.codeExpiresInSeconds * 1000, resendAt: now + res.resendAvailableInSeconds * 1000 });
        setOtp("");
        setNotice("A new code is on its way.");
      } catch (err) {
        const apiError = toApiError(err);
        if (apiError.status === 404) setPending(null);
        if (apiError.status === 429 && apiError.retryAfterSeconds) setPending({ ...pending, resendAt: Date.now() + apiError.retryAfterSeconds * 1000 });
        throw err;
      }
    });
  };

  const footer = (
    <>
      Already have an account?{" "}
      <Link className="font-medium text-indigo-600 hover:underline" to="/login" state={location.state}>
        Log in
      </Link>
    </>
  );

  if (pending) {
    return (
      <AuthShell title="Check your email" footer={footer}>
        <p className="text-sm text-slate-600">
          We sent a 6-digit code to <strong className="text-slate-900">{pending.email}</strong>. Enter it to create your account.
        </p>
        <form onSubmit={submitCode} className="space-y-4">
          <CodeInput value={otp} onChange={setOtp} />
          <p className="text-xs text-slate-500">{codeLeft > 0 ? `The code expires in ${formatSeconds(codeLeft)}.` : "The code has expired: send a new one."}</p>
          <ErrorBox error={error} />
          {notice && <p className="text-sm text-emerald-700">{notice}</p>}
          <Button type="submit" variant="primary" className="w-full" disabled={busy || otp.length !== 6}>
            {busy ? "Please wait…" : "Create account"}
          </Button>
        </form>
        <div className="flex items-center justify-between text-sm">
          <Button variant="ghost" disabled={busy || resendLeft > 0} onClick={resend}>
            {resendLeft > 0 ? `Send a new code (${formatSeconds(resendLeft)})` : "Send a new code"}
          </Button>
          <button type="button" className="text-slate-500 hover:underline" onClick={() => setPending(null)}>
            Use another email
          </button>
        </div>
      </AuthShell>
    );
  }

  return (
    <AuthShell title="Create your account" footer={footer}>
      <form onSubmit={start} className="space-y-4">
        <div>
          <label className={labelClass} htmlFor="name">
            Name
          </label>
          <input id="name" className={inputClass} value={name} onChange={(e) => setName(e.target.value)} minLength={2} maxLength={50} autoComplete="name" />
        </div>
        <div>
          <label className={labelClass} htmlFor="email">
            Email
          </label>
          <input id="email" type="email" className={inputClass} value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" />
        </div>
        <div>
          <label className={labelClass} htmlFor="password">
            Password
          </label>
          <input
            id="password"
            type="password"
            className={inputClass}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            minLength={8}
            autoComplete="new-password"
          />
          <p className="mt-1 text-xs text-slate-500">At least 8 characters. We email you a code to confirm the address.</p>
        </div>
        <ErrorBox error={error} />
        <Button type="submit" variant="primary" className="w-full" disabled={busy}>
          {busy ? "Please wait…" : "Continue"}
        </Button>
      </form>
    </AuthShell>
  );
}
