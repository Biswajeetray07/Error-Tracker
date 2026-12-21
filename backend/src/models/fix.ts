import { Schema, model, type InferSchemaType } from "mongoose";

/**
 * One fix attempt by the AI fix agent (Phase 12). Every "Fix the error" or
 * "Try another way" click makes a new one, so earlier attempts stay visible.
 *
 * 12c (preview):  preparing -> ready | failed     (+ cancelled, replaced)
 * 12d (apply) adds: applying -> testing -> pr_ready -> merged -> confirmed
 *
 * Nothing in a preview has been written to GitHub: `files` holds the code
 * before and after, in memory only, until the user clicks Apply.
 */
export const FIX_STATUSES = ["preparing", "ready", "failed", "cancelled", "replaced"] as const;

const fixSchema = new Schema(
  {
    projectId: { type: Schema.Types.ObjectId, ref: "Project", required: true },
    issueId: { type: Schema.Types.ObjectId, ref: "Issue", required: true },
    /** The event whose stack trace was used */
    eventId: String,
    status: { type: String, enum: FIX_STATUSES, required: true },
    /** What the agent is doing now ("Writing the plan", "Waiting 20 s for the AI"...) */
    progress: String,
    /** 1 = first preview for this issue, 2 = after one "Try another way"... */
    attempt: { type: Number, default: 1 },
    /** The user's note from "Try another way" */
    hint: String,
    /** "Try another way": the fix the user wants replaced by a different approach */
    instead: { type: Schema.Types.ObjectId, ref: "Fix" },
    requestedAt: { type: Date, default: Date.now },
    preparedAt: Date,
    model: String,
    /** The code the preview is based on: the branch's latest commit */
    branch: String,
    commit: String,
    /** The release (commit) the crash came from */
    release: String,
    /** Where it crashed, mapped to the repo */
    crash: { path: String, line: Number, symbol: String },

    /** The model's plan, after the checks (see agent/fix-prompt.ts) */
    plan: { type: Schema.Types.Mixed },
    /** Reasons for the fix, citing the AI analysis sources ([F1], [L2]) */
    why: [{ _id: false, text: String, sources: [String] }],
    risks: [String],
    /** Changed files: whole text before and after, and the diff */
    files: [
      {
        _id: false,
        path: String,
        isTest: Boolean,
        created: Boolean,
        /** The repo file uses Windows line endings (kept when the fix is committed) */
        crlf: Boolean,
        before: String,
        after: String,
        added: Number,
        removed: Number,
        hunks: { type: Schema.Types.Mixed },
      },
    ],
    safety: [{ _id: false, name: String, ok: Boolean, detail: String }],
    /** Who uses each changed function, and what changes for them */
    impact: [{ _id: false, symbol: String, path: String, from: String, line: Number, kind: String, isTest: Boolean, effect: String }],
    warnings: [String],
    /** Drafts the checks sent back to the model, and why (shows the checks at work) */
    rejected: [{ _id: false, step: String, problems: [String] }],
    /** Why no safe fix could be prepared */
    failures: [String],
  },
  { timestamps: true },
);

fixSchema.index({ issueId: 1, createdAt: -1 });

export type Fix = InferSchemaType<typeof fixSchema>;
export const FixModel = model("Fix", fixSchema);
