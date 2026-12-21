import { Schema, model, type InferSchemaType } from "mongoose";

/**
 * One fix attempt by the AI fix agent (Phase 12). Every "Fix the error" or
 * "Try another way" click makes a new one, so earlier attempts stay visible.
 *
 * 12c (preview):  preparing -> ready | failed     (+ cancelled, replaced)
 * 12d (apply):    ready -> applying -> testing (1-3 attempts) -> pr_ready
 *                 or not_fixed (tests still red, or GitHub refused), outdated
 *                 (main changed the approved lines: new preview needed),
 *                 needs_approval (passing the tests needs files the user did not approve)
 * 12d-2 (after the PR):  pr_ready -> merged | closed (the user's choice on GitHub)
 *                 merged -> confirmed (a release with the fix ran for FIX_CONFIRM_MINUTES
 *                 and did not crash) | regressed (the same crash in a release with the fix);
 *                 confirmed -> regressed (it came back later)
 *
 * Nothing in a preview has been written to GitHub: `files` holds the code
 * before and after, in memory only, until the user clicks Apply.
 */
export const FIX_STATUSES = [
  "preparing",
  "ready",
  "failed",
  "cancelled",
  "replaced",
  "applying",
  "testing",
  "pr_ready",
  "not_fixed",
  "outdated",
  "needs_approval",
  "merged",
  "closed",
  "confirmed",
  "regressed",
] as const;
export type FixStatus = (typeof FIX_STATUSES)[number];

/** One commit the agent pushed, and what GitHub Actions said about it */
const testRunSchema = new Schema(
  {
    attempt: Number,
    commit: String,
    startedAt: Date,
    finishedAt: Date,
    /** waiting | running | passed | failed */
    status: String,
    runUrl: String,
    failedStep: String,
    /** The failed step's output (scrubbed), sent to the model for the next attempt */
    output: String,
    /** Files this attempt changed, e.g. "src/checkout/promo.ts +2 -1" */
    changes: [String],
  },
  { _id: false },
);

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
    /** Why no safe fix could be prepared (preview) or applied (Apply) */
    failures: [String],

    // --- Apply (12d) ---
    appliedAt: Date,
    /** The agent's branch, e.g. tracewise/fix-<issueId> */
    fixBranch: String,
    /** The main-branch commit the fix branch starts from (today's main, not the crash's release) */
    baseCommit: String,
    /** 1-3: which test attempt is running */
    testAttempt: Number,
    runs: { type: [testRunSchema], default: undefined },
    prNumber: Number,
    prUrl: String,

    // --- After the PR (12d-2) ---
    /** The commit the merge put on the base branch (GitHub's merge_commit_sha) */
    mergeCommit: String,
    mergedAt: Date,
    /** Closed without merging */
    closedAt: Date,
    /** Each release seen since the merge: does it contain the merge commit? (cached GitHub compare) */
    releaseChecks: {
      type: [{ _id: false, release: String, contains: { type: Boolean, default: null }, firstSeen: Date, checkedAt: Date }],
      default: undefined,
    },
    /** The first release seen running with the fix, and when */
    productionRelease: String,
    productionSeenAt: Date,
    /** Confirmed at this time if that release has not crashed with this error by then */
    confirmBy: Date,
    confirmedAt: Date,
    /** The release (containing the fix) that crashed with this error again */
    regressedRelease: String,
    regressedAt: Date,
    /** Last time the fix tracker looked at it */
    trackedAt: Date,
  },
  { timestamps: true },
);

fixSchema.index({ issueId: 1, createdAt: -1 });

export type Fix = InferSchemaType<typeof fixSchema>;
export const FixModel = model("Fix", fixSchema);
