import { randomUUID } from "node:crypto";
import express, { Router, type Response } from "express";
import { apiKeyAuth } from "../middleware/api-key-auth.js";
import { projectRateLimit } from "../middleware/rate-limit.js";
import { EventPayloadSchema, LogsPayloadSchema, formatIssues } from "../ingest/schemas.js";
import { eventJobId, eventsQueue, logsQueue } from "../queues.js";

/**
 * Ingestion API used by the SDK.
 *
 * These routes NEVER write events to MongoDB. They validate, put a job on the
 * queue and answer 202 Accepted right away. The worker (Phase 4) does the
 * database work at its own pace. That is how a burst of thousands of errors
 * is absorbed without slowing the API or overloading the database.
 */
export const ingestRouter = Router();

// The browser SDK sends JSON as text/plain: that keeps it a "simple" CORS
// request (no preflight round trip, works with sendBeacon on page unload).
// application/json bodies are already parsed by the app-wide parser.
ingestRouter.use(express.json({ type: "text/plain", limit: "1mb" }));
ingestRouter.use(apiKeyAuth, projectRateLimit);

function queueUnavailable(res: Response, err: unknown) {
  console.error("Failed to enqueue:", err instanceof Error ? err.message : err);
  res.set("Retry-After", "5").status(503).json({ error: "Ingestion temporarily unavailable" });
}

ingestRouter.post("/events", async (req, res) => {
  const parsed = EventPayloadSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid event payload", issues: formatIssues(parsed.error) });
    return;
  }

  const projectId = req.projectId!;
  const event = parsed.data;

  try {
    // jobId = project + eventId: if the SDK retries the same event, BullMQ
    // sees the id already exists and does not add a second job.
    await eventsQueue.get().add(
      "event",
      { projectId, event, receivedAt: new Date().toISOString() },
      { jobId: eventJobId(projectId, event.eventId) },
    );
  } catch (err) {
    return queueUnavailable(res, err);
  }

  res.status(202).json({ id: event.eventId });
});

ingestRouter.post("/logs", async (req, res) => {
  const parsed = LogsPayloadSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid logs payload", issues: formatIssues(parsed.error) });
    return;
  }

  const projectId = req.projectId!;
  const { logs } = parsed.data;
  // The SDK's batchId makes a re-sent batch a duplicate job. Without one we
  // make our own, so every job id (and the log ids built from it) is unique
  // forever, even if Redis is reset and BullMQ's job counter starts over.
  const batchId = parsed.data.batchId ?? randomUUID();

  try {
    await logsQueue.get().add(
      "logs",
      { projectId, logs, receivedAt: new Date().toISOString() },
      { jobId: eventJobId(projectId, batchId) },
    );
  } catch (err) {
    return queueUnavailable(res, err);
  }

  res.status(202).json({ accepted: logs.length });
});
