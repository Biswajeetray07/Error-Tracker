import type { NextFunction, Request, RequestHandler, Response } from "express";
import { config } from "../config.js";
import { TooManyRequestsError } from "./errors.js";
import { logger } from "./logger.js";

// SEC-01: fixed-window counters in this process's memory (a restart clears them).

export interface RateLimiterOptions {
  windowMs: number;
  max: number;
  /** Most keys kept at once; the oldest windows are dropped first */
  maxKeys?: number;
  now?: () => number;
}

export type RateLimitResult = { allowed: true; remaining: number } | { allowed: false; retryAfterSeconds: number };

interface Window {
  count: number;
  resetAt: number;
}

const DEFAULT_MAX_KEYS = 10_000;

export class FixedWindowRateLimiter {
  private readonly windows = new Map<string, Window>();
  private readonly windowMs: number;
  private readonly max: number;
  private readonly maxKeys: number;
  private readonly now: () => number;

  constructor(options: RateLimiterOptions) {
    if (!Number.isInteger(options.windowMs) || options.windowMs <= 0) {
      throw new Error("windowMs must be a positive integer");
    }
    if (!Number.isInteger(options.max) || options.max <= 0) {
      throw new Error("max must be a positive integer");
    }
    const maxKeys = options.maxKeys ?? DEFAULT_MAX_KEYS;
    if (!Number.isInteger(maxKeys) || maxKeys <= 0) {
      throw new Error("maxKeys must be a positive integer");
    }
    this.windowMs = options.windowMs;
    this.max = options.max;
    this.maxKeys = maxKeys;
    this.now = options.now ?? Date.now;
  }

  /** Counts one request for `key` */
  hit(key: string): RateLimitResult {
    const now = this.now();
    let window = this.windows.get(key);

    if (window === undefined || window.resetAt <= now) {
      if (window !== undefined) this.windows.delete(key);
      this.makeRoom(now);
      window = { count: 0, resetAt: now + this.windowMs };
      this.windows.set(key, window);
    }

    window.count += 1;
    if (window.count > this.max) {
      return { allowed: false, retryAfterSeconds: Math.ceil((window.resetAt - now) / 1000) };
    }
    return { allowed: true, remaining: this.max - window.count };
  }

  reset(): void {
    this.windows.clear();
  }

  get size(): number {
    return this.windows.size;
  }

  private makeRoom(now: number): void {
    if (this.windows.size < this.maxKeys) return;
    for (const [key, window] of this.windows) {
      if (window.resetAt <= now) this.windows.delete(key);
    }
    while (this.windows.size >= this.maxKeys) {
      const oldest = this.windows.keys().next();
      if (oldest.done) break;
      this.windows.delete(oldest.value);
    }
  }
}

/**
 * Route-level rate limit on top of FixedWindowRateLimiter. `key` derives the counting key from
 * the request; null skips limiting for that request. Over the limit: a TooManyRequestsError
 * (429 + Retry-After). Never depends on whether an account exists.
 * On unless AUTH_RATE_LIMIT_ENABLED is "false"; `enabled` overrides that (tests of the limiter).
 */
export interface RateLimitMiddlewareOptions extends RateLimiterOptions {
  /** Short label for logs, e.g. "login:ip" */
  name: string;
  key: (req: Request, res: Response) => string | null;
  enabled?: boolean;
}

export type RateLimitMiddleware = RequestHandler & { limiter: FixedWindowRateLimiter };

export function rateLimit(options: RateLimitMiddlewareOptions): RateLimitMiddleware {
  const { name, key, enabled, ...limiterOptions } = options;
  const limiter = new FixedWindowRateLimiter(limiterOptions);

  const middleware = (req: Request, res: Response, next: NextFunction): void => {
    if (!(enabled ?? config.AUTH_RATE_LIMIT_ENABLED)) {
      next();
      return;
    }
    const limitKey = key(req, res);
    if (limitKey === null) {
      next();
      return;
    }
    const result = limiter.hit(limitKey);
    if (result.allowed) {
      next();
      return;
    }
    // Safe metadata only: never the key, which can contain an email address or IP
    logger.warn({ limiter: name, method: req.method, path: req.path }, "Rate limit exceeded");
    next(new TooManyRequestsError(result.retryAfterSeconds));
  };

  return Object.assign(middleware, { limiter });
}

/** Client address as Express resolves it (honours `trust proxy`, see TRUST_PROXY) */
export function clientIp(req: Request): string {
  return req.ip ?? req.socket.remoteAddress ?? "unknown";
}

/** Normalized email from the validated body (see validate.ts), or null. Use after validate(). */
export function validatedEmail(res: Response): string | null {
  return validatedBodyField(res, "email");
}

/** A string field of the validated body, or null when it is missing. Use after validate(). */
export function validatedBodyField(res: Response, field: string): string | null {
  const body = res.locals["body"] as Record<string, unknown> | undefined;
  const value = body?.[field];
  return typeof value === "string" ? value : null;
}
