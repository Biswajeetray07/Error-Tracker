// Creates a demo project so you have an API key to send test events with.
// Run: npm run seed
//      npm run seed -- <apiKey>   keep an existing key (e.g. the one in demo-app/.env
//                                 after moving to a new database)
import { randomBytes } from "node:crypto";
import { connectDB, disconnectDB } from "../src/db.js";
import { ProjectModel } from "../src/models/index.js";

async function main() {
  const wantedKey = process.argv[2]?.trim();
  if (wantedKey && !/^tw_\w{16,}$/.test(wantedKey)) throw new Error("The key must look like tw_<letters/digits>");
  await connectDB();
  // With a key given, only its start is printed (safe to paste); without one, the
  // new key is printed in full so it can be copied into demo-app/.env
  const show = (key: string) => (wantedKey ? `${key.slice(0, 7)}… (the key you gave)` : key);

  const existing = await ProjectModel.findOne({ name: "Demo App" });
  if (existing) {
    if (wantedKey && existing.apiKey !== wantedKey) {
      // e.g. a plain `npm run seed` made the project with a random key first
      existing.apiKey = wantedKey;
      await existing.save();
      console.log(`Demo project already existed with another key: changed it to ${show(wantedKey)}`);
    } else {
      console.log(`Demo project already exists. API key: ${show(existing.apiKey)}`);
    }
    return;
  }

  const project = await ProjectModel.create({
    name: "Demo App",
    apiKey: wantedKey ?? `tw_${randomBytes(24).toString("hex")}`,
  });
  console.log(`Created demo project. API key: ${show(project.apiKey)}`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => disconnectDB());
