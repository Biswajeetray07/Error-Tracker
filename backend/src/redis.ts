import { Redis } from "ioredis";
import { config } from "./config.js";

/**
 * Redis connection for the API process (queue producer + rate limiting).
 *
 * When Redis is down, the ingestion routes check isRedisReady() and answer
 * 503 right away, so the SDK retries later instead of the request hanging.
 * maxRetriesPerRequest: 1 makes any command that was already in flight fail
 * quickly too.
 *
 * (The worker uses its own connection with different settings: Phase 4.)
 */
export const redis = new Redis(config.REDIS_URL, {
  maxRetriesPerRequest: 1,
});

// Log state changes once, instead of a stack trace on every reconnect attempt.
let lastState = "";
export function logRedisState(state: string, detail?: string) {
  if (state === lastState) return;
  lastState = state;
  console.log(`Redis ${state}${detail ? ` (${detail})` : ""}`);
}

function describe(err: Error & { code?: string }) {
  return err.code ?? err.message;
}

redis.on("ready", () => logRedisState("connected"));
redis.on("error", (err: Error) => logRedisState("unavailable", describe(err)));

/** For other Redis users (BullMQ queues) so their errors are logged the same way. */
export function onRedisError(err: Error) {
  logRedisState("unavailable", describe(err));
}

export function isRedisReady() {
  return redis.status === "ready";
}
