import { randomBytes } from "node:crypto";
import { Schema, model, type InferSchemaType } from "mongoose";

/** An app that sends errors to Tracewise. The SDK authenticates with apiKey. */
const projectSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    /** The user who owns it. Only the owner can see the project in the dashboard.
     *  (Optional only so projects made by scripts before Phase 9 still load:
     *  claim those with `npm run claim:demo -- <email>`.) */
    ownerId: { type: Schema.Types.ObjectId, ref: "User" },
    /** The SERVER key (Phase 16): secret, for Node.js apps (kept in their .env). Write-only:
     *  it can only SEND data, never read it. Refused when sent from a web page (Origin header).
     *  (Keys made before Phase 16 start with "tw_" and work as server keys.) */
    apiKey: { type: String, required: true, unique: true },
    /** The BROWSER key (Phase 16): public, for web pages. Also write-only. Only accepted from
     *  allowedOrigins when that list is not empty. Sparse: projects from before Phase 16 get
     *  one when the API starts (ensureBrowserKeys). */
    browserKey: { type: String, unique: true, sparse: true, default: () => generateBrowserKey() },
    /** Websites allowed to use the browser key, as origins ("https://myshop.com"). Empty = any site. */
    allowedOrigins: { type: [String], default: [] },
    /** Set by an admin: the SDK's events and logs for this project are refused (403) */
    ingestPausedAt: { type: Date, default: null },
    /** Discord / Slack (or any) webhook that receives alerts. No URL = no alerts. */
    alertWebhookUrl: String,
    /** The app's GitHub repo, for the AI fix agent (Phase 12). Not needed for error tracking. */
    github: {
      type: new Schema(
        {
          /** "owner/name" */
          repo: { type: String, required: true },
          /** Fix branches start from this branch, and pull requests target it */
          branch: { type: String, required: true },
          /** Folder of the app in the repo ("" = repo root); stack-trace paths are relative to it */
          rootDir: { type: String, default: "" },
          /** The Tracewise GitHub App's installation ("Connect with GitHub"). No token is stored: 1-hour tokens are made on demand.
           *  Missing on projects connected before (with a pasted token, no longer supported): they connect again. */
          installationId: Number,
          /** Result of the last connection check */
          check: {
            ok: Boolean,
            items: [{ _id: false, name: String, ok: Boolean, detail: String }],
            checkedAt: Date,
          },
        },
        { _id: false },
      ),
      default: undefined,
    },
    /** The fix agent's knowledge of the repo (Phase 12b): build state and counts.
     *  The knowledge itself is in the CodeFile and CodeChunk collections. */
    codeIndex: {
      type: new Schema(
        {
          status: { type: String, enum: ["queued", "building", "ready", "failed"] },
          /** What the build is doing now, e.g. "Summarising files (3/12)" */
          progress: String,
          /** The commit the knowledge was built from */
          commit: String,
          branch: String,
          requestedAt: Date,
          startedAt: Date,
          builtAt: Date,
          files: Number,
          testFiles: Number,
          symbols: Number,
          summaries: Number,
          chunks: Number,
          /** Files left out (too big, or over the file limit) */
          skippedFiles: Number,
          /** Work done by the last build: 0 everywhere = nothing had changed */
          fetched: Number,
          summarised: Number,
          embedded: Number,
          /** TRACEWISE.md, the user's rules for the agent (null = none in the repo) */
          rules: String,
          warnings: [String],
          error: String,
        },
        { _id: false },
      ),
      default: undefined,
    },
  },
  { timestamps: true },
);

projectSchema.index({ ownerId: 1, createdAt: -1 });

/** A new server key (secret: Node.js apps) */
export function generateApiKey() {
  return `tw_srv_${randomBytes(24).toString("hex")}`;
}

/** A new browser key (public: web pages) */
export function generateBrowserKey() {
  return `tw_pub_${randomBytes(24).toString("hex")}`;
}

export type Project = InferSchemaType<typeof projectSchema>;
export const ProjectModel = model("Project", projectSchema);

/** Projects from before Phase 16 have no browser key: give each one (run when the API starts). Returns how many. */
export async function ensureBrowserKeys(): Promise<number> {
  const missing = await ProjectModel.find({ browserKey: { $exists: false } }, { _id: 1 }).lean();
  for (const p of missing) {
    await ProjectModel.updateOne({ _id: p._id, browserKey: { $exists: false } }, { $set: { browserKey: generateBrowserKey() } });
  }
  return missing.length;
}
