import type { NextFunction, Request, Response } from "express";
import { ProjectModel } from "../models/index.js";

// Every SDK request carries one of the project's two keys (Phase 16):
// - the SERVER key (secret, Node.js): refused when the request comes from a web page;
// - the BROWSER key (public, web pages): refused from sites not in the project's allowed origins.
// Looking a key up in MongoDB on every event would put the database back in the hot
// path during a burst, so valid keys are cached in memory for a minute.
const CACHE_TTL_MS = 60_000;
const CACHE_MAX = 10_000;

type KeyKind = "server" | "browser";
interface CacheEntry {
  projectId: string;
  kind: KeyKind;
  paused: boolean;
  /** Lowercase origins ("https://myshop.com"); empty = any site may use the browser key */
  origins: string[];
  expiresAt: number;
}
const cache = new Map<string, CacheEntry>();

/**
 * Drop a project's keys from the cache right away (a key rotated, allowed origins changed,
 * paused or resumed by an admin, deleted), so the change applies immediately in this API
 * process. Other API processes (if you run several) follow within CACHE_TTL_MS.
 */
export function forgetProject(projectId: string) {
  for (const [key, entry] of cache) if (entry.projectId === projectId) cache.delete(key);
}

export async function apiKeyAuth(req: Request, res: Response, next: NextFunction) {
  // Header for servers. `?key=` for browsers: a custom header would force a
  // CORS preflight on every send, and navigator.sendBeacon cannot set headers.
  // The browser key is public anyway (it is in the page), so the URL is fine.
  const queryKey = req.query["key"];
  // trim(): headers arrive trimmed, URLs do not (a stray space in a config file)
  const apiKey = (req.header("x-api-key") ?? (typeof queryKey === "string" ? queryKey : undefined))?.trim();
  if (!apiKey) {
    res.status(401).json({ error: "Missing API key (x-api-key header or ?key=)" });
    return;
  }

  let entry = cache.get(apiKey);
  if (!entry || entry.expiresAt <= Date.now()) {
    const project = await ProjectModel.findOne(
      { $or: [{ apiKey }, { browserKey: apiKey }] },
      { _id: 1, apiKey: 1, ingestPausedAt: 1, allowedOrigins: 1 },
    ).lean();
    if (!project) {
      res.status(401).json({ error: "Invalid API key" });
      return;
    }
    if (cache.size >= CACHE_MAX) cache.clear();
    entry = {
      projectId: project._id.toString(),
      kind: project.apiKey === apiKey ? "server" : "browser",
      paused: Boolean(project.ingestPausedAt),
      origins: (project.allowedOrigins ?? []).map((o) => o.toLowerCase()),
      expiresAt: Date.now() + CACHE_TTL_MS,
    };
    cache.set(apiKey, entry);
  }

  // Paused by an admin: refused, and not worth retrying soon (the SDK drops it)
  if (entry.paused) {
    res.status(403).json({ error: "This project is paused by the Tracewise administrator" });
    return;
  }

  // Browsers always send Origin with a cross-site POST; Node.js does not.
  const origin = req.header("origin")?.toLowerCase();
  if (entry.kind === "server" && origin) {
    // A server key inside a web page is a leaked secret: refuse it so it gets noticed
    res.status(403).json({ error: "Server keys are for servers: use the project's browser key (tw_pub_…) in web pages" });
    return;
  }
  if (entry.kind === "browser" && entry.origins.length > 0 && (!origin || !entry.origins.includes(origin))) {
    res.status(403).json({ error: `${origin ?? "This sender"} is not in the project's allowed origins (Settings → Connect)` });
    return;
  }

  req.projectId = entry.projectId;
  next();
}
