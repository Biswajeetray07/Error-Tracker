import type { CookieOptions, NextFunction, Request, Response } from "express";
import { config } from "../config.js";
import { authRepository } from "./auth.repository.js";
import { authService, RefreshSessionError } from "./auth.service.js";
import { toAuthUserDTO, toLoginResponseDTO, toRefreshTokenResponseDTO, type LoginResult } from "./auth.dto.js";
import { UnauthorizedError } from "./errors.js";

const REFRESH_COOKIE = "refreshToken";
/** The refresh cookie is only sent to /api/auth (refresh, logout): never with other requests */
const REFRESH_COOKIE_PATH = "/api/auth";

/**
 * Refresh cookie options. maxAge comes from the refresh JWT's own expiry (which also equals the
 * session's expiresAt), so cookie, token and session expire together.
 */
function refreshCookieOptions(expiresAt: Date): CookieOptions {
  return {
    httpOnly: true,
    secure: config.NODE_ENV === "production",
    sameSite: "lax",
    path: REFRESH_COOKIE_PATH,
    maxAge: Math.max(0, expiresAt.getTime() - Date.now()),
  };
}

function clearRefreshCookie(res: Response): void {
  res.clearCookie(REFRESH_COOKIE, {
    path: REFRESH_COOKIE_PATH,
    httpOnly: true,
    secure: config.NODE_ENV === "production",
    sameSite: "lax",
  });
}

function readRefreshCookie(req: Request): string | undefined {
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === REFRESH_COOKIE) return decodeURIComponent(rest.join("="));
  }
  return undefined;
}

const sessionMeta = (req: Request) => ({ userAgent: req.headers["user-agent"] ?? null, ipAddress: req.ip ?? null });

/**
 * Completes a sign-in (login, verify): the refresh token goes ONLY into the HttpOnly cookie;
 * the JSON body carries the access token and the user.
 */
function sendSignedIn(res: Response, result: LoginResult): void {
  res.cookie(REFRESH_COOKIE, result.refreshToken, refreshCookieOptions(result.refreshTokenExpiresAt));
  res.status(200).json(toLoginResponseDTO(result.accessToken, result.user));
}

/** Express 5 passes errors thrown in async handlers to the error handler (app.ts) */
export const authController = {
  /** POST /api/auth/register: starts a pending sign-up, emails a code (201 + registration token) */
  register: async (req: Request, res: Response) => {
    res.status(201).json(await authService.register(req.body));
  },

  /** POST /api/auth/resend-verification: a new code for the sign-up behind the registration token */
  resendVerification: async (req: Request, res: Response) => {
    res.json(await authService.resendVerification(req.body));
  },

  /** POST /api/auth/verify: checks the code, creates the verified account, signs in */
  verifyEmail: async (req: Request, res: Response) => {
    sendSignedIn(res, await authService.verifyEmail(req.body, sessionMeta(req)));
  },

  /** POST /api/auth/login: refresh token in the HttpOnly cookie, access token in the JSON */
  login: async (req: Request, res: Response) => {
    sendSignedIn(res, await authService.login(req.body, sessionMeta(req)));
  },

  /** POST /api/auth/refresh: rotates the refresh token, returns a new access token */
  refresh: async (req: Request, res: Response, next: NextFunction) => {
    try {
      const refreshToken = readRefreshCookie(req);
      if (!refreshToken) throw new UnauthorizedError("Refresh token is required");

      const result = await authService.refreshSession(refreshToken, sessionMeta(req));
      res.cookie(REFRESH_COOKIE, result.refreshToken, refreshCookieOptions(result.refreshTokenExpiresAt));
      res.json(toRefreshTokenResponseDTO(result.accessToken));
    } catch (error) {
      // Clear only a cookie that can never succeed again. Concurrency losers, a missing cookie
      // and infrastructure errors keep it: clearing could delete the cookie a concurrent
      // winning request just rotated.
      if (error instanceof RefreshSessionError && error.invalidatesCookie) clearRefreshCookie(res);
      next(error);
    }
  },

  /** POST /api/auth/logout: revokes this device's session, clears the cookie (always succeeds) */
  logout: async (req: Request, res: Response) => {
    const result = await authService.logout(readRefreshCookie(req));
    clearRefreshCookie(res);
    res.json(result);
  },

  /** POST /api/auth/forgot-password: emails a reset code if the account exists (same answer either way) */
  forgotPassword: async (req: Request, res: Response) => {
    res.json(await authService.forgotPassword(req.body));
  },

  /** POST /api/auth/reset-password: checks the code, sets the new password, signs out every device */
  resetPassword: async (req: Request, res: Response) => {
    res.json(await authService.resetPassword(req.body));
  },

  /** PATCH /api/auth/change-password (signed in): new password, signs out every device */
  changePassword: async (req: Request, res: Response) => {
    if (!req.user) throw new UnauthorizedError("User is not authenticated");
    const result = await authService.changePassword(req.user.id, req.body);
    clearRefreshCookie(res);
    res.json(result);
  },

  /** GET /api/auth/me (signed in): who is signed in */
  me: async (req: Request, res: Response) => {
    const user = req.user ? await authRepository.findUserForAuth(req.user.id) : null;
    if (!user) throw new UnauthorizedError("User no longer exists");
    res.json({ user: { ...toAuthUserDTO(user), role: user.role } });
  },
};
