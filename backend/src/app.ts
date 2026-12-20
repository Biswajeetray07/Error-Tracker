import express, { type NextFunction, type Request, type Response } from "express";
import mongoose from "mongoose";
import { isDBConnected } from "./db.js";
import { isRedisReady } from "./redis.js";
import { eventsQueue, logsQueue } from "./queues.js";
import { ingestRouter } from "./routes/ingest.js";
import { dashboardRouter } from "./routes/dashboard.js";
import { authRouter } from "./routes/auth.js";
import { ingestCors } from "./middleware/ingest-cors.js";

// The app is built here and started in server.ts, so tests can import the app
// without opening a port.
export function createApp() {
  const app = express();

  // Before the body parser, so even a "bad JSON" answer carries CORS headers
  // and the browser SDK can read it.
  app.use("/api/v1", ingestCors);
  app.use(express.json({ limit: "1mb" }));

  // Liveness + dependency check. Always 200 if the process is up; the fields
  // tell you whether MongoDB and Redis are reachable and how full the queues are.
  app.get("/health", async (_req, res) => {
    let db: "up" | "down" = "down";
    try {
      if (isDBConnected()) {
        await mongoose.connection.db?.admin().ping();
        db = "up";
      }
    } catch {
      // stays "down"
    }

    let redis: "up" | "down" = isRedisReady() ? "up" : "down";
    let queues = null;
    if (redis === "up") {
      const types = ["waiting", "active", "completed", "failed", "delayed"] as const;
      try {
        const [events, logs] = await Promise.all([
          eventsQueue.get().getJobCounts(...types),
          logsQueue.get().getJobCounts(...types),
        ]);
        queues = { events, logs };
      } catch {
        redis = "down"; // connected, but the queues can't use it (yet)
      }
    }

    res.json({ ok: true, db, redis, queues, uptime: Math.round(process.uptime()) });
  });

  // SDK ingestion endpoints (write-only, x-api-key)
  app.use("/api/v1", ingestRouter);

  // Dashboard login (session cookie)
  app.use("/api/auth", authRouter);

  // Dashboard API (needs login; each project only visible to its owner)
  app.use("/api/dashboard", dashboardRouter);

  // Unknown routes
  app.use((_req, res) => {
    res.status(404).json({ error: "Not found" });
  });

  // Express 5 forwards errors thrown in async handlers to this.
  // Errors from express.json() carry a status: 400 bad JSON, 413 too large.
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const status =
      typeof err === "object" && err !== null && "status" in err && typeof err.status === "number"
        ? err.status
        : 500;

    if (status >= 500) {
      console.error(err);
      res.status(500).json({ error: "Internal server error" });
    } else if (status === 413) {
      res.status(413).json({ error: "Payload too large (max 1mb)" });
    } else {
      res.status(status).json({ error: "Invalid JSON body" });
    }
  });

  return app;
}
