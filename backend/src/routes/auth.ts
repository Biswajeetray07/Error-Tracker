import { Router, type Request } from "express";
import { z } from "zod";
import { burnPasswordCheck, hashPassword, verifyPassword } from "../auth/password.js";
import { endSession, sessionUserId, startSession } from "../auth/session.js";
import { formatIssues } from "../ingest/schemas.js";
import { UserModel } from "../models/index.js";
import { isRedisReady, redis } from "../redis.js";

/** Dashboard login. Routes: /api/auth/signup, /login, /logout, /me */
export const authRouter = Router();

const SignupSchema = z.object({
  email: z.email().max(254),
  name: z.string().trim().min(1).max(100),
  password: z.string().min(8, "Password must be at least 8 characters").max(200),
});

const LoginSchema = z.object({
  email: z.email().max(254),
  password: z.string().min(1).max(200),
});

/** Public fields only: never send passwordHash. */
function publicUser(user: { _id: unknown; email: string; name: string }) {
  return { id: String(user._id), email: user.email, name: user.name };
}

// --- Brute-force protection: 10 failed logins per email + IP per 15 minutes --
const MAX_FAILED_LOGINS = 10;
const LOCKOUT_SECONDS = 15 * 60;

function loginKey(req: Request, email: string) {
  return `login-fail:${req.ip}:${email.toLowerCase()}`;
}

async function tooManyFailures(req: Request, email: string): Promise<boolean> {
  if (!isRedisReady()) return false; // can't count without Redis; don't lock everyone out
  const failures = Number((await redis.get(loginKey(req, email))) ?? 0);
  return failures >= MAX_FAILED_LOGINS;
}

async function recordFailure(req: Request, email: string) {
  if (!isRedisReady()) return;
  const key = loginKey(req, email);
  await redis.multi().incr(key).expire(key, LOCKOUT_SECONDS).exec();
}

// --- Routes ----------------------------------------------------------------------

authRouter.post("/signup", async (req, res) => {
  const parsed = SignupSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid signup details", issues: formatIssues(parsed.error) });
    return;
  }
  const { email, name, password } = parsed.data;

  if (await UserModel.exists({ email: email.toLowerCase() })) {
    res.status(409).json({ error: "An account with this email already exists" });
    return;
  }

  let user;
  try {
    user = await UserModel.create({ email, name, passwordHash: await hashPassword(password) });
  } catch (err) {
    // Two signups with the same email at the same moment: unique index wins.
    if ((err as { code?: number }).code === 11000) {
      res.status(409).json({ error: "An account with this email already exists" });
      return;
    }
    throw err;
  }

  await startSession(res, user._id.toString());
  res.status(201).json({ user: publicUser(user) });
});

authRouter.post("/login", async (req, res) => {
  const parsed = LoginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid login details", issues: formatIssues(parsed.error) });
    return;
  }
  const { email, password } = parsed.data;

  if (await tooManyFailures(req, email)) {
    res.set("Retry-After", String(LOCKOUT_SECONDS)).status(429).json({
      error: "Too many failed logins. Try again in 15 minutes.",
    });
    return;
  }

  const user = await UserModel.findOne({ email: email.toLowerCase() }).select("+passwordHash");
  let ok = false;
  if (user) {
    ok = await verifyPassword(password, user.passwordHash);
  } else {
    await burnPasswordCheck(password);
  }

  if (!user || !ok) {
    await recordFailure(req, email);
    // Same message for "no such email" and "wrong password".
    res.status(401).json({ error: "Wrong email or password" });
    return;
  }

  await redis.del(loginKey(req, email)).catch(() => {});
  await startSession(res, user._id.toString());
  res.json({ user: publicUser(user) });
});

authRouter.post("/logout", (_req, res) => {
  endSession(res);
  res.json({ ok: true });
});

authRouter.get("/me", async (req, res) => {
  const userId = await sessionUserId(req);
  const user = userId ? await UserModel.findById(userId).lean() : null;
  if (!user) {
    res.status(401).json({ error: "Not logged in" });
    return;
  }
  res.json({ user: publicUser(user) });
});
