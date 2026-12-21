import express, { type NextFunction, type Request, type Response } from "express";
import mongoose from "mongoose";
import { isDBConnected } from "./db.js";
import { isRedisReady } from "./redis.js";
import { eventsQueue, logsQueue } from "./queues.js";
import { ingestRouter } from "./routes/ingest.js";
import { dashboardRouter } from "./routes/dashboard.js";
import { adminRouter } from "./routes/admin.js";
import { githubRedirectRouter } from "./routes/github-redirects.js";
import { ZodError } from "zod";
import { authRouter } from "./auth/auth.routes.js";
import { AppError, TooManyRequestsError } from "./auth/errors.js";
import { config } from "./config.js";
import { formatIssues } from "./ingest/schemas.js";
import { ingestCors } from "./middleware/ingest-cors.js";

// The app is built here and started in server.ts, so tests can import the app
// without opening a port.
export function createApp() {
  const app = express();
  // Behind a proxy (Docker's nginx), the client address comes from X-Forwarded-For
  // (the login rate limits count per address)
  if (config.TRUST_PROXY > 0) app.set("trust proxy", config.TRUST_PROXY);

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

  // Dashboard sign-in (access token + refresh cookie, src/auth)
  app.use("/api/auth", authRouter);

  // Dashboard API (needs login; each project only visible to its owner)
  app.use("/api/dashboard", dashboardRouter);

  // Admin dashboard (signed-in admins only; everyone else gets 404)
  app.use("/api/admin", adminRouter);

  // Where GitHub sends the browser back after "Connect with GitHub"
  app.use("/api/github", githubRedirectRouter);

  // Unknown routes
  app.use((_req, res) => {
    res.status(404).json({ error: "Not found" });
  });

  // Express 5 forwards errors thrown in async handlers to this.
  // Errors from express.json() carry a status: 400 bad JSON, 413 too large.
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    // Errors of the auth module: their own status and message
    if (err instanceof AppError && err.statusCode < 500) {
      if (err instanceof TooManyRequestsError) res.set("Retry-After", String(err.retryAfterSeconds));
      res.status(err.statusCode).json({ error: err.message });
      return;
    }
    // A request body that failed validate()
    if (err instanceof ZodError) {
      res.status(400).json({ error: "Invalid request", issues: formatIssues(err) });
      return;
    }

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
