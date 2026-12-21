import type { Request, Response } from "express";
import {
  rateLimit,
  clientIp,
  validatedEmail,
  validatedBodyField,
} from "./rate-limiter.js";
import { hashToken } from "./tokens.js";

/**
 * SEC-01: rate limits for the auth routes.
 *
 * Two layers per public route:
 * - per client address, placed BEFORE validation, so malformed floods are counted too;
 * - per client address + email (or + registration token for the sign-up code routes),
 *   placed AFTER validation. Keying on the pair, never on the email or token alone, means an
 *   attacker cannot lock a real user out by burning that budget from elsewhere.
 * Every request counts, successful or not. Limits are identical for registered and unknown
 * emails, so a 429 says nothing about whether an account exists.
 */

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;

function byIp(req: Request): string {
  return clientIp(req);
}

function byIpAndEmail(req: Request, res: Response): string | null {
  const email = validatedEmail(res);
  return email === null ? null : `${clientIp(req)}|${email}`;
}

/** The registration token is a secret: only its hash is kept in the limiter's memory. */
function byIpAndRegistrationToken(req: Request, res: Response): string | null {
  const token = validatedBodyField(res, "registrationToken");
  return token === null ? null : `${clientIp(req)}|${hashToken(token)}`;
}

// login, verify, reset-password: guessing endpoints (passwords and codes)
export const loginIpLimit = rateLimit({
  name: "login:ip", windowMs: 15 * MINUTE_MS, max: 50, key: byIp,
});
export const loginEmailLimit = rateLimit({
  name: "login:ip+email", windowMs: 15 * MINUTE_MS, max: 10, key: byIpAndEmail,
});

export const verifyIpLimit = rateLimit({
  name: "verify:ip", windowMs: 15 * MINUTE_MS, max: 50, key: byIp,
});
export const verifyTokenLimit = rateLimit({
  name: "verify:ip+token", windowMs: 15 * MINUTE_MS, max: 10, key: byIpAndRegistrationToken,
});

export const resetPasswordIpLimit = rateLimit({
  name: "reset-password:ip", windowMs: 15 * MINUTE_MS, max: 50, key: byIp,
});
export const resetPasswordEmailLimit = rateLimit({
  name: "reset-password:ip+email", windowMs: 15 * MINUTE_MS, max: 10, key: byIpAndEmail,
});

// resend-verification, forgot-password: send email (the 60 s per-code cooldown in the
// repository also applies)
export const resendVerificationIpLimit = rateLimit({
  name: "resend-verification:ip", windowMs: HOUR_MS, max: 20, key: byIp,
});
export const resendVerificationTokenLimit = rateLimit({
  name: "resend-verification:ip+token", windowMs: HOUR_MS, max: 5, key: byIpAndRegistrationToken,
});

export const forgotPasswordIpLimit = rateLimit({
  name: "forgot-password:ip", windowMs: HOUR_MS, max: 20, key: byIp,
});
export const forgotPasswordEmailLimit = rateLimit({
  name: "forgot-password:ip+email", windowMs: HOUR_MS, max: 5, key: byIpAndEmail,
});

// register: starts sign-ups and sends email (the 60 s per-email cooldown also applies)
export const registerIpLimit = rateLimit({
  name: "register:ip", windowMs: HOUR_MS, max: 5, key: byIp,
});

// change-password: authenticated, so keyed on the user (after authenticate)
export const changePasswordUserLimit = rateLimit({
  name: "change-password:user",
  windowMs: 15 * MINUTE_MS,
  max: 10,
  key: (req) => (req.user ? `user|${req.user.id}` : null),
});
