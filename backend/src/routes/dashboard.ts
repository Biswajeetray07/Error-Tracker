import { Router, type NextFunction, type Request, type Response } from "express";
import { config } from "../config.js";
import { getEventContext } from "../services/event-context.js";
import { sendTestAlert } from "../alerts/deliver.js";

/**
 * Read API for the dashboard.
 *
 * SECURITY: these routes must NOT accept the SDK's x-api-key. That key is
 * embedded in browser apps, so anyone can see it; it may only SEND data.
 *
 * Phase 9 adds user login (JWT cookie) and checks the user owns the project.
 * Until then these routes only work in development, so they can't leak data
 * if the server is ever started in production.
 */
export const dashboardRouter = Router();

function devOnlyUntilAuth(req: Request, res: Response, next: NextFunction) {
  if (config.NODE_ENV !== "development") {
    res.status(404).json({ error: "Not found" });
    return;
  }
  next();
}

dashboardRouter.use(devOnlyUntilAuth);

// GET /api/dashboard/projects/:projectId/events/:eventId/context
dashboardRouter.get("/projects/:projectId/events/:eventId/context", async (req, res) => {
  const context = await getEventContext(req.params.projectId, req.params.eventId);
  if (!context) {
    res.status(404).json({ error: "Event not found" });
    return;
  }
  res.json(context);
});

// POST /api/dashboard/projects/:projectId/alerts/test  ("Send test alert" button)
dashboardRouter.post("/projects/:projectId/alerts/test", async (req, res) => {
  const result = await sendTestAlert(req.params.projectId);
  if (result.ok) {
    res.json({ ok: true });
  } else {
    res.status(result.error === "Project not found" ? 404 : 400).json(result);
  }
});
