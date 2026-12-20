import type { NextFunction, Request, Response } from "express";
import { config } from "../config.js";
import { isRedisReady, redis } from "../redis.js";

/**
 * Per-project rate limit: a counter per project per second in Redis
 * (fixed window). Stops one runaway app from flooding the queue for everyone.
 * Must run after apiKeyAuth (needs req.projectId).
 */
export async function projectRateLimit(req: Request, res: Response, next: NextFunction) {
  // Redis down: we can't count, and we couldn't queue the event either.
  // Answer 503 right away so the SDK backs off and retries.
  if (!isRedisReady()) {
    res.set("Retry-After", "5").status(503).json({ error: "Ingestion temporarily unavailable" });
    return;
  }

  const second = Math.floor(Date.now() / 1000);
  const key = `ratelimit:${req.projectId}:${second}`;

  let count: number;
  try {
    const result = await redis.multi().incr(key).expire(key, 2).exec();
    count = Number(result?.[0]?.[1] ?? 0);
  } catch {
    // Redis is down: we couldn't queue the event anyway.
    res.set("Retry-After", "5").status(503).json({ error: "Ingestion temporarily unavailable" });
    return;
  }

  if (count > config.RATE_LIMIT_PER_SECOND) {
    res.set("Retry-After", "1").status(429).json({ error: "Rate limit exceeded" });
    return;
  }
  next();
}
