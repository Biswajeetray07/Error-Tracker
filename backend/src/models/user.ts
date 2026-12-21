import { Schema, model, type InferSchemaType } from "mongoose";

/** A person who logs in to the dashboard. Owns projects. */
const userSchema = new Schema(
  {
    /** Stored lower-case, so "Me@x.com" and "me@x.com" are the same account */
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    name: { type: String, trim: true, default: null },
    /** bcrypt hash (accounts made before the auth module: "scrypt$<salt>$<hash>"). Not returned by default. */
    passwordHash: { type: String, required: true, select: false },
    /** True once the emailed sign-up code was entered. Accounts made before that existed are false. */
    isEmailVerified: { type: Boolean, default: false },
    verifiedAt: { type: Date, default: null },
    /** Raised on password change/reset and refresh-token reuse: every access token issued before stops working */
    tokenVersion: { type: Number, default: 0 },
    /** Set by an admin: the account cannot sign in until enabled again */
    disabledAt: { type: Date, default: null },
    disabledReason: { type: String, default: null },
  },
  { timestamps: true },
);

export type User = InferSchemaType<typeof userSchema>;
export const UserModel = model("User", userSchema);
