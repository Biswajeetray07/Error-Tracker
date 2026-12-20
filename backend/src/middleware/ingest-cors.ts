import type { NextFunction, Request, Response } from "express";

/**
 * CORS for the SDK ingestion routes (/api/v1) ONLY, so the browser SDK can
 * send errors from any website to Tracewise.
 *
 * Safe to open to every origin ("*"):
 * - the API key is write-only (it can send events, never read anything), and
 *   it is public anyway: it sits in the web page's JavaScript;
 * - no cookies are involved (no Allow-Credentials);
 * - abuse is capped by the per-project rate limit.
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
