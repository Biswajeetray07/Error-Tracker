import { Schema, model, type InferSchemaType } from "mongoose";

const LOG_RETENTION_DAYS = 14;

export const LOG_LEVELS = ["debug", "info", "warn", "error"] as const;

/** A log line captured by the SDK. Joined to Events by requestId (Phase 5). */
const logEntrySchema = new Schema({
  /** Set by the worker as "<jobId>:<line index>", so a retried log batch
   *  cannot insert the same line twice (log lines have no id of their own). */
  _id: { type: String, required: true },
  projectId: { type: Schema.Types.ObjectId, ref: "Project", required: true },
  requestId: String,
  /** Which service wrote it, e.g. "api", "payments" */
  service: String,
  /** Which release wrote it (SDK 12d-2+) */
  release: String,
  level: { type: String, enum: LOG_LEVELS, required: true },
  message: { type: String, required: true },
  attributes: { type: Schema.Types.Mixed },
  /** When the line was logged (client clock) */
  timestamp: { type: Date, required: true },
  receivedAt: { type: Date, default: Date.now },
});

logEntrySchema.index({ projectId: 1, requestId: 1, timestamp: 1 });
logEntrySchema.index({ projectId: 1, timestamp: -1 });
// "Last N lines from this service before the crash"
logEntrySchema.index({ projectId: 1, service: 1, timestamp: -1 });
// Logs are high-volume: keep them for a short window only.
logEntrySchema.index({ receivedAt: 1 }, { expireAfterSeconds: LOG_RETENTION_DAYS * 24 * 3600 });

export type LogEntry = InferSchemaType<typeof logEntrySchema>;
export const LogEntryModel = model("LogEntry", logEntrySchema);
