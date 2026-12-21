import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router";
import { Button, ErrorBox } from "../components/ui";
import { api, toApiError, type ApiError } from "../lib/api";
import { inputClass, labelClass } from "../lib/styles";
import { AuthShell, CodeInput } from "./AuthShell";

/** "Forgot password": a code to the email, then the code and a new password */
export function ForgotPasswordPage() {
  const navigate = useNavigate();
  const [step, setStep] = useState<"email" | "reset">("email");
  const [email, setEmail] = useState("");
  const [otp, setOtp] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [error, setError] = useState<ApiError | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(toApiError(err));
    } finally {
      setBusy(false);
    }
  }

  const requestCode = (e?: FormEvent) => {
    e?.preventDefault();
    void run(async () => {
      const res = await api<{ message: string }>("/api/auth/forgot-password", { body: { email } });
      setNotice(res.message);
      setStep("reset");
    });
  };

  const reset = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const res = await api<{ message: string }>("/api/auth/reset-password", { body: { email, otp, newPassword } });
      navigate("/login", { replace: true, state: { message: res.message } });
    });
  };

  const footer = (
    <Link className="font-medium text-indigo-600 hover:underline" to="/login">
      Back to log in
    </Link>
  );

  if (step === "reset") {
    return (
      <AuthShell title="Choose a new password" footer={footer}>
        {notice && <p className="text-sm text-slate-600">{notice} The code is valid for 10 minutes.</p>}
        <form onSubmit={reset} className="space-y-4">
          <div>
            <label className={labelClass} htmlFor="otp">
              Code from the email
            </label>
            <CodeInput value={otp} onChange={setOtp} />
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
            <p className="mt-1 text-xs text-slate-500">At least 8 characters. Every device is signed out.</p>
          </div>
          <ErrorBox error={error} />
          <Button type="submit" variant="primary" className="w-full" disabled={busy || otp.length !== 6}>
            {busy ? "Please wait…" : "Set new password"}
          </Button>
        </form>
        <Button variant="ghost" disabled={busy} onClick={() => requestCode()}>
          Send a new code
        </Button>
      </AuthShell>
    );
  }

  return (
    <AuthShell title="Forgot your password?" footer={footer}>
      <p className="text-sm text-slate-600">Enter your account's email: we send you a code to choose a new password.</p>
      <form onSubmit={requestCode} className="space-y-4">
        <div>
          <label className={labelClass} htmlFor="email">
            Email
          </label>
          <input id="email" type="email" className={inputClass} value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" />
        </div>
        <ErrorBox error={error} />
        <Button type="submit" variant="primary" className="w-full" disabled={busy}>
          {busy ? "Please wait…" : "Send code"}
        </Button>
      </form>
    </AuthShell>
  );
}
