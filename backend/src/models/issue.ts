import { Schema, model, type InferSchemaType } from "mongoose";

export const ISSUE_STATUSES = ["unresolved", "resolved", "ignored"] as const;

/** A group of identical errors. Many Events -> one Issue, matched by fingerprint. */
const issueSchema = new Schema(
  {
    projectId: { type: Schema.Types.ObjectId, ref: "Project", required: true },
    /** sha256 of error type + top in-app frames (no line numbers). See Phase 4. */
    fingerprint: { type: String, required: true },
    /** e.g. "TypeError: Cannot read properties of undefined (reading 'id')" */
    title: { type: String, required: true },
    /** Where it happened, e.g. "applyCoupon (src/checkout.ts)" */
    culprit: String,
    status: { type: String, enum: ISSUE_STATUSES, default: "unresolved" },
    eventCount: { type: Number, default: 0 },
    firstSeen: { type: Date, required: true },
    lastSeen: { type: Date, required: true },
    /** Every release this error has appeared in ("releases affected"; also used
     *  to decide whether an event after a fix is a regression). */
    releases: { type: [String], default: [] },
    /** Every service / environment it appeared in (filters in the issues list) */
    services: { type: [String], default: [] },
    environments: { type: [String], default: [] },
    /** How it was fixed, filled in when the issue is resolved (Phase 9).
     *  Fed to the AI for similar future issues: the "past fixes" claim. */
    resolution: {
      type: new Schema(
        {
          note: { type: String, required: true },
          /** Commit or PR URL */
          link: String,
          resolvedAt: { type: Date, default: Date.now },
          /** Release the fix shipped in; an event from a newer release reopens the issue */
          fixedInRelease: String,
        },
        { _id: false },
      ),
      default: undefined,
    },
    /** AI root-cause summary (Phase 11) */
    aiSummary: String,
    /** Vector for "similar past issues" search (Phase 11). Not returned by default. */
    embedding: { type: [Number], select: false, default: undefined },
  },
  { timestamps: true },
);

// One issue per fingerprint per project. The worker upserts on this key, and
// the unique index stops two workers creating the same issue at the same time.
issueSchema.index({ projectId: 1, fingerprint: 1 }, { unique: true });
// Dashboard list: "unresolved issues in this project, most recent first"
issueSchema.index({ projectId: 1, status: 1, lastSeen: -1 });
// Dashboard list without a status filter, sorted by last seen / most events
issueSchema.index({ projectId: 1, lastSeen: -1 });
issueSchema.index({ projectId: 1, eventCount: -1 });

export type Issue = InferSchemaType<typeof issueSchema>;
export const IssueModel = model("Issue", issueSchema);
