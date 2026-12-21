import { z } from "zod";
import { LOG_LEVELS } from "../models/log-entry.js";

// Payload contracts between the SDK and the API. The SDK (Phase 6/7) must send
// exactly these shapes.
//
// Long strings are truncated instead of rejected: an error tracker should never
// drop a crash report just because a message was too long.

const text = (max: number) =>
  z.string().transform((s) => (s.length > max ? `${s.slice(0, max)}…` : s));

const isoDate = z.iso.datetime({ offset: true });

export const FrameSchema = z.object({
  function: text(256).optional(),
  file: text(512).optional(),
  line: z.number().int().nonnegative().optional(),
  column: z.number().int().nonnegative().optional(),
  /** true = the app's own code; false = node_modules / runtime */
  inApp: z.boolean().default(false),
  /** Source lines around `line` (SDK sends up to 11: 5 before, the line, 5 after) */
  context: z.array(text(500)).max(11).optional(),
  /** Line number of context[0], so the dashboard can highlight `line` */
  contextStart: z.number().int().positive().optional(),
});

export const BreadcrumbSchema = z.object({
  timestamp: isoDate,
  /** e.g. "click", "navigation", "fetch", "console", "custom" */
  category: text(64),
  message: text(1000).optional(),
  level: z.enum(LOG_LEVELS).optional(),
  data: z.record(z.string(), z.unknown()).optional(),
});

export const EventPayloadSchema = z.object({
  /** UUID made by the SDK. The same id is re-sent on retries: idempotency key. */
  eventId: z.uuid(),
  timestamp: isoDate,
  platform: z.enum(["node", "browser"]),
  exception: z.object({
    type: text(200),
    message: text(8000),
  }),
  /** Innermost frame first. Capped at 100 frames (deep recursion). */
  stacktrace: z
    .array(FrameSchema)
    .default([])
    .transform((frames) => frames.slice(0, 100)),
  release: text(128).optional(),
  environment: text(64).optional(),
  service: text(128).optional(),
  requestId: text(128).optional(),
  user: z.record(z.string(), z.unknown()).optional(),
  tags: z.record(z.string().max(64), text(256)).optional(),
  /** Prior actions. Keep the most recent 100. */
  breadcrumbs: z
    .array(BreadcrumbSchema)
    .optional()
    .transform((b) => b?.slice(-100)),
});

export const LogSchema = z.object({
  timestamp: isoDate,
  level: z.enum(LOG_LEVELS),
  message: text(8000),
  requestId: text(128).optional(),
  service: text(128).optional(),
  release: text(128).optional(),
  attributes: z.record(z.string(), z.unknown()).optional(),
});

export const LogsPayloadSchema = z.object({
  /** Optional UUID per batch; a retried batch with the same id is ignored. */
  batchId: z.uuid().optional(),
  logs: z.array(LogSchema).min(1).max(500),
});

export type EventPayload = z.infer<typeof EventPayloadSchema>;
export type LogPayload = z.infer<typeof LogSchema>;
export type LogsPayload = z.infer<typeof LogsPayloadSchema>;

/** Turn a zod error into a short list a developer can read. */
export function formatIssues(error: z.ZodError) {
  return error.issues.slice(0, 20).map((i) => ({
    path: i.path.join("."),
    message: i.message,
  }));
}
