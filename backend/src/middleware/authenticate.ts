import type { NextFunction, Request, Response } from "express";
import { authRepository } from "../auth/auth.repository.js";
import { UnauthorizedError } from "../auth/errors.js";
import { verifyAccessToken } from "../auth/tokens.js";

/**
 * Dashboard requests: needs "Authorization: Bearer <access token>". Verifies the token, loads
 * the user and checks the token's version (a password change, reset or refresh-token reuse
 * makes every older access token stop working). Sets req.user and req.userId; otherwise 401.
 */
export async function authenticate(req: Request, _res: Response, next: NextFunction): Promise<void> {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader) throw new UnauthorizedError("Authorization header is missing");

    const [scheme, token] = authHeader.split(" ");
    if (scheme !== "Bearer" || !token) {
      throw new UnauthorizedError("Invalid authorization format. Format must be: Bearer <token>");
    }

    let payload;
    try {
      payload = verifyAccessToken(token);
    } catch {
      throw new UnauthorizedError("Invalid or expired access token");
    }

    const user = await authRepository.findUserForAuth(payload.userId);
    if (!user) throw new UnauthorizedError("User no longer exists");

    // Disabling also revokes the tokens; this covers a token checked in the same instant
    if (user.disabledAt) throw new UnauthorizedError("This account has been disabled. Contact the administrator.");

    // Reject tokens issued before the user's sessions were revoked
    if (payload.tv !== user.tokenVersion) {
      throw new UnauthorizedError("Access token has been revoked. Please log in again.");
    }

    // tokenVersion is deliberately not exposed on req.user
    req.user = { id: user.id, email: user.email, name: user.name, isEmailVerified: user.isEmailVerified, createdAt: user.createdAt, role: user.role };
    req.userId = user.id;
    next();
  } catch (error) {
    next(error);
  }
}
