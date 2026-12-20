// Set the alert webhook of the "Demo App" project and send a test message.
// (Phase 9 adds this to the dashboard's project settings page.)
//
//   npm run set:webhook -- "https://discord.com/api/webhooks/..."
//   npm run set:webhook -- --clear
import { connectDB, disconnectDB } from "../src/db.js";
import { ProjectModel } from "../src/models/index.js";
import { sendTestAlert } from "../src/alerts/deliver.js";

async function main() {
  const arg = process.argv[2];
  if (!arg) throw new Error('Usage: npm run set:webhook -- "<webhook url>"   or   npm run set:webhook -- --clear');

  await connectDB();
  const project = await ProjectModel.findOne({ name: "Demo App" });
  if (!project) throw new Error("No Demo App project. Run: npm run seed");

  if (arg === "--clear") {
    project.alertWebhookUrl = undefined;
    await project.save();
    console.log("Alert webhook removed. Alerts for Demo App will be skipped.");
    return;
  }

  if (!/^https?:\/\//.test(arg)) throw new Error("The webhook URL must start with http:// or https://");

  project.alertWebhookUrl = arg;
  await project.save();
  console.log(`Alert webhook saved for "${project.name}" (project id ${project._id}).`);

  const result = await sendTestAlert(project._id.toString());
  console.log(result.ok ? "Test alert sent. Check your channel." : `Test alert FAILED: ${result.error}`);
}

main()
  .catch((err) => {
    console.error(err.message ?? err);
    process.exitCode = 1;
  })
  .finally(() => disconnectDB());
