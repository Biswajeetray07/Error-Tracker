import crypto from "node:crypto";
import { authConfig } from "../config.js";

/** What an OTP is for. Bound into its hash so a code from one flow never matches the other. */
export type OtpPurpose = "email-verification" | "password-reset";

/** A cryptographically secure 6-digit code (100000 - 999999). */
export function generateOTP(): string {
  return crypto.randomInt(100000, 1000000).toString();
}

/**
 * SEC-10: keyed hash of a code for the database: HMAC-SHA-256 over "<purpose>:<otp>" with a
 * server-side secret, as 64 lowercase hex characters. Without the secret, a leaked hash cannot
 * be reversed by trying all 900,000 codes (plain SHA-256 could).
 */
export function hashOTP(otp: string, purpose: OtpPurpose): string {
  return crypto.createHmac("sha256", authConfig.otpSecret).update(`${purpose}:${otp}`).digest("hex");
}

const HEX_SHA256_DIGEST = /^[0-9a-f]{64}$/;

/** Constant-time comparison of two hex digests. A malformed stored value returns false (never throws). */
function digestsEqual(computedHex: string, storedHex: unknown): boolean {
  if (typeof storedHex !== "string" || !HEX_SHA256_DIGEST.test(storedHex)) {
    return false;
  }
  const computed = Buffer.from(computedHex, "hex");
  const stored = Buffer.from(storedHex, "hex");
  return computed.length === stored.length && crypto.timingSafeEqual(computed, stored);
}

/** True when `otp` is the code behind `storedHash` for this purpose (constant-time). */
export function otpMatches(otp: string, storedHash: string, purpose: OtpPurpose): boolean {
  return digestsEqual(hashOTP(otp, purpose), storedHash);
}
