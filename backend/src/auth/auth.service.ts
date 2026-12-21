import { randomBytes } from "node:crypto";
import { authRepository, type OtpIssueResult, type OtpUnavailableReason } from "./auth.repository.js";
import { OTP_RESEND_COOLDOWN_MS, REGISTRATION_CODE_TTL_MS } from "./auth.constants.js";
import { emailService } from "./email.js";
import { ConflictError, BadRequestError, UnauthorizedError, ForbiddenError, NotFoundError, TooManyRequestsError} from "./errors.js";
import { hashPassword, comparePassword, comparePasswordForMissingUser } from "./password.js";
import { generateOTP, hashOTP, otpMatches } from "./otp.js";
import { signAccessToken, signRefreshToken, verifyRefreshToken, hashToken, getTokenExpiresAt,} from "./tokens.js";
import type { RegisterInput, ResendVerificationInput, VerifyEmailInput, LoginInput, ForgotPasswordInput, ResetPasswordInput, ChangePasswordInput,} from "./auth.validator.js";
import { toRegisterResponseDTO, toResendVerificationResponseDTO, toAuthMessageDTO, toLoginResult, toRefreshSessionResult, type RegisterResponseDTO, type ResendVerificationResponseDTO, type AuthMessageDTO, type LoginResult, type RefreshSessionResult,} from "./auth.dto.js";
import { logger } from "./logger.js";

type EmailOperation = "VERIFICATION_OTP" | "PASSWORD_RESET_OTP";

/** Who an email was for, in logs: an account, or a sign-up that has no account yet. */
type EmailLogSubject = { userId: string } | { registrationId: string };

type SessionMeta = { userAgent?: string | null; ipAddress?: string | null };

/**
 * Starts a post-commit email send WITHOUT awaiting it (best effort): the committed
 * operation's response never waits for, or fails because of, SMTP. Also keeps response
 * timing independent of whether an email was sent (anti-enumeration).
 * Only delivery errors are caught here; callers must invoke this after their DB work.
 * Logs safe fields only: never the recipient, OTP, message body, or SMTP response text.
 */
function sendEmailInBackground(
  operation: EmailOperation,
  subject: EmailLogSubject,
  send: () => Promise<void>,
): void {
  const logFailure = (err: unknown) => {
    const e = (err ?? {}) as { name?: unknown; code?: unknown; responseCode?: unknown; command?: unknown };
    logger.error(
      {
        operation,
        ...subject,
        error: { name: e.name, code: e.code, responseCode: e.responseCode, command: e.command },
      },
      "Email delivery failed after a committed operation",
    );
  };

  try {
    Promise.resolve(send()).catch(logFailure);
  } catch (err) {
    logFailure(err);
  }
}

/**
 * True only when the database now holds a code the user has not been sent yet: a fresh
 * record (ISSUED) or a rotated one (ROTATED). LOCKED and COOLDOWN (SEC-01) changed nothing.
 */
function shouldEmailIssuedOtp(issued: OtpIssueResult): boolean {
  return issued.status === "ISSUED" || issued.status === "ROTATED";
}

/**
 * 401 raised by refreshSession. `invalidatesCookie` is true only when the presented
 * refresh token can never succeed again, so the client's cookie should be cleared.
 * Concurrency losers keep the cookie: the winning response carries the rotated one.
 */
export class RefreshSessionError extends UnauthorizedError {
  public readonly invalidatesCookie: boolean;

  constructor(message: string, invalidatesCookie: boolean) {
    super(message);
    this.invalidatesCookie = invalidatesCookie;
  }
}

const OTP_UNAVAILABLE_MESSAGES: Record<OtpUnavailableReason, string> = {
  NOT_FOUND: "Invalid or expired verification code",
  CONSUMED: "Verification code has already been used or is invalid.",
  EXHAUSTED:
    "Too many failed attempts. Please wait a few minutes, then request a new verification code.",
  EXPIRED: "Verification code has expired. Please request a new one.",
};

/** 404 for a registration token with no live sign-up behind it (unknown, expired, or finished). */
export const SIGN_UP_EXPIRED_MESSAGE =
  "This sign-up has expired or was already completed. Please register again.";

export const ACCOUNT_EXISTS_MESSAGE = "An account with this email already exists";

/** 403 on login for an account created before sign-ups required a verified email. */
/** 403 on login, 401 on refresh, for an account an admin disabled. */
export const ACCOUNT_DISABLED_MESSAGE = "This account has been disabled. Contact the administrator.";

export const UNVERIFIED_LOGIN_MESSAGE =
  "Please finish signing up: register again with this email to get a new verification code.";

/** Whole seconds until `at` (never negative), for client countdowns. */
function secondsUntil(at: Date): number {
  return Math.max(0, Math.ceil((at.getTime() - Date.now()) / 1000));
}

const RESEND_COOLDOWN_SECONDS = OTP_RESEND_COOLDOWN_MS / 1000;

export class AuthService {
  /**
   * Registration: starts a PENDING sign-up. No account exists until the emailed code is
   * verified, so an abandoned or refreshed sign-up never blocks the email address.
   * - A verified account already uses the email: 409.
   * - A code went to this email less than a minute ago (any sign-up for it): 429 + Retry-After.
   * - Otherwise stores the sign-up under the hash of a new random registration token, emails
   *   the code, and returns the token (201). The token, not the email, identifies the sign-up
   *   in /verify and /resend-verification, so nobody else can finish or hijack it.
   */
  async register(input: RegisterInput): Promise<RegisterResponseDTO> {
    // Cheap early exit before the bcrypt work; the repository re-checks under the email lock.
    const existingUser = await authRepository.findUserByEmail(input.email);
    if (existingUser?.isEmailVerified) {
      throw new ConflictError(ACCOUNT_EXISTS_MESSAGE);
    }

    const passwordHash = await hashPassword(input.password);
    const registrationToken = randomBytes(32).toString("base64url");
    const otp = generateOTP();

    const result = await authRepository.createPendingRegistration({
      email: input.email,
      passwordHash,
      name: input.name,
      tokenHash: hashToken(registrationToken),
      otpHash: hashOTP(otp, "email-verification"),
    });

    if (result.status === "ACCOUNT_EXISTS") {
      throw new ConflictError(ACCOUNT_EXISTS_MESSAGE);
    }
    if (result.status === "COOLDOWN") {
      throw new TooManyRequestsError(
        result.retryAfterMs / 1000,
        "A verification code was just sent to this email. Please wait a moment before trying again.",
      );
    }

    const { registration } = result;

    // Send strictly AFTER the commit (Rule #15); best effort, not awaited. If it is not
    // delivered, the user asks for a new code with the token.
    sendEmailInBackground("VERIFICATION_OTP", { registrationId: registration.id }, () =>
      emailService.sendVerificationOTP(
        registration.email,
        registration.name || "there",
        otp,
      ),
    );

    return toRegisterResponseDTO({
      registrationToken,
      email: registration.email,
      codeExpiresInSeconds: REGISTRATION_CODE_TTL_MS / 1000,
      resendAvailableInSeconds: RESEND_COOLDOWN_SECONDS,
    });
  }

  /**
   * Resend code: emails a new code for the sign-up behind the registration token.
   * - No live sign-up (unknown, expired, finished): 404, the client goes back to register.
   * - Attempts used up on the still-active code: 429 until it expires.
   * - Last code sent less than a minute ago: 429 + Retry-After.
   * Resending keeps the attempt count while the old code is still active (no fresh guesses).
   */
  async resendVerification(
    input: ResendVerificationInput,
  ): Promise<ResendVerificationResponseDTO> {
    const otp = generateOTP();
    const result = await authRepository.rotatePendingRegistrationCode(
      hashToken(input.registrationToken),
      hashOTP(otp, "email-verification"),
    );

    switch (result.status) {
      case "NOT_FOUND":
        throw new NotFoundError(SIGN_UP_EXPIRED_MESSAGE);
      case "LOCKED":
        throw new TooManyRequestsError(
          result.retryAfterMs / 1000,
          "Too many failed attempts. You can request a new code when the current one expires.",
        );
      case "COOLDOWN":
        throw new TooManyRequestsError(
          result.retryAfterMs / 1000,
          "A code was just sent. Please wait a moment before requesting another.",
        );
    }

    const { registration, codeExpiresAt } = result;

    // Post-commit, best effort (Rule #15)
    sendEmailInBackground("VERIFICATION_OTP", { registrationId: registration.id }, () =>
      emailService.sendVerificationOTP(
        registration.email,
        registration.name || "there",
        otp,
      ),
    );

    return toResendVerificationResponseDTO({
      codeExpiresInSeconds: secondsUntil(codeExpiresAt),
      resendAvailableInSeconds: RESEND_COOLDOWN_SECONDS,
    });
  }

  /**
   * Verify code: checks the code for the sign-up behind the registration token, creates the
   * verified account, and signs the user in (same result as login).
   * - No live sign-up: 404.
   * - Code expired, attempts used up, or wrong: 400 (each attempt counts, 5 per code).
   * - A verified account for the email appeared meanwhile (another sign-up won): 409.
   */
  async verifyEmail(input: VerifyEmailInput, meta?: SessionMeta): Promise<LoginResult> {
    const registration = await authRepository.findPendingRegistrationByTokenHash(
      hashToken(input.registrationToken),
    );
    if (!registration || registration.expiresAt <= new Date()) {
      throw new NotFoundError(SIGN_UP_EXPIRED_MESSAGE);
    }

    // Atomically reserve one attempt BEFORE checking the code, so concurrent submissions
    // can never exceed maxAttempts in total.
    const claim = await authRepository.claimPendingRegistrationAttempt(registration.id);
    if (claim.status === "NOT_FOUND") {
      throw new NotFoundError(SIGN_UP_EXPIRED_MESSAGE);
    }
    if (claim.status !== "CLAIMED") {
      throw new BadRequestError(OTP_UNAVAILABLE_MESSAGES[claim.status]);
    }

    // The reserved attempt stays counted when the code does not match.
    // SEC-10: keyed HMAC, constant-time comparison.
    if (!otpMatches(input.otp, registration.otpHash, "email-verification")) {
      throw new BadRequestError("Invalid verification code");
    }

    // Consumes the sign-up only if it still holds the code just matched (a concurrent resend
    // or completion makes this fail) and creates the account, in one transaction.
    const completed = await authRepository.completePendingRegistration(
      registration.id,
      registration.otpHash,
    );

    if (completed.status === "CODE_UNAVAILABLE") {
      throw new BadRequestError(OTP_UNAVAILABLE_MESSAGES.CONSUMED);
    }
    if (completed.status === "ACCOUNT_EXISTS") {
      throw new ConflictError(`${ACCOUNT_EXISTS_MESSAGE}. Please log in.`);
    }

    return this.startSession(completed.user, meta);
  }

  /**
   * User Login Workflow
   */
  async login(
    input: LoginInput,
    meta?: SessionMeta,
  ): Promise<LoginResult> {
    const user = await authRepository.findUserByEmail(input.email);
    if (!user) {
      // SEC-06: do the same bcrypt work as a wrong password so timing does not reveal
      // whether the account exists; the response is the same generic 401.
      await comparePasswordForMissingUser(input.password);
      throw new UnauthorizedError("Invalid email or password");
    }

    const isPasswordValid = await comparePassword(
      input.password,
      user.passwordHash,
    );
    if (!isPasswordValid) {
      throw new UnauthorizedError("Invalid email or password");
    }

    if (!user.isEmailVerified) {
      // Only accounts created before sign-ups required verification can be here; registering
      // again with this email and verifying upgrades this same account.
      throw new ForbiddenError(UNVERIFIED_LOGIN_MESSAGE);
    }

    // Checked after the password, so the answer never says anything to someone without it
    if (user.disabledAt) {
      throw new ForbiddenError(ACCOUNT_DISABLED_MESSAGE);
    }

    return this.startSession(user, meta);
  }

  /**
   * Creates a session for a verified user: access token, refresh token, and the persisted
   * Session row (login and verify).
   */
  private async startSession(
    user: { id: string; email: string; name: string | null; tokenVersion: number },
    meta?: SessionMeta,
  ): Promise<LoginResult> {
    const accessToken = signAccessToken({ userId: user.id, tv: user.tokenVersion });
    const refreshToken = signRefreshToken({ userId: user.id });
    const tokenHash = hashToken(refreshToken);

    // Session lifetime is the refresh JWT's own exp (configured JWT_REFRESH_EXPIRES_IN)
    const expiresAt = getTokenExpiresAt(refreshToken);

    await authRepository.createSession({
      userId: user.id,
      tokenHash,
      userAgent: meta?.userAgent,
      ipAddress: meta?.ipAddress,
      expiresAt,
    });

    return toLoginResult(accessToken, refreshToken, user, expiresAt);
  }

  /**
   * Refresh Session Workflow (with Concurrency-Safe Rotation & Reuse Detection)
   * 1. Validates JWT signature of incoming refresh token
   * 2. Computes SHA-256 tokenHash to lookup Session
   * 3. Detects reuse (revokedAt != null) -> revokes ALL sessions for user
   * 4. Checks session expiration
   * 5. Atomically revokes old session (only if revokedAt is null) and generates new session
   * 6. Returns new accessToken and rotated refreshToken
   */
  async refreshSession(
    refreshToken: string,
    meta?: SessionMeta,
  ): Promise<RefreshSessionResult> {
    if (!refreshToken) {
      throw new RefreshSessionError("Refresh token is required", false);
    }

    // 1. Verify JWT signature & expiration
    try {
      verifyRefreshToken(refreshToken);
    } catch {
      throw new RefreshSessionError("Invalid or expired refresh token", true);
    }

    // 2. Hash token to lookup session in DB
    const tokenHash = hashToken(refreshToken);
    const session = await authRepository.findSessionByTokenHash(tokenHash);

    if (!session) {
      throw new RefreshSessionError("Invalid refresh token", true);
    }

    if (session.revokedAt !== null) {
      const GRACE_PERIOD_MS = 15 * 1000; // 15 seconds grace window for concurrent/tab requests
      const elapsedSinceRevocation =
        Date.now() - new Date(session.revokedAt).getTime();

      if (elapsedSinceRevocation > GRACE_PERIOD_MS) {
        // Outside grace window: true token replay / theft attempt!
        await authRepository.revokeAllUserSessions(session.userId);
        throw new RefreshSessionError(
          "Security alert: Refresh token reuse detected. All sessions have been terminated. Please log in again.",
          true,
        );
      }

      // Inside grace window: this token was just rotated moments ago by a concurrent request.
      // Reject this specific request without destroying the user's entire account sessions,
      // and without clearing the cookie the winning request just rotated.
      throw new RefreshSessionError(
        "Session was already refreshed from another request. Please continue using the active session.",
        false,
      );
    }

    // 4. Expiration check
    if (new Date() >= session.expiresAt) {
      throw new RefreshSessionError("Session has expired. Please log in again.", true);
    }

    // 5. User existence check
    if (!session.user || !session.user.isEmailVerified) {
      throw new RefreshSessionError("User not found or unverified", true);
    }
    if (session.user.disabledAt) {
      throw new RefreshSessionError(ACCOUNT_DISABLED_MESSAGE, true);
    }

    // 6. Generate new rotated tokens
    const newAccessToken = signAccessToken({
      userId: session.userId,
      tv: session.user.tokenVersion,
    });
    const newRefreshToken = signRefreshToken({ userId: session.userId });
    const newTokenHash = hashToken(newRefreshToken);
    const newExpiresAt = getTokenExpiresAt(newRefreshToken);

    // 7. Concurrency-Safe Rotation:
    // Atomically claims the session (sets revokedAt = now WHERE revokedAt IS NULL)
    // If two requests arrive at the exact same millisecond, only ONE succeeds.
    const rotatedSession = await authRepository.rotateSession(session.id, {
      userId: session.userId,
      tokenHash: newTokenHash,
      userAgent: meta?.userAgent,
      ipAddress: meta?.ipAddress,
      expiresAt: newExpiresAt,
    });

    if (!rotatedSession) {
      // Another concurrent request already claimed/rotated this token; its response
      // carries the rotated cookie, so this one must not clear it.
      throw new RefreshSessionError(
        "Session was already refreshed concurrently. Please retry with the latest token.",
        false,
      );
    }

    return toRefreshSessionResult(newAccessToken, newRefreshToken, newExpiresAt);
  }

  /**
   * User Logout Workflow
   * Revokes the current session in the database if a refresh token is provided.
   * Idempotent: always succeeds even if the token is missing or already revoked.
   */
  async logout(refreshToken?: string): Promise<AuthMessageDTO> {
    if (!refreshToken) {
      return toAuthMessageDTO("Logged out successfully");
    }

    const tokenHash = hashToken(refreshToken);
    await authRepository.revokeSessionByTokenHash(tokenHash);

    return toAuthMessageDTO("Logged out successfully");
  }

  /**
   * Forgot Password Workflow
   * 1. Looks up user by email.
   * 2. If user doesn't exist: returns generic success message (anti-enumeration).
   * 3. If user exists:
   *    - Generates a 6-digit OTP and hashes it (HMAC-SHA-256, SEC-10).
   *    - Sets a 10-minute expiry.
   *    - Atomically invalidates old reset OTPs and saves the new one.
   *    - Sends the password reset email post-commit.
   * 4. Returns the exact same generic message.
   */
  async forgotPassword(input: ForgotPasswordInput): Promise<AuthMessageDTO> {
    const user = await authRepository.findUserByEmail(input.email);

    const genericResponse = toAuthMessageDTO(
      "If an account exists with this email, we have sent password reset instructions.",
    );

    // If user does not exist, return generic message without sending email
    if (!user) {
      return genericResponse;
    }

    const otp = generateOTP();
    const otpHash = hashOTP(otp, "password-reset");
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000); // 10 minutes

    // 1. Issue without resetting an active attempt budget (rotates, or refuses while locked or
    //    within the SEC-01 resend cooldown)
    const issued = await authRepository.issuePasswordResetOtp(user.id, {
      otpHash,
      expiresAt,
    });

    // 2. Send email strictly AFTER database transaction commits (Rule #15); only when a code
    //    was issued or rotated (nothing while locked or cooling down).
    //    Best effort, not awaited: registered and unknown emails get the same response, same speed.
    if (shouldEmailIssuedOtp(issued)) {
      sendEmailInBackground("PASSWORD_RESET_OTP", { userId: user.id }, () =>
        emailService.sendPasswordResetOTP(user.email, user.name || "there", otp),
      );
    }

    return genericResponse;
  }

  /**
   * Reset Password Workflow
   */
  async resetPassword(input: ResetPasswordInput): Promise<AuthMessageDTO> {
    // 1. Find user along with their latest active reset record
    const user = await authRepository.findUserWithLatestPasswordReset(
      input.email,
    );

    if (!user) {
      throw new BadRequestError("Invalid or expired verification code");
    }

    const resetRecord = user.passwordResets[0];
    if (!resetRecord) {
      throw new BadRequestError(OTP_UNAVAILABLE_MESSAGES.NOT_FOUND);
    }

    // 2. Atomically reserve one attempt BEFORE checking the code.
    //    Rejects exhausted, expired, or consumed codes; concurrent submissions
    //    can never exceed maxAttempts in total.
    const claim = await authRepository.claimPasswordResetAttempt(resetRecord.id);
    if (claim.status !== "CLAIMED") {
      throw new BadRequestError(OTP_UNAVAILABLE_MESSAGES[claim.status]);
    }

    // 3. Verify OTP hash (the reserved attempt stays counted when it does not match).
    //    SEC-10: keyed HMAC, constant-time comparison.
    if (!otpMatches(input.otp, resetRecord.otpHash, "password-reset")) {
      throw new BadRequestError("Invalid verification code");
    }

    // 4. Hash the new password
    const newPasswordHash = await hashPassword(input.newPassword);

    // 5. Atomically consume OTP (only if still this code) + update password + revoke all sessions.
    //    The stored hash that was just matched is passed, so a concurrent rotation makes this fail.
    const success = await authRepository.completePasswordReset(
      user.id,
      resetRecord.id,
      resetRecord.otpHash,
      newPasswordHash,
    );

    if (!success) {
      throw new BadRequestError(OTP_UNAVAILABLE_MESSAGES.CONSUMED);
    }

    return toAuthMessageDTO(
      "Password reset successfully. Please log in again.",
    );
  }

  /**
   * Change Password Workflow
   * 1. Fetches current password hash.
   * 2. Verifies current password with comparePassword().
   * 3. Ensures new password differs from current password.
   * 4. Hashes new password with hashPassword().
   * 5. Atomically updates passwordHash and revokes all active sessions.
   * 6. Returns success message.
   */
  async changePassword(
    userId: string,
    input: ChangePasswordInput,
  ): Promise<AuthMessageDTO> {
    // 1. Retrieve user's current passwordHash
    const user = await authRepository.findUserPasswordHashById(userId);
    if (!user) {
      throw new NotFoundError("User not found");
    }

    // 2. Verify current password
    const isCurrentValid = await comparePassword(
      input.currentPassword,
      user.passwordHash,
    );
    if (!isCurrentValid) {
      throw new BadRequestError("Current password is incorrect");
    }

    // 3. Ensure new password differs from current
    if (input.currentPassword === input.newPassword) {
      throw new BadRequestError(
        "New password must be different from current password",
      );
    }

    // 4. Hash new password
    const newPasswordHash = await hashPassword(input.newPassword);

    // 5. Atomically update password, revoke all sessions, invalidate access tokens
    await authRepository.updatePasswordAndRevokeSessions(
      userId,
      newPasswordHash,
    );

    return toAuthMessageDTO(
      "Password changed successfully. Please log in again with your new password.",
    );
  }
}

export const authService = new AuthService();
