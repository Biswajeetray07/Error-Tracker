import type { NextFunction, Request, Response } from "express";
import { ProjectModel } from "../models/index.js";

// Every SDK request carries the project's API key. Looking it up in MongoDB on
// every event would put the database back in the hot path during a burst, so
// valid keys are cached in memory for a minute.
const CACHE_TTL_MS = 60_000;
const CACHE_MAX = 10_000;
const cache = new Map<string, { projectId: string; paused: boolean; expiresAt: number }>();

/**
 * Drop a key from the cache right away (called when a key is rotated, or an admin
 * pauses or resumes the project), so the change applies immediately in this API process. Other API processes
 * (if you run several) stop accepting it within CACHE_TTL_MS.
 */
export function forgetApiKey(apiKey: string) {
  cache.delete(apiKey);
}

export async function apiKeyAuth(req: Request, res: Response, next: NextFunction) {
  // Header for servers. `?key=` for browsers: a custom header would force a
  // CORS preflight on every send, and navigator.sendBeacon cannot set headers.
  // The key is write-only and already public in the page, so the URL is fine.
  const queryKey = req.query["key"];
  // trim(): headers arrive trimmed, URLs do not (a stray space in a config file)
  const apiKey = (req.header("x-api-key") ?? (typeof queryKey === "string" ? queryKey : undefined))?.trim();
  if (!apiKey) {
    res.status(401).json({ error: "Missing API key (x-api-key header or ?key=)" });
    return;
  }

  let entry = cache.get(apiKey);
  if (!entry || entry.expiresAt <= Date.now()) {
    const project = await ProjectModel.findOne({ apiKey }, { _id: 1, ingestPausedAt: 1 }).lean();
    if (!project) {
      res.status(401).json({ error: "Invalid API key" });
      return;
    }
    if (cache.size >= CACHE_MAX) cache.clear();
    entry = { projectId: project._id.toString(), paused: Boolean(project.ingestPausedAt), expiresAt: Date.now() + CACHE_TTL_MS };
    cache.set(apiKey, entry);
  }

  // Paused by an admin: refused, and not worth retrying soon (the SDK drops it)
  if (entry.paused) {
    res.status(403).json({ error: "This project is paused by the Tracewise administrator" });
    return;
  }
  const projectId = entry.projectId;

  req.projectId = projectId;
  next();
}
