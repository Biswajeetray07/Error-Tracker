// Contains pure Zod schemas and inferred TypeScript types.
// Zero database queries, business logic, or hashing.

import { z } from "zod";

/** SEC-05: bcrypt uses only the first 72 UTF-8 bytes of a password. */
export const MAX_PASSWORD_BYTES = 72;

export const PASSWORD_TOO_LONG_MESSAGE =
  "Password cannot exceed 72 bytes (fewer characters if it contains non-ASCII characters)";

/**
 * Rule for every password being SET (registration, reset, change): at least 8 characters and
 * at most 72 UTF-8 bytes, so bcrypt never silently ignores part of it (SEC-05).
 * Not used for passwords being VERIFIED (login, current password): accounts created before
 * this limit may have longer passwords and must still be able to sign in.
 */
function newPasswordSchema(minLengthMessage: string) {
  return z
    .string()
    .min(8, minLengthMessage)
    .refine(
      (value) => Buffer.byteLength(value, "utf8") <= MAX_PASSWORD_BYTES,
      PASSWORD_TOO_LONG_MESSAGE,
    );
}

export const registerSchema = z.object({
  email: z
    .string()
    .trim()
    .toLowerCase()
    .email("Please provide a valid email address"),
  password: newPasswordSchema("Password must be at least 8 characters long"),
  name: z
    .string()
    .trim()
    .min(2, "Name must be at least 2 characters long")
    .max(50, "Name cannot exceed 50 characters")
    .optional(),
});

export type RegisterInput = z.infer<typeof registerSchema>;

/**
 * The token returned by POST /register: 32 random bytes, base64url without padding
 * (always 43 characters). Not trimmed or case-folded: it must match exactly.
 */
const registrationTokenSchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{43}$/, "Invalid registration token");

export const resendVerificationSchema = z.object({
  registrationToken: registrationTokenSchema,
});

export type ResendVerificationInput = z.infer<typeof resendVerificationSchema>;

export const verifyEmailSchema = z.object({
  registrationToken: registrationTokenSchema,

  otp: z
    .string()
    .trim()
    .regex(/^\d{6}$/, "OTP must be a 6-digit number"),
});

export type VerifyEmailInput = z.infer<typeof verifyEmailSchema>;

export const loginSchema = z.object({
  email: z
    .string()
    .trim()
    .toLowerCase()
    .email("Please provide a valid email address"),
  password: z
    .string()
    .min(1, "Password is required"),
});

export type LoginInput = z.infer<typeof loginSchema>;

export const forgotPasswordSchema = z.object({
  email: z
    .string()
    .trim()
    .toLowerCase()
    .email("Please provide a valid email address"),
});

export type ForgotPasswordInput = z.infer<typeof forgotPasswordSchema>;

export const resetPasswordSchema = z.object({
  email: z
    .string()
    .trim()
    .toLowerCase()
    .email("Please provide a valid email address"),
  otp: z
    .string()
    .trim()
    .regex(/^\d{6}$/, "OTP must be a 6-digit number"),
  newPassword: newPasswordSchema("Password must be at least 8 characters long"),
});

export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>;

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, "Current password is required"),
  newPassword: newPasswordSchema("New password must be at least 8 characters long"),
});

export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;

