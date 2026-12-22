import type { Request, Response } from "express";
import { redis } from "../redis.js";
import { LIVE_CHANNEL_PREFIX } from "./channel.js";

/** A comment line every 25 s keeps proxies (Vite, nginx) from closing a quiet stream */
const HEARTBEAT_MS = 25_000;
/** Streams end after 15 minutes (the access token's lifetime); the dashboard reconnects with a fresh token */
const MAX_STREAM_MS = 15 * 60_000;

/** projectId -> the open streams of that project, in this API process */
const streams = new Map<string, Set<Response>>();
let subscriber: ReturnType<typeof redis.duplicate> | null = null;

/** One Redis subscriber per API process, made when the first dashboard connects */
function ensureSubscriber() {
  if (subscriber) return;
  subscriber = redis.duplicate();
  subscriber.on("error", () => {}); // reported by the main connection
  subscriber.psubscribe(`${LIVE_CHANNEL_PREFIX}*`).catch(() => {});
  subscriber.on("pmessage", (_pattern: string, channel: string, message: string) => {
    const open = streams.get(channel.slice(LIVE_CHANNEL_PREFIX.length));
    if (!open) return;
    for (const res of open) res.write(`event: update\ndata: ${message}\n\n`);
  });
}

/**
 * GET /api/dashboard/projects/:projectId/live: a Server-Sent Events stream of the
 * project's live updates (login and project ownership are checked before this runs).
 */
export function openLiveStream(req: Request, res: Response) {
  const projectId = req.projectId!;
  ensureSubscriber();

  res.status(200).set({
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    // nginx (Docker): pass each message on at once instead of buffering the response
    "X-Accel-Buffering": "no",
  });
  res.flushHeaders();
  // Reconnect after 5 s if the stream drops; then say "connected"
  res.write(`retry: 5000\nevent: ready\ndata: {}\n\n`);

  let open = streams.get(projectId);
  if (!open) streams.set(projectId, (open = new Set()));
  open.add(res);

  const heartbeat = setInterval(() => res.write(": ping\n\n"), HEARTBEAT_MS);
  const limit = setTimeout(() => res.end(), MAX_STREAM_MS);

  req.on("close", () => {
    clearInterval(heartbeat);
    clearTimeout(limit);
    open.delete(res);
    if (open.size === 0) streams.delete(projectId);
  });
}

