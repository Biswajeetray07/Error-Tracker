import type { Request, Response } from "express";
import { SignJWT, jwtVerify } from "jose";
import { config } from "../config.js";

// Login session = a signed JWT in an httpOnly cookie.
// - httpOnly: page JavaScript can't read it (an XSS bug can't steal it).
// - SameSite=Lax: other websites can't make the browser send it with a POST
//   (protects resolve / rotate-key / etc. from cross-site requests).
// - Secure in production: only sent over HTTPS.

export const SESSION_COOKIE = "tw_session";
const SESSION_DAYS = 7;
const secret = new TextEncoder().encode(config.JWT_SECRET);

export async function startSession(res: Response, userId: string) {
  const token = await new SignJWT({})
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(userId)
    .setIssuedAt()
    .setExpirationTime(`${SESSION_DAYS}d`)
    .sign(secret);

  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: config.NODE_ENV === "production",
    maxAge: SESSION_DAYS * 24 * 3600 * 1000,
    path: "/",
  });
}

export function endSession(res: Response) {
  res.clearCookie(SESSION_COOKIE, { path: "/" });
}

function readCookie(req: Request, name: string): string | undefined {
  const header = req.headers.cookie;
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return decodeURIComponent(rest.join("="));
  }
  return undefined;
}

/** The logged-in user's id, or null if there is no valid session. */
export async function sessionUserId(req: Request): Promise<string | null> {
  const token = readCookie(req, SESSION_COOKIE);
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, secret, { algorithms: ["HS256"] });
    return payload.sub ?? null;
  } catch {
    return null; // expired, tampered with, or signed with another secret
  }
}
