import { Schema, model, type InferSchemaType } from "mongoose";

/** An app that sends errors to Tracewise. The SDK authenticates with apiKey. */
const projectSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    apiKey: { type: String, required: true, unique: true },
    /** Discord / Slack (or any) webhook that receives alerts. No URL = no alerts. */
    alertWebhookUrl: String,
  },
  { timestamps: true },
);

export type Project = InferSchemaType<typeof projectSchema>;
export const ProjectModel = model("Project", projectSchema);
