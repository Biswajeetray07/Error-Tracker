import type { NextFunction, Request, Response } from "express";

/**
 * After authenticate: only admins pass. Everyone else gets 404, so the admin area's
 * existence is not even revealed. Admins = the emails in ADMIN_EMAILS (.env), checked on
 * every request, so removing an email there (and restarting the API) applies at once.
 */
export function requireAdmin(req: Request, res: Response, next: NextFunction) {
  if (req.user?.role !== "admin") {
    res.status(404).json({ error: "Not found" });
    return;
  }
  next();
}
