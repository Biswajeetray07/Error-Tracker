import type { NextFunction, Request, Response } from "express";

/**
 * CORS for the SDK ingestion routes (/api/v1) ONLY, so the browser SDK can
 * send errors from any website to Tracewise.
 *
 * Open to every origin ("*") on purpose:
 * - which sites may send is decided per key by apiKeyAuth (Phase 16): a browser key
 *   only from the project's allowed origins, a server key never from a page (403).
 *   CORS could not do that check anyway: a preflight carries no key;
 * - "*" lets the SDK read a 403's reason and log it, instead of a bare CORS error;
 * - both keys are write-only (they can send events, never read anything), no cookies
 *   are involved (no Allow-Credentials), and abuse is capped by the per-project rate limit.
 *
 * The dashboard routes (/api/auth, /api/dashboard) get NO CORS headers: only
 * the dashboard itself (same origin through the Vite proxy) can call them.
 */
export function ingestCors(req: Request, res: Response, next: NextFunction) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  // Lets the browser SDK read Retry-After on a 429/503 and wait before resending
  res.setHeader("Access-Control-Expose-Headers", "Retry-After");

  if (req.method === "OPTIONS") {
    // Preflight: only sent when a caller uses the x-api-key header or a JSON
    // content type. The browser SDK avoids it (text/plain + ?key=).
    res.setHeader("Access-Control-Allow-Methods", "POST");
    res.setHeader("Access-Control-Allow-Headers", "content-type, x-api-key");
    res.setHeader("Access-Control-Max-Age", "86400");
    res.status(204).end();
    return;
  }
  next();
}
