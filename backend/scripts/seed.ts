// Creates a demo project so you have an API key to send test events with.
// Run: npm run seed
import { randomBytes } from "node:crypto";
import { connectDB, disconnectDB } from "../src/db.js";
import { ProjectModel } from "../src/models/index.js";

async function main() {
  await connectDB();

  const existing = await ProjectModel.findOne({ name: "Demo App" });
  if (existing) {
    console.log(`Demo project already exists. API key: ${existing.apiKey}`);
    return;
  }

  const project = await ProjectModel.create({
    name: "Demo App",
    apiKey: `tw_${randomBytes(24).toString("hex")}`,
  });
  console.log(`Created demo project. API key: ${project.apiKey}`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => disconnectDB());
