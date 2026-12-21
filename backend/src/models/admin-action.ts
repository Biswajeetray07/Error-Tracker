import { Schema, model, type InferSchemaType } from "mongoose";

export const ADMIN_ACTIONS = [
  "user.disable",
  "user.enable",
  "user.sign_out",
  "user.verify_email",
  "user.send_password_reset",
  "user.delete",
  "project.pause_ingest",
  "project.resume_ingest",
  "project.delete",
] as const;
export type AdminAction = (typeof ADMIN_ACTIONS)[number];

/** Audit log: one entry per admin action, kept forever */
const adminActionSchema = new Schema(
  {
    adminId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    /** Copied, so the log still reads well after an account is deleted */
    adminEmail: { type: String, required: true },
    action: { type: String, enum: ADMIN_ACTIONS, required: true },
    targetType: { type: String, enum: ["user", "project"], required: true },
    targetId: { type: Schema.Types.ObjectId, required: true },
    /** The user's email or the project's name at the time */
    targetLabel: { type: String, required: true },
    details: { type: String, default: null },
  },
  { timestamps: { createdAt: true, updatedAt: false }, collection: "admin_actions" },
);
adminActionSchema.index({ createdAt: -1 });
adminActionSchema.index({ targetId: 1, createdAt: -1 });

export type AdminActionDoc = InferSchemaType<typeof adminActionSchema>;
export const AdminActionModel = model("AdminAction", adminActionSchema);
