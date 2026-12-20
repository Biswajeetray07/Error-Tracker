import { Schema, model, type InferSchemaType } from "mongoose";

/** A person who logs in to the dashboard. Owns projects. */
const userSchema = new Schema(
  {
    /** Stored lower-case, so "Me@x.com" and "me@x.com" are the same account */
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    name: { type: String, required: true, trim: true },
    /** "scrypt$<salt hex>$<hash hex>" (never the password itself). Not returned by default. */
    passwordHash: { type: String, required: true, select: false },
  },
  { timestamps: true },
);

export type User = InferSchemaType<typeof userSchema>;
export const UserModel = model("User", userSchema);
