import { Schema, model, type InferSchemaType } from "mongoose";

// Collections of the auth module (src/auth). Each record expires by itself: a TTL index on
// expiresAt makes MongoDB delete it once that time has passed (checked about once a minute).

/**
 * A sign-up waiting for its emailed code. No account exists until the code is entered,
 * so an abandoned sign-up never blocks the email address.
 */
const pendingRegistrationSchema = new Schema(
  {
    email: { type: String, required: true },
    passwordHash: { type: String, required: true },
    name: { type: String, default: null },
    /** sha256 of the registration token the browser holds (the token itself is never stored) */
    tokenHash: { type: String, required: true, unique: true },
    /** HMAC of the current 6-digit code */
    otpHash: { type: String, required: true },
    codeExpiresAt: { type: Date, required: true },
    attempts: { type: Number, default: 0 },
    maxAttempts: { type: Number, default: 5 },
    /** When the current code was emailed (resend cooldown) */
    sentAt: { type: Date, required: true },
    /** End of the 24-hour sign-up window */
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true, collection: "pending_registrations" },
);
pendingRegistrationSchema.index({ email: 1, sentAt: -1 });
pendingRegistrationSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

/** One signed-in device: the refresh token's hash. Revoked rows are kept until expiry (reuse detection). */
const authSessionSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    tokenHash: { type: String, required: true, unique: true },
    userAgent: { type: String, default: null },
    ipAddress: { type: String, default: null },
    expiresAt: { type: Date, required: true },
    revokedAt: { type: Date, default: null },
  },
  { timestamps: true, collection: "sessions" },
);
authSessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

/** A "forgot password" code */
const passwordResetSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    otpHash: { type: String, required: true },
    expiresAt: { type: Date, required: true },
    attempts: { type: Number, default: 0 },
    maxAttempts: { type: Number, default: 5 },
    sentAt: { type: Date, required: true },
    consumedAt: { type: Date, default: null },
  },
  { timestamps: true, collection: "password_resets" },
);
passwordResetSchema.index({ userId: 1, createdAt: -1 });
passwordResetSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

/**
 * Serializes writes inside MongoDB transactions (MongoDB has no SELECT ... FOR UPDATE):
 * every transaction that must not run alongside another for the same key first writes this
 * key's document. Two such transactions conflict on that write, and MongoDB retries the later one.
 */
const authLockSchema = new Schema(
  {
    _id: { type: String, required: true },
    at: { type: Date, required: true },
  },
  { collection: "auth_locks", versionKey: false },
);
authLockSchema.index({ at: 1 }, { expireAfterSeconds: 24 * 3600 });

export type PendingRegistration = InferSchemaType<typeof pendingRegistrationSchema>;
export const PendingRegistrationModel = model("PendingRegistration", pendingRegistrationSchema);
export const AuthSessionModel = model("AuthSession", authSessionSchema);
export const PasswordResetModel = model("PasswordReset", passwordResetSchema);
export const AuthLockModel = model("AuthLock", authLockSchema);
