import nodemailer, { type Transporter } from "nodemailer";
import { authConfig, config } from "../config.js";
import { logger } from "./logger.js";

// Sends the sign-up and password-reset codes over SMTP (Gmail: an app password, see .env.example).

const HTML_ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

/**
 * Every user-entered value placed in an email (the name) goes through this: otherwise a name
 * such as `<a href="...">Verify your account</a>` would turn our own email into a phishing message.
 */
export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => HTML_ESCAPES[char] ?? char);
}

function codeEmail(heading: string, name: string, intro: string, otp: string, note: string): string {
  return `<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><title>${heading}</title></head>
<body style="margin:0;padding:0;background:#f1f5f9;font-family:'Segoe UI',Tahoma,Geneva,Verdana,sans-serif">
  <div style="max-width:560px;margin:40px auto;background:#ffffff;border-radius:8px;overflow:hidden;border:1px solid #e2e8f0">
    <div style="background:#4338ca;color:#ffffff;padding:24px 20px;text-align:center">
      <h1 style="margin:0;font-size:22px;font-weight:600">Tracewise</h1>
    </div>
    <div style="padding:32px 28px;color:#334155;line-height:1.6">
      <h2 style="margin-top:0;font-size:19px;color:#0f172a">Hello, ${escapeHtml(name)}!</h2>
      <p>${intro}</p>
      <div style="background:#f8fafc;border:1px dashed #4338ca;border-radius:6px;padding:18px;text-align:center;margin:26px 0">
        <p style="margin:0;font-size:32px;font-weight:700;color:#4338ca;letter-spacing:6px">${otp}</p>
      </div>
      <p>This code expires in <strong>10 minutes</strong>.</p>
      <p style="font-size:14px;color:#64748b;background:#fffbeb;padding:12px 14px;border-left:4px solid #f59e0b;border-radius:4px">${note}</p>
    </div>
    <div style="background:#f8fafc;padding:16px;text-align:center;font-size:12px;color:#94a3b8;border-top:1px solid #e2e8f0">
      Tracewise: error tracking and log correlation
    </div>
  </div>
</body>
</html>`;
}

export const verificationEmailTemplate = (name: string, otp: string) =>
  codeEmail(
    "Verify your email - Tracewise",
    name,
    "Thanks for signing up for Tracewise. Enter this code on the sign-up page to finish creating your account.",
    otp,
    "<strong>Never share this code.</strong> If you didn't sign up for Tracewise, you can ignore this email.",
  );

export const passwordResetEmailTemplate = (name: string, otp: string) =>
  codeEmail(
    "Reset your password - Tracewise",
    name,
    "We received a request to reset the password of your Tracewise account. Enter this code to choose a new one.",
    otp,
    "<strong>Didn't ask for this?</strong> Ignore this email: your password stays the same.",
  );

let transporter: Transporter | null = null;

function getTransporter(): Transporter {
  if (!authConfig.mailEnabled) {
    throw Object.assign(new Error("Email is not set up: MAIL_USER and MAIL_PASS in backend/.env"), { code: "NO_MAIL_CONFIG" });
  }
  transporter ??= nodemailer.createTransport({
    host: config.MAIL_HOST,
    port: config.MAIL_PORT,
    secure: config.MAIL_SECURE,
    auth: { user: config.MAIL_USER, pass: config.MAIL_PASS },
    // Bound a hung or unreachable SMTP server (nodemailer defaults: 2 min / 30 s / 10 min)
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
  });
  return transporter;
}

/** At API start: says in the terminal whether codes can be emailed (never throws) */
export async function verifyMailer(): Promise<void> {
  if (config.NODE_ENV === "test") return;
  if (!authConfig.mailEnabled) {
    logger.warn("Email is not set up (MAIL_USER, MAIL_PASS in backend/.env): sign-up and password-reset codes cannot be sent");
    return;
  }
  try {
    await getTransporter().verify();
    logger.info("Mail server ready: sign-up and password-reset codes can be emailed");
  } catch (err) {
    const e = (err ?? {}) as { code?: unknown; responseCode?: unknown };
    logger.error({ code: e.code, responseCode: e.responseCode }, "Cannot reach the mail server (check MAIL_* in backend/.env)");
  }
}

/**
 * Sends transactional emails. Delivery errors propagate unchanged (with their SMTP code) to the
 * caller, which decides how to handle them; nothing here logs the recipient, the code or the body.
 */
export class EmailService {
  async sendVerificationOTP(email: string, name: string, otp: string): Promise<void> {
    await getTransporter().sendMail({
      from: `"Tracewise" <${authConfig.mailFrom}>`,
      to: email,
      subject: "Your Tracewise sign-up code",
      html: verificationEmailTemplate(name, otp),
    });
    logger.info({ operation: "VERIFICATION_OTP" }, "Verification email sent");
  }

  async sendPasswordResetOTP(email: string, name: string, otp: string): Promise<void> {
    await getTransporter().sendMail({
      from: `"Tracewise Security" <${authConfig.mailFrom}>`,
      to: email,
      subject: "Reset your Tracewise password",
      html: passwordResetEmailTemplate(name, otp),
    });
    logger.info({ operation: "PASSWORD_RESET_OTP" }, "Password reset email sent");
  }
}

export const emailService = new EmailService();
