import express, { type NextFunction, type Request, type Response } from "express";
import mongoose from "mongoose";
import { isDBConnected } from "./db.js";

// The app is built here and started in server.ts, so tests can import the app
// without opening a port.
export function createApp() {
  const app = express();

  app.use(express.json({ limit: "1mb" }));

  // Liveness + database check. Always 200 if the process is up; "db" tells
  // you whether MongoDB is reachable.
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
    res.json({ ok: true, db, uptime: Math.round(process.uptime()) });
  });

  // Unknown routes
  app.use((_req, res) => {
    res.status(404).json({ error: "Not found" });
  });

  // Express 5 forwards errors thrown in async handlers to this.
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    console.error(err);
    res.status(500).json({ error: "Internal server error" });
  });

  return app;
}
