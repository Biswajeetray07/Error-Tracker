import { Schema, model, type InferSchemaType } from "mongoose";

/**
 * A release (version or git commit) Tracewise has seen running: from an event
 * OR a log line. Logs matter here: a release with a working fix sends no more
 * crashes, but its logs still show that it is running (Phase 12d-2: "Fix
 * confirmed in production").
 */
const releaseSchema = new Schema({
  projectId: { type: Schema.Types.ObjectId, ref: "Project", required: true },
  /** As the SDK sent it, e.g. "shop@1.4.2" or a git commit */
  name: { type: String, required: true },
  /** Server time of the first event / log line from it */
  firstSeen: { type: Date, required: true },
  lastSeen: { type: Date, required: true },
});

releaseSchema.index({ projectId: 1, name: 1 }, { unique: true });
// "Releases first seen after the fix was merged"
releaseSchema.index({ projectId: 1, firstSeen: 1 });

export type Release = InferSchemaType<typeof releaseSchema>;
export const ReleaseModel = model("Release", releaseSchema);
