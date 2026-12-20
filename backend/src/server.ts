import { config } from "./config.js";
import { createApp } from "./app.js";
import { connectDB, disconnectDB } from "./db.js";

async function main() {
  // Connect first: don't accept requests we can't store.
  await connectDB();

  const app = createApp();
  const server = app.listen(config.PORT, () => {
    console.log(`Tracewise API listening on http://localhost:${config.PORT}`);
  });

  // Close the HTTP server and DB connection cleanly on Ctrl+C / container stop.
  async function shutdown(signal: string) {
    console.log(`${signal} received, shutting down...`);
    server.close();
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
