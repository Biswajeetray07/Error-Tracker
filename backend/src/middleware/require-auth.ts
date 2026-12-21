import type { NextFunction, Request, Response } from "express";
import { ProjectModel } from "../models/index.js";

/** 401 unless the request carries a valid access token. Sets req.user and req.userId. */
export { authenticate as requireAuth } from "./authenticate.js";

/**
 * For routes under /projects/:projectId. Lets the request through only if the
 * logged-in user owns the project, and sets req.projectId.
 *
 * Someone else's project answers 404, not 403, so you can't even find out
 * whether a project id exists.
 */
export async function requireProjectOwner(req: Request, res: Response, next: NextFunction) {
  // Express 5 types a param as string | string[] (arrays come from wildcard
  // routes); ours is always a single id.
  const raw = req.params["projectId"];
  const projectId = typeof raw === "string" ? raw : undefined;
  if (!projectId || !/^[0-9a-f]{24}$/i.test(projectId)) {
    res.status(404).json({ error: "Project not found" });
    return;
  }
  const owns = await ProjectModel.exists({ _id: projectId, ownerId: req.userId! });
  if (!owns) {
    res.status(404).json({ error: "Project not found" });
    return;
  }
  req.projectId = projectId;
  next();
}
