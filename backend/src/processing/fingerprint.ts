import { createHash } from "node:crypto";
import type { EventPayload } from "../ingest/schemas.js";

type Frame = EventPayload["stacktrace"][number];

/** How many frames decide which issue an error belongs to. */
const FINGERPRINT_FRAMES = 5;

/**
 * Make a file path stable across machines, deploys and builds:
 *   C:\app\src\checkout.ts               -> app/src/checkout.ts
 *   /home/deploy/app/src/checkout.ts     -> app/src/checkout.ts
 *   https://cdn.shop.com/js/main.3f9a8c2b.js?v=2 -> js/main.js
 *   /app/node_modules/express/lib/router.js     -> node_modules/express/lib/router.js
 */
export function normalizeFile(file?: string): string {
  if (!file) return "<unknown>";
  let f = file.replace(/\\/g, "/");
  f = f.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i, ""); // protocol + host (http://, file://)
  f = f.replace(/[?#].*$/, ""); // query string / hash
  f = f.replace(/[.-][0-9a-f]{8,}(?=\.\w+$)/i, ""); // bundler content hash: main.3f9a8c2b.js
  const nodeModules = f.lastIndexOf("node_modules/");
  if (nodeModules !== -1) return f.slice(nodeModules);
  // Keep the last 3 path segments: enough to tell files apart, short enough
  // to ignore where the app happens to be installed.
  return f.split("/").filter(Boolean).slice(-3).join("/");
}

/** "async Object.applyCoupon" -> "applyCoupon" */
export function normalizeFunction(fn?: string): string {
  if (!fn) return "<anonymous>";
  const name = fn
    .replace(/^async\s+/, "")
    .replace(/^new\s+/, "")
    .replace(/^(Object|Module)\./, "")
    .trim();
  return name || "<anonymous>";
}

/**
 * Replace values that change between occurrences of the same bug, so
 * "Order 1234 not found" and "Order 5678 not found" match.
 * Only used when there is no stack trace to fingerprint.
 */
export function normalizeMessage(message: string): string {
  return message
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "<uuid>")
    .replace(/\b[0-9a-f]{12,}\b/gi, "<hex>")
    .replace(/\b\d+(\.\d+)?\b/g, "<n>")
    .slice(0, 500);
}

function frameKey(frame: Frame) {
  // No line or column numbers: adding a line above the bug must not create
  // a new issue.
  return `${normalizeFunction(frame.function)}@${normalizeFile(frame.file)}`;
}

export type Fingerprint = {
  fingerprint: string;
  title: string;
  culprit: string | undefined;
};

/**
 * Decide which issue an event belongs to.
 * 1. exception type + top 5 in-app frames (the app's own code), or
 * 2. top 5 frames of any kind, if none are in-app, or
 * 3. exception type + normalized message, if there is no stack trace.
 */
export function computeFingerprint(event: EventPayload): Fingerprint {
  const { type, message } = event.exception;
  const inApp = event.stacktrace.filter((f) => f.inApp);
  const frames = (inApp.length > 0 ? inApp : event.stacktrace).slice(0, FINGERPRINT_FRAMES);

  const basis =
    frames.length > 0
      ? ["frames", type, ...frames.map(frameKey)]
      : ["message", type, normalizeMessage(message)];

  const fingerprint = createHash("sha256").update(basis.join("\n")).digest("hex");

  const firstLine = message.split("\n")[0] ?? "";
  const title = `${type}: ${firstLine}`.slice(0, 200);

  const top = frames[0];
  const culprit = top ? `${normalizeFunction(top.function)} (${normalizeFile(top.file)})` : undefined;

  return { fingerprint, title, culprit };
}
