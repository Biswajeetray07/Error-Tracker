import { Schema, model, type InferSchemaType } from "mongoose";

const ALERT_RETENTION_DAYS = 90;

/** fix_failed: the error came from a release that contains the fix agent's merged fix (12d-2) */
export const ALERT_REASONS = ["new_issue", "regression", "fix_failed"] as const;
export type AlertReason = (typeof ALERT_REASONS)[number];
export const ALERT_STATUSES = ["pending", "sent", "skipped", "failed"] as const;

/**
 * One alert to send (the "outbox").
 *
 * The worker creates it in the SAME transaction that creates the issue (or
 * reopens it). So an alert can never be lost: if the process dies before the
 * alert job is queued, the sweeper finds the "pending" alert and queues it.
 * And it can never be doubled: an issue is created once, and reopened once
 * per resolve.
 */
const alertSchema = new Schema({
  projectId: { type: Schema.Types.ObjectId, ref: "Project", required: true },
  issueId: { type: Schema.Types.ObjectId, ref: "Issue", required: true },
  reason: { type: String, enum: ALERT_REASONS, required: true },
  /** From the event that triggered the alert */
  release: String,
  service: String,
  environment: String,
  /** pending -> sent | skipped (no webhook set) | failed (gave up after retries) */
  status: { type: String, enum: ALERT_STATUSES, default: "pending" },
  attempts: { type: Number, default: 0 },
  lastError: String,
  sentAt: Date,
  createdAt: { type: Date, default: Date.now },
});

// Sweeper: "pending alerts older than 30 s"
alertSchema.index({ status: 1, createdAt: 1 });
// Alert history of one issue
alertSchema.index({ issueId: 1, createdAt: -1 });
alertSchema.index({ createdAt: 1 }, { expireAfterSeconds: ALERT_RETENTION_DAYS * 24 * 3600 });

export type Alert = InferSchemaType<typeof alertSchema>;
export const AlertModel = model("Alert", alertSchema);
