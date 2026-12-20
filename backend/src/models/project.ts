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
    /** Write-only key used by the SDK. Visible inside browser apps, so it can
     *  only SEND data, never read it. */
    apiKey: { type: String, required: true, unique: true },
    /** Discord / Slack (or any) webhook that receives alerts. No URL = no alerts. */
    alertWebhookUrl: String,
  },
  { timestamps: true },
);

projectSchema.index({ ownerId: 1, createdAt: -1 });

export function generateApiKey() {
  return `tw_${randomBytes(24).toString("hex")}`;
}

export type Project = InferSchemaType<typeof projectSchema>;
export const ProjectModel = model("Project", projectSchema);
