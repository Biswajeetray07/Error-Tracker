import { Schema, model, type InferSchemaType } from "mongoose";

export const ISSUE_STATUSES = ["unresolved", "resolved", "ignored"] as const;

/** pending = queued/running, done, failed (see error), off = no AI keys configured */
export const AI_STATUSES = ["pending", "done", "failed", "off"] as const;

/** One numbered source the model was given: [F1] a stack frame, [L1] a log line, [I1] a similar issue */
const aiSourceSchema = new Schema(
  {
    id: { type: String, required: true },
    kind: { type: String, enum: ["frame", "log", "issue"], required: true },
    /** Short title, e.g. "applyCoupon (src/checkout/coupon.ts:13)" */
    label: String,
    /** What the model saw (already scrubbed) */
    text: String,
    /** frame: index in the event's stack; log: log line _id; issue: issue _id */
    ref: String,
  },
  { _id: false },
);

const aiSchema = new Schema(
  {
    status: { type: String, enum: AI_STATUSES, required: true },
    /** Likely root cause, with inline citations like [F1] [L3] */
    cause: String,
    evidence: { type: [{ _id: false, text: String, sources: [String] }], default: undefined },
    /** Suggested fix, with inline citations */
    fix: String,
    fixSources: { type: [String], default: undefined },
    confidence: { type: String, enum: ["low", "medium", "high"] },
    /** The sources the answer cites (the dashboard shows them when a citation is clicked) */
    sources: { type: [aiSourceSchema], default: undefined },
    /** How many sources of each kind were given */
    inputs: { frames: Number, logs: Number, issues: Number },
    /** Vector search results (similar issues in this project) */
    similar: { type: [{ _id: false, issueId: String, title: String, status: String, score: Number }], default: undefined },
    /** Citations the model invented (not among the sources): removed from the text */
    droppedCitations: { type: [String], default: undefined },
    /** Statements without any valid citation: removed */
    droppedClaims: Number,
    model: String,
    /** The event (MongoDB _id) whose stack and logs were analysed */
    eventId: String,
    error: String,
    requestedAt: Date,
    generatedAt: Date,
  },
  { _id: false },
);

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
    /** AI root-cause analysis (Phase 11), shown on the issue page */
    ai: { type: aiSchema, default: undefined },
    /** The exact prompt sent to the model (proof that it has no personal data). Not returned by default. */
    aiPrompt: { type: String, select: false },
    /** Voyage embedding (1024 numbers) for "similar past issues" vector search. Not returned by default. */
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
