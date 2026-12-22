import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router";
import { Button, ErrorBox, Field } from "../components/ui";
import { api, toApiError, type ApiError } from "../lib/api";
import { inputClass } from "../lib/styles";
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
    <Link className="font-medium text-brand hover:underline" to="/login">
      Back to log in
    </Link>
  );

  if (step === "reset") {
    return (
      <AuthShell title="Choose a new password" description={notice && `${notice} The code is valid for 10 minutes.`} footer={footer}>
        <form onSubmit={reset} className="space-y-4">
          <Field label="Code from the email" htmlFor="otp">
            <CodeInput value={otp} onChange={setOtp} />
          </Field>
          <Field label="New password" htmlFor="new-password" hint="At least 8 characters. Every device is signed out.">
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
          <Button type="submit" variant="primary" className="h-9 w-full" disabled={busy || otp.length !== 6}>
            {busy ? "Please wait…" : "Set new password"}
          </Button>
        </form>
        <Button variant="ghost" className="-ml-3" disabled={busy} onClick={() => requestCode()}>
          Send a new code
        </Button>
      </AuthShell>
    );
  }

  return (
    <AuthShell title="Forgot your password?" description="Enter your account's email: we send you a code to choose a new password." footer={footer}>
      <form onSubmit={requestCode} className="space-y-4">
        <Field label="Email" htmlFor="email">
          <input id="email" type="email" className={inputClass} value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" />
        </Field>
        <ErrorBox error={error} />
        <Button type="submit" variant="primary" className="h-9 w-full" disabled={busy}>
          {busy ? "Please wait…" : "Send code"}
        </Button>
      </form>
    </AuthShell>
  );
}
