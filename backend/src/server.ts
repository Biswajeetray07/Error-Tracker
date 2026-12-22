import { config } from "./config.js";
import { createApp } from "./app.js";
import { connectDB, disconnectDB } from "./db.js";
import { ensureBrowserKeys } from "./models/index.js";
import { verifyMailer } from "./auth/email.js";
import { closeQueues } from "./queues.js";
import { redis } from "./redis.js";

async function main() {
  // Connect first: don't accept requests we can't store.
  await connectDB();
  // Phase 16: projects made before it get their browser key
  const given = await ensureBrowserKeys();
  if (given > 0) console.log(`Gave ${given} older project(s) a browser key (tw_pub_…)`);
  // Says in the terminal whether sign-up and password-reset codes can be emailed
  void verifyMailer();

  const app = createApp();
  const server = app.listen(config.PORT, () => {
    console.log(`Tracewise API listening on http://localhost:${config.PORT}`);
  });

  // Close the HTTP server, queues and connections cleanly on Ctrl+C / container stop.
  async function shutdown(signal: string) {
    console.log(`${signal} received, shutting down...`);
    server.close();
    await closeQueues();
    redis.disconnect();
    await disconnectDB();
    process.exit(0);
  }

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch((err) => {
  console.error("Failed to start:", err);
  process.exit(1);
});
