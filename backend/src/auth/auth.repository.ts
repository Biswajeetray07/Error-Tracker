import { isAdminEmail } from "../config.js";
import mongoose, { type ClientSession } from "mongoose";
import {
  AuthLockModel,
  AuthSessionModel,
  PasswordResetModel,
  PendingRegistrationModel,
  UserModel,
} from "../models/index.js";
import { OTP_RESEND_COOLDOWN_MS, REGISTRATION_CODE_TTL_MS, REGISTRATION_TTL_MS } from "./auth.constants.js";

// All database work of the auth module (MongoDB + Mongoose). The service decides; this file
// makes each decision's writes atomic: conditional updates for counters, transactions for
// multi-document changes, and lock documents where two requests must not run side by side.

export type OtpUnavailableReason = "NOT_FOUND" | "CONSUMED" | "EXHAUSTED" | "EXPIRED";

/**
 * Outcome of atomically reserving one OTP attempt.
 * CLAIMED means this submission holds one of the record's remaining attempts.
 */
export type OtpAttemptClaimResult = { status: "CLAIMED" } | { status: OtpUnavailableReason };

/**
 * Outcome of issuing an OTP.
 * - ISSUED: a fresh record with a full attempt budget was created.
 * - ROTATED: the active record received a new code; its attempt count was preserved.
 * - LOCKED: the active record has exhausted its attempts; no new code until it expires.
 * - COOLDOWN: the active code was emailed less than OTP_RESEND_COOLDOWN_MS ago; nothing
 *   changes and nothing should be sent (SEC-01: stops inbox flooding).
 */
export type OtpIssueResult = { status: "ISSUED" | "ROTATED" | "LOCKED" | "COOLDOWN" };

/** The sign-up data the service needs after a pending-registration write. */
export interface PendingRegistrationContact {
  id: string;
  email: string;
  name: string | null;
}

export type CreatePendingRegistrationResult =
  | { status: "CREATED"; registration: PendingRegistrationContact }
  /** A verified account already uses this email. */
  | { status: "ACCOUNT_EXISTS" }
  /** A code went to this email less than OTP_RESEND_COOLDOWN_MS ago (any sign-up for it). */
  | { status: "COOLDOWN"; retryAfterMs: number };

export type RotateRegistrationCodeResult =
  /** A new code is stored (attempts kept while the old code was still active). */
  | { status: "ROTATED"; registration: PendingRegistrationContact; codeExpiresAt: Date }
  /** No live sign-up for this token (never existed, expired, or already completed). */
  | { status: "NOT_FOUND" }
  /** The active code used up its attempts; a new one only after it expires. */
  | { status: "LOCKED"; retryAfterMs: number }
  /** The current code was emailed less than OTP_RESEND_COOLDOWN_MS ago. */
  | { status: "COOLDOWN"; retryAfterMs: number };

export interface SignedInUser {
  id: string;
  email: string;
  name: string | null;
  tokenVersion: number;
}

export type CompleteRegistrationResult =
  | { status: "COMPLETED"; user: SignedInUser }
  /** The sign-up or its code changed since it was checked (completed, rotated, expired). */
  | { status: "CODE_UNAVAILABLE" }
  /** Another sign-up for this email finished first; this one was discarded. */
  | { status: "ACCOUNT_EXISTS" };

export interface PendingRegistrationRecord {
  id: string;
  email: string;
  name: string | null;
  otpHash: string;
  codeExpiresAt: Date;
  attempts: number;
  maxAttempts: number;
  sentAt: Date;
  expiresAt: Date;
}

export interface UserRecord extends SignedInUser {
  passwordHash: string;
  isEmailVerified: boolean;
  /** Set when an admin disabled the account */
  disabledAt?: Date | null;
}

export interface SessionRecord {
  id: string;
  userId: string;
  expiresAt: Date;
  revokedAt: Date | null;
  /** null when the account no longer exists */
  user: { id: string; isEmailVerified: boolean; tokenVersion: number; disabledAt?: Date | null } | null;
}

export interface SessionData {
  userId: string;
  tokenHash: string;
  userAgent?: string | null;
  ipAddress?: string | null;
  expiresAt: Date;
}

export interface PasswordResetRecord {
  id: string;
  otpHash: string;
  expiresAt: Date;
  attempts: number;
  maxAttempts: number;
  consumedAt: Date | null;
}

/** The fields authenticate() needs (tokenVersion is never put on req.user) */
export interface AuthUserRecord {
  id: string;
  email: string;
  name: string | null;
  isEmailVerified: boolean;
  createdAt: Date;
  tokenVersion: number;
  role: "user" | "admin";
  disabledAt: Date | null;
}

const isObjectId = (id: string) => mongoose.isValidObjectId(id) && /^[0-9a-f]{24}$/i.test(id);

/** Runs `work` in one MongoDB transaction (retried by the driver on a write conflict) */
function inTransaction<T>(work: (session: ClientSession) => Promise<T>): Promise<T> {
  return mongoose.connection.transaction(work);
}

/**
 * Serializes every transaction holding the same key (MongoDB has no SELECT ... FOR UPDATE or
 * advisory locks). Must be the transaction's FIRST write: two transactions writing this document
 * conflict, the later one is aborted and retried from the start, after the first committed, so it
 * sees that one's writes. The document is created outside the transaction (an upsert there
 * could fail with a duplicate key instead of a retryable conflict).
 */
async function lockKey(key: string, session: ClientSession): Promise<void> {
  await AuthLockModel.updateOne({ _id: key }, { $setOnInsert: { at: new Date() } }, { upsert: true });
  await AuthLockModel.updateOne({ _id: key }, { $set: { at: new Date() } }, { session });
}

/** Serializes every registration write for one email (create, complete) */
const registrationLock = (email: string) => `registration:${email}`;

/**
 * Decides what happens to an active (unconsumed, unexpired) code on reissue, before any write:
 * LOCKED when its attempts are used up, COOLDOWN when it was sent too recently, otherwise null
 * (rotate it). Callers hold the per-user lock, so issuance cannot race itself; attempt claims do
 * not take that lock, so the rotation stays conditional too.
 */
function classifyActiveOtpForReissue(
  active: { attempts: number; maxAttempts: number; sentAt: Date },
  now: Date,
): "LOCKED" | "COOLDOWN" | null {
  if (active.attempts >= active.maxAttempts) return "LOCKED";
  if (now.getTime() - active.sentAt.getTime() < OTP_RESEND_COOLDOWN_MS) return "COOLDOWN";
  return null;
}

function classifyUnavailableOtp(
  record: { consumedAt: Date | null; attempts: number; maxAttempts: number; expiresAt: Date } | null,
  now: Date,
): OtpUnavailableReason {
  if (!record) return "NOT_FOUND";
  if (record.consumedAt !== null) return "CONSUMED";
  if (record.attempts >= record.maxAttempts) return "EXHAUSTED";
  if (record.expiresAt <= now) return "EXPIRED";
  // The conditional update matched nothing, yet the record now looks claimable: its state
  // changed underneath us. Refuse (generic) rather than grant an unaccounted attempt.
  return "NOT_FOUND";
}

/** attempts < maxAttempts, as a query condition */
const HAS_ATTEMPTS_LEFT = { $expr: { $lt: ["$attempts", "$maxAttempts"] } };

const isDuplicateKey = (error: unknown) => (error as { code?: unknown } | null)?.code === 11000;

function toSignedInUser(user: { _id: unknown; email: string; name?: string | null; tokenVersion?: number | null }): SignedInUser {
  return { id: String(user._id), email: user.email, name: user.name ?? null, tokenVersion: user.tokenVersion ?? 0 };
}

export class AuthRepository {
  /** A user by email (lower-case), with the password hash */
  async findUserByEmail(email: string): Promise<UserRecord | null> {
    const user = await UserModel.findOne({ email }).select("+passwordHash").lean();
    if (!user) return null;
    return {
      ...toSignedInUser(user),
      passwordHash: user.passwordHash,
      isEmailVerified: user.isEmailVerified ?? false,
      disabledAt: user.disabledAt ?? null,
    };
  }

  /** The signed-in user for authenticate(); null for an unknown or malformed id */
  async findUserForAuth(userId: string): Promise<AuthUserRecord | null> {
    if (!isObjectId(userId)) return null;
    const user = await UserModel.findById(userId).lean();
    if (!user) return null;
    return {
      id: String(user._id),
      email: user.email,
      name: user.name ?? null,
      isEmailVerified: user.isEmailVerified ?? false,
      createdAt: user.createdAt,
      tokenVersion: user.tokenVersion ?? 0,
      role: isAdminEmail(user.email) ? "admin" : "user",
      disabledAt: user.disabledAt ?? null,
    };
  }

  // ─── Pending registrations ─────────────────────────────────────────────────

  /**
   * Starts a sign-up: stores the email, password hash, name and the first code under the
   * browser's token hash. Serialized per email.
   * - A verified account already uses the email: ACCOUNT_EXISTS, nothing stored.
   * - A code was emailed for this email (by any live sign-up) less than OTP_RESEND_COOLDOWN_MS
   *   ago: COOLDOWN, nothing stored (SEC-01: stops inbox flooding).
   * - Otherwise CREATED. An account created before verification existed (unverified user)
   *   does not block a sign-up; completing it upgrades that account.
   */
  async createPendingRegistration(data: {
    email: string;
    passwordHash: string;
    name?: string | undefined;
    tokenHash: string;
    otpHash: string;
  }): Promise<CreatePendingRegistrationResult> {
    return inTransaction(async (session): Promise<CreatePendingRegistrationResult> => {
      await lockKey(registrationLock(data.email), session);
      // Taken after the lock, so a sign-up that waited sees the one before it as "just sent"
      const now = new Date();

      const verified = await UserModel.exists({ email: data.email, isEmailVerified: true }).session(session);
      if (verified) return { status: "ACCOUNT_EXISTS" };

      const lastSent = await PendingRegistrationModel.findOne({ email: data.email, expiresAt: { $gt: now } })
        .sort({ sentAt: -1 })
        .select({ sentAt: 1 })
        .session(session)
        .lean();
      if (lastSent) {
        const elapsed = now.getTime() - lastSent.sentAt.getTime();
        if (elapsed < OTP_RESEND_COOLDOWN_MS) {
          return { status: "COOLDOWN", retryAfterMs: OTP_RESEND_COOLDOWN_MS - elapsed };
        }
      }

      const [registration] = await PendingRegistrationModel.create(
        [
          {
            email: data.email,
            passwordHash: data.passwordHash,
            name: data.name ?? null,
            tokenHash: data.tokenHash,
            otpHash: data.otpHash,
            codeExpiresAt: new Date(now.getTime() + REGISTRATION_CODE_TTL_MS),
            sentAt: now,
            expiresAt: new Date(now.getTime() + REGISTRATION_TTL_MS),
          },
        ],
        { session },
      );

      return {
        status: "CREATED",
        registration: { id: String(registration!._id), email: registration!.email, name: registration!.name ?? null },
      };
    });
  }

  /** The sign-up a browser's token belongs to, live or expired; null when there is none. */
  async findPendingRegistrationByTokenHash(tokenHash: string): Promise<PendingRegistrationRecord | null> {
    const r = await PendingRegistrationModel.findOne({ tokenHash }).lean();
    if (!r) return null;
    return {
      id: String(r._id),
      email: r.email,
      name: r.name ?? null,
      otpHash: r.otpHash,
      codeExpiresAt: r.codeExpiresAt,
      attempts: r.attempts,
      maxAttempts: r.maxAttempts,
      sentAt: r.sentAt,
      expiresAt: r.expiresAt,
    };
  }

  /**
   * Atomically reserves one attempt on a sign-up's current code before it is checked: one
   * conditional update (sign-up and code unexpired, attempts left), so concurrent submissions
   * can never exceed maxAttempts in total.
   * Refusals, in order: NOT_FOUND (sign-up gone or expired), EXPIRED (code expired; a resend
   * gives a new one), EXHAUSTED (attempts used up on a still-active code).
   */
  async claimPendingRegistrationAttempt(id: string): Promise<OtpAttemptClaimResult> {
    if (!isObjectId(id)) return { status: "NOT_FOUND" };
    const now = new Date();

    const claimed = await PendingRegistrationModel.updateOne(
      { _id: id, expiresAt: { $gt: now }, codeExpiresAt: { $gt: now }, ...HAS_ATTEMPTS_LEFT },
      { $inc: { attempts: 1 } },
    );
    if (claimed.modifiedCount === 1) return { status: "CLAIMED" };

    const record = await PendingRegistrationModel.findById(id)
      .select({ expiresAt: 1, codeExpiresAt: 1, attempts: 1, maxAttempts: 1 })
      .lean();
    if (!record || record.expiresAt <= now) return { status: "NOT_FOUND" };
    if (record.codeExpiresAt <= now) return { status: "EXPIRED" };
    if (record.attempts >= record.maxAttempts) return { status: "EXHAUSTED" };
    // Claimable again by now: its state changed underneath us. Refuse rather than grant an
    // unaccounted attempt.
    return { status: "NOT_FOUND" };
  }

  /**
   * "Resend code" for the sign-up behind `tokenHash`, with the same rules as other codes:
   * - still-active code with its attempts used up: LOCKED until it expires;
   * - current code emailed less than OTP_RESEND_COOLDOWN_MS ago: COOLDOWN;
   * - otherwise the code is replaced (ROTATED). Its attempt count is kept while the old code
   *   was still active, so resending never resets the guessing budget; an expired code is
   *   replaced with a full budget.
   * The new code never outlives the sign-up itself. Serialized per sign-up.
   */
  async rotatePendingRegistrationCode(tokenHash: string, otpHash: string): Promise<RotateRegistrationCodeResult> {
    return inTransaction(async (session): Promise<RotateRegistrationCodeResult> => {
      const found = await PendingRegistrationModel.findOne({ tokenHash }).select({ _id: 1 }).session(session).lean();
      if (!found) return { status: "NOT_FOUND" };
      await lockKey(`pending-registration:${String(found._id)}`, session);
      // Taken after the lock, so a resend that waited sees the one before it as "just sent"
      const now = new Date();

      const current = await PendingRegistrationModel.findById(found._id).session(session).lean();
      if (!current || current.expiresAt <= now) return { status: "NOT_FOUND" };

      const codeActive = current.codeExpiresAt > now;
      if (codeActive && current.attempts >= current.maxAttempts) {
        return { status: "LOCKED", retryAfterMs: current.codeExpiresAt.getTime() - now.getTime() };
      }

      const elapsed = now.getTime() - current.sentAt.getTime();
      if (elapsed < OTP_RESEND_COOLDOWN_MS) {
        return { status: "COOLDOWN", retryAfterMs: OTP_RESEND_COOLDOWN_MS - elapsed };
      }

      const codeExpiresAt = new Date(Math.min(now.getTime() + REGISTRATION_CODE_TTL_MS, current.expiresAt.getTime()));

      await PendingRegistrationModel.updateOne(
        { _id: current._id },
        { $set: { otpHash, codeExpiresAt, sentAt: now, ...(codeActive ? {} : { attempts: 0 }) } },
        { session },
      );

      return {
        status: "ROTATED",
        registration: { id: String(current._id), email: current.email, name: current.name ?? null },
        codeExpiresAt,
      };
    });
  }

  /**
   * Finishes a sign-up whose code was just checked, in one transaction serialized per email:
   * 1. Consumes the sign-up, only if it still holds the checked code and neither it nor the
   *    code has expired (a concurrent rotation or completion makes this fail).
   * 2. Creates the verified user, or upgrades a pre-existing unverified user in place (same id,
   *    so its projects stay; its old password-reset codes are invalidated). A verified account
   *    that appeared meanwhile wins: ACCOUNT_EXISTS.
   * 3. Deletes every other sign-up for the email.
   */
  async completePendingRegistration(id: string, otpHash: string): Promise<CompleteRegistrationResult> {
    if (!isObjectId(id)) return { status: "CODE_UNAVAILABLE" };
    try {
      return await inTransaction(async (session): Promise<CompleteRegistrationResult> => {
        const registration = await PendingRegistrationModel.findById(id)
          .select({ email: 1, passwordHash: 1, name: 1 })
          .session(session)
          .lean();
        if (!registration) return { status: "CODE_UNAVAILABLE" };

        await lockKey(registrationLock(registration.email), session);
        const now = new Date();

        const consumed = await PendingRegistrationModel.deleteOne(
          { _id: id, otpHash, codeExpiresAt: { $gt: now }, expiresAt: { $gt: now } },
          { session },
        );
        if (consumed.deletedCount !== 1) return { status: "CODE_UNAVAILABLE" };

        // Every other sign-up for this email ends here, whichever way this one goes.
        await PendingRegistrationModel.deleteMany({ email: registration.email }, { session });

        const existing = await UserModel.findOne({ email: registration.email })
          .select({ isEmailVerified: 1, name: 1 })
          .session(session)
          .lean();
        if (existing?.isEmailVerified) return { status: "ACCOUNT_EXISTS" };

        if (existing) {
          // Account created before sign-ups required verification: upgrade it in place.
          const upgraded = await UserModel.findOneAndUpdate(
            { _id: existing._id, isEmailVerified: { $ne: true } },
            {
              $set: {
                passwordHash: registration.passwordHash,
                name: registration.name ?? existing.name ?? null,
                isEmailVerified: true,
                verifiedAt: now,
              },
              $inc: { tokenVersion: 1 },
            },
            { session, returnDocument: "after" },
          ).lean();
          if (!upgraded) return { status: "ACCOUNT_EXISTS" };

          await PasswordResetModel.updateMany(
            { userId: existing._id, consumedAt: null },
            { $set: { consumedAt: now } },
            { session },
          );
          return { status: "COMPLETED", user: toSignedInUser(upgraded) };
        }

        const [user] = await UserModel.create(
          [
            {
              email: registration.email,
              passwordHash: registration.passwordHash,
              name: registration.name ?? null,
              isEmailVerified: true,
              verifiedAt: now,
            },
          ],
          { session },
        );
        return { status: "COMPLETED", user: toSignedInUser(user!) };
      });
    } catch (error) {
      // Defensive: the email lock already serializes completions, but a unique-email race
      // with any other writer still resolves to "account exists", never a 500.
      if (isDuplicateKey(error)) return { status: "ACCOUNT_EXISTS" };
      throw error;
    }
  }

  // ─── Sessions ──────────────────────────────────────────────────────────────

  /** A new signed-in device: the refresh token's hash and client details */
  async createSession(data: SessionData): Promise<{ id: string }> {
    const created = await AuthSessionModel.create({
      userId: data.userId,
      tokenHash: data.tokenHash,
      userAgent: data.userAgent ?? null,
      ipAddress: data.ipAddress ?? null,
      expiresAt: data.expiresAt,
    });
    return { id: String(created._id) };
  }

  /** A session by its token hash, with its user */
  async findSessionByTokenHash(tokenHash: string): Promise<SessionRecord | null> {
    const session = await AuthSessionModel.findOne({ tokenHash }).lean();
    if (!session) return null;
    const user = await UserModel.findById(session.userId).select({ isEmailVerified: 1, tokenVersion: 1, disabledAt: 1 }).lean();
    return {
      id: String(session._id),
      userId: String(session.userId),
      expiresAt: session.expiresAt,
      revokedAt: session.revokedAt ?? null,
      user: user
        ? {
            id: String(user._id),
            isEmailVerified: user.isEmailVerified ?? false,
            tokenVersion: user.tokenVersion ?? 0,
            disabledAt: user.disabledAt ?? null,
          }
        : null,
    };
  }

  /**
   * Concurrency-safe session rotation: revokes the old session ONLY IF it has not been revoked
   * yet, and creates the new one, in one transaction. Of two requests rotating the same token at
   * once, exactly one succeeds; the other gets null (no duplicate rotation).
   */
  async rotateSession(oldSessionId: string, newSessionData: SessionData): Promise<{ id: string } | null> {
    return inTransaction(async (session): Promise<{ id: string } | null> => {
      const now = new Date();
      const updated = await AuthSessionModel.updateOne(
        { _id: oldSessionId, revokedAt: null },
        { $set: { revokedAt: now } },
        { session },
      );
      if (updated.modifiedCount !== 1) return null;

      const [created] = await AuthSessionModel.create(
        [
          {
            userId: newSessionData.userId,
            tokenHash: newSessionData.tokenHash,
            userAgent: newSessionData.userAgent ?? null,
            ipAddress: newSessionData.ipAddress ?? null,
            expiresAt: newSessionData.expiresAt,
          },
        ],
        { session },
      );
      return created ? { id: String(created._id) } : null;
    });
  }

  /** Revokes every active session of a user and every access token issued so far (reuse detected) */
  async revokeAllUserSessions(userId: string) {
    return inTransaction(async (session) => {
      const revoked = await AuthSessionModel.updateMany(
        { userId, revokedAt: null },
        { $set: { revokedAt: new Date() } },
        { session },
      );
      // Invalidate every access token issued so far, atomically with the revocation
      await UserModel.updateOne({ _id: userId }, { $inc: { tokenVersion: 1 } }, { session });
      return { count: revoked.modifiedCount };
    });
  }

  /** Revokes one session (logout on this device). Idempotent. */
  async revokeSessionByTokenHash(tokenHash: string) {
    const result = await AuthSessionModel.updateOne({ tokenHash, revokedAt: null }, { $set: { revokedAt: new Date() } });
    return { count: result.modifiedCount };
  }

  // ─── Password reset ────────────────────────────────────────────────────────

  /**
   * Issues a password reset code without resetting an active attempt budget. Serialized per
   * user; refused while the active code is exhausted (LOCKED) or was emailed too recently
   * (COOLDOWN), otherwise rotated in place (ROTATED); with no active code, stale codes are
   * invalidated and a fresh record is created (ISSUED).
   */
  async issuePasswordResetOtp(userId: string, data: { otpHash: string; expiresAt: Date }): Promise<OtpIssueResult> {
    return inTransaction(async (session): Promise<OtpIssueResult> => {
      await lockKey(`user:${userId}`, session);
      const now = new Date();

      const active = await PasswordResetModel.findOne({ userId, consumedAt: null, expiresAt: { $gt: now } })
        .sort({ createdAt: -1 })
        .select({ attempts: 1, maxAttempts: 1, sentAt: 1 })
        .session(session)
        .lean();

      if (active) {
        const refused = classifyActiveOtpForReissue(active, now);
        if (refused) return { status: refused };

        const rotated = await PasswordResetModel.updateOne(
          { _id: active._id, consumedAt: null, ...HAS_ATTEMPTS_LEFT },
          { $set: { otpHash: data.otpHash, expiresAt: data.expiresAt, sentAt: now } },
          { session },
        );
        return { status: rotated.modifiedCount === 1 ? "ROTATED" : "LOCKED" };
      }

      await PasswordResetModel.updateMany({ userId, consumedAt: null }, { $set: { consumedAt: now } }, { session });
      await PasswordResetModel.create(
        [{ userId, otpHash: data.otpHash, expiresAt: data.expiresAt, sentAt: now }],
        { session },
      );
      return { status: "ISSUED" };
    });
  }

  /** A user with their latest unconsumed password reset (in passwordResets[0]) */
  async findUserWithLatestPasswordReset(
    email: string,
  ): Promise<(SignedInUser & { passwordResets: PasswordResetRecord[] }) | null> {
    const user = await UserModel.findOne({ email }).lean();
    if (!user) return null;
    const latest = await PasswordResetModel.findOne({ userId: user._id, consumedAt: null }).sort({ createdAt: -1 }).lean();
    return {
      ...toSignedInUser(user),
      passwordResets: latest
        ? [
            {
              id: String(latest._id),
              otpHash: latest.otpHash,
              expiresAt: latest.expiresAt,
              attempts: latest.attempts,
              maxAttempts: latest.maxAttempts,
              consumedAt: latest.consumedAt ?? null,
            },
          ]
        : [],
    };
  }

  /**
   * Atomically reserves one attempt on a password reset code before it is checked: one
   * conditional update (attempts left, unconsumed, unexpired), so concurrent submissions can
   * never exceed maxAttempts in total.
   */
  async claimPasswordResetAttempt(resetId: string): Promise<OtpAttemptClaimResult> {
    if (!isObjectId(resetId)) return { status: "NOT_FOUND" };
    const now = new Date();

    const claimed = await PasswordResetModel.updateOne(
      { _id: resetId, consumedAt: null, expiresAt: { $gt: now }, ...HAS_ATTEMPTS_LEFT },
      { $inc: { attempts: 1 } },
    );
    if (claimed.modifiedCount === 1) return { status: "CLAIMED" };

    const record = await PasswordResetModel.findById(resetId)
      .select({ consumedAt: 1, attempts: 1, maxAttempts: 1, expiresAt: 1 })
      .lean();
    return {
      status: classifyUnavailableOtp(record ? { ...record, consumedAt: record.consumedAt ?? null } : null, now),
    };
  }

  /**
   * In one transaction: consumes the code (only an unconsumed, unexpired record whose code still
   * equals the checked one), sets the new password, invalidates every access token and revokes
   * every session on every device. False when the code was no longer available.
   */
  async completePasswordReset(userId: string, resetId: string, otpHash: string, newPasswordHash: string): Promise<boolean> {
    return inTransaction(async (session) => {
      const now = new Date();
      const reset = await PasswordResetModel.updateOne(
        { _id: resetId, userId, otpHash, consumedAt: null, expiresAt: { $gt: now } },
        { $set: { consumedAt: now } },
        { session },
      );
      if (reset.modifiedCount !== 1) return false;

      await UserModel.updateOne(
        { _id: userId },
        { $set: { passwordHash: newPasswordHash }, $inc: { tokenVersion: 1 } },
        { session },
      );
      await AuthSessionModel.updateMany({ userId, revokedAt: null }, { $set: { revokedAt: now } }, { session });
      return true;
    });
  }

  /** Only the user's id and password hash */
  async findUserPasswordHashById(userId: string): Promise<{ id: string; passwordHash: string } | null> {
    if (!isObjectId(userId)) return null;
    const user = await UserModel.findById(userId).select("+passwordHash").lean();
    return user ? { id: String(user._id), passwordHash: user.passwordHash } : null;
  }

  /** In one transaction: new password, every access token invalidated, every session revoked */
  async updatePasswordAndRevokeSessions(userId: string, newPasswordHash: string): Promise<void> {
    await inTransaction(async (session) => {
      const now = new Date();
      await UserModel.updateOne(
        { _id: userId },
        { $set: { passwordHash: newPasswordHash }, $inc: { tokenVersion: 1 } },
        { session },
      );
      await AuthSessionModel.updateMany({ userId, revokedAt: null }, { $set: { revokedAt: now } }, { session });
    });
  }
}

export const authRepository = new AuthRepository();
