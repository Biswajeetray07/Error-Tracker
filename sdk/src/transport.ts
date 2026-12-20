// Shared by the Node and browser SDKs: no Node-only imports here.
import { debugLog, sdkWarn } from "./internal-log.js";

// Saved when the module loads, before init() wraps fetch to add request IDs:
// the SDK's own calls must not get breadcrumbs or x-request-id headers.
const nativeFetch: typeof fetch = globalThis.fetch.bind(globalThis);

export interface TransportOptions {
  endpoint: string;
  apiKey: string;
  /** Max items waiting to be sent. Default 1000. */
  maxQueue?: number;
  /** Give up on an item after this many failed tries. Default 10. */
  maxAttempts?: number;
  /** Per-request timeout. Default 10 s. */
  timeoutMs?: number;
  /**
   * "header" (Node, default): `x-api-key` header + JSON content type.
   * "query" (browser): `?key=` + a text/plain body. That is a CORS "simple"
   * request: no preflight round trip, and it also works with sendBeacon.
   */
  apiKeyIn?: "header" | "query";
  /** Browser: let a request finish even if the page is being closed. */
  keepalive?: boolean;
}

/** Browsers refuse keepalive requests over 64 KiB (all in flight together) */
const KEEPALIVE_MAX_BYTES = 60_000;

type Kind = "event" | "logs";

interface Item {
  kind: Kind;
  path: string;
  /** JSON, made when the item is queued: later changes to objects do not leak in */
  body: string;
  attempts: number;
}

type Outcome = { done: true } | { done: false; retryInMs: number };

/**
 * Sends events and log batches to the Tracewise API, one request at a time, in
 * the order they were queued (so a crash's logs arrive before the crash).
 *
 * - 2xx: sent.
 * - 429 / 503 / other 5xx / network error: wait (Retry-After if the server
 *   says, else exponential backoff up to 30 s) and send the SAME body again.
 *   Events keep their eventId, log batches their batchId, so a resend after
 *   a lost response is ignored by the server instead of counted twice.
 * - Other 4xx (bad key, invalid payload): retrying cannot help; dropped with
 *   a warning.
 *
 * Never throws into the app: an error tracker must not crash what it watches.
 */
export class Transport {
  private queue: Item[] = [];
  private sending = false;
  private idleWaiters: (() => void)[] = [];
  private warnedStatuses = new Set<number>();
  private readonly maxQueue: number;
  private readonly maxAttempts: number;
  private readonly timeoutMs: number;
  private readonly endpoint: string;

  constructor(private readonly options: TransportOptions) {
    this.endpoint = options.endpoint.replace(/\/+$/, "");
    this.maxQueue = options.maxQueue ?? 1000;
    this.maxAttempts = options.maxAttempts ?? 10;
    this.timeoutMs = options.timeoutMs ?? 10_000;
  }

  /** Queue a payload. Returns false if it could not be turned into JSON. */
  send(kind: Kind, path: string, payload: unknown): boolean {
    let body: string;
    try {
      body = JSON.stringify(payload);
    } catch (err) {
      sdkWarn(`Could not serialize ${kind}, dropped:`, err instanceof Error ? err.message : err);
      return false;
    }

    this.queue.push({ kind, path, body, attempts: 0 });
    if (this.queue.length > this.maxQueue) this.dropOne();
    void this.pump();
    return true;
  }

  /** Items not yet confirmed by the server */
  get pending(): number {
    return this.queue.length;
  }

  /**
   * Wait until everything queued so far is sent (or given up on).
   * Resolves false if `timeoutMs` passes first.
   */
  flush(timeoutMs = 5000): Promise<boolean> {
    if (!this.sending && this.queue.length === 0) return Promise.resolve(true);
    return new Promise((resolve) => {
      const waiter = () => {
        clearTimeout(timer);
        resolve(true);
      };
      // Not unref'd on purpose: while flushing, keep the process alive.
      const timer = setTimeout(() => {
        this.idleWaiters = this.idleWaiters.filter((w) => w !== waiter);
        resolve(false);
      }, timeoutMs);
      this.idleWaiters.push(waiter);
    });
  }

  /**
   * The page is closing: hand every item not already in flight to `beacon`
   * (navigator.sendBeacon), which the browser delivers after the page is gone.
   * No retries are possible then. Returns how many were handed over.
   */
  sendAllWithBeacon(beacon: (url: string, body: string) => boolean): number {
    let handed = 0;
    for (let i = this.sending ? 1 : 0; i < this.queue.length; ) {
      const item = this.queue[i]!;
      if (beacon(this.urlFor(item.path), item.body)) {
        this.queue.splice(i, 1);
        handed++;
      } else {
        i++;
      }
    }
    return handed;
  }

  private urlFor(path: string): string {
    return this.options.apiKeyIn === "query"
      ? `${this.endpoint}${path}?key=${encodeURIComponent(this.options.apiKey)}`
      : `${this.endpoint}${path}`;
  }

  /** Queue full (server down for a long time): drop the oldest logs first, events last. */
  private dropOne() {
    // Index 0 may be in flight right now, so never drop it.
    let index = this.queue.findIndex((item, i) => i > 0 && item.kind === "logs");
    if (index === -1) index = 1;
    const [dropped] = this.queue.splice(index, 1);
    if (dropped) debugLog(`Queue full (${this.maxQueue}), dropped oldest ${dropped.kind}`);
  }

  private async pump() {
    if (this.sending) return;
    this.sending = true;
    try {
      while (this.queue.length > 0) {
        const item = this.queue[0]!;
        const outcome = await this.post(item);

        if (!outcome.done) {
          item.attempts++;
          if (item.attempts < this.maxAttempts) {
            debugLog(`${item.kind} not accepted yet, retrying in ${outcome.retryInMs} ms (try ${item.attempts + 1}/${this.maxAttempts})`);
            await sleep(outcome.retryInMs);
            continue; // same item again
          }
          sdkWarn(`Gave up sending ${item.kind} after ${item.attempts} tries`);
        }
        this.queue.shift();
      }
    } finally {
      this.sending = false;
      const waiters = this.idleWaiters;
      this.idleWaiters = [];
      for (const w of waiters) w();
    }
  }

  private async post(item: Item): Promise<Outcome> {
    const inQuery = this.options.apiKeyIn === "query";
    let res: Response;
    try {
      res = await nativeFetch(this.urlFor(item.path), {
        method: "POST",
        headers: inQuery
          ? { "content-type": "text/plain;charset=UTF-8" }
          : { "content-type": "application/json", "x-api-key": this.options.apiKey },
        body: item.body,
        // AbortSignal.timeout is missing in older browsers (Safari < 16): then no timeout
        ...(typeof AbortSignal.timeout === "function" ? { signal: AbortSignal.timeout(this.timeoutMs) } : {}),
        ...(this.options.keepalive && byteLength(item.body) <= KEEPALIVE_MAX_BYTES ? { keepalive: true } : {}),
      });
    } catch (err) {
      debugLog(`Network error sending ${item.kind}:`, err instanceof Error ? err.message : err);
      return { done: false, retryInMs: backoff(item.attempts) };
    }

    const text = await res.text().catch(() => "");

    if (res.ok) {
      debugLog(`Sent ${item.kind} (${res.status})`);
      return { done: true };
    }

    if (res.status === 429 || res.status >= 500) {
      const retryAfter = parseRetryAfter(res.headers.get("retry-after"));
      return { done: false, retryInMs: retryAfter ?? backoff(item.attempts) };
    }

    // 400 invalid payload, 401 bad API key, 413 too big...: resending will not help.
    if (!this.warnedStatuses.has(res.status)) {
      this.warnedStatuses.add(res.status);
      sdkWarn(`Server rejected ${item.kind} with ${res.status}, dropped. ${text.slice(0, 300)}`);
    }
    return { done: true };
  }
}

/** 1 s, 2 s, 4 s ... capped at 30 s, with ±20% jitter so many apps do not retry in lockstep */
function backoff(attempts: number): number {
  const base = Math.min(30_000, 1000 * 2 ** attempts);
  return Math.round(base * (0.8 + Math.random() * 0.4));
}

/** Retry-After is either seconds ("5") or an HTTP date. Capped at 60 s. */
export function parseRetryAfter(value: string | null): number | undefined {
  if (value === null || value.trim() === "") return undefined;
  const seconds = Number(value);
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - Date.now();
  if (!Number.isFinite(ms)) return undefined;
  return Math.min(60_000, Math.max(0, ms));
}

function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

/**
 * In Node, unref: a pending retry does not keep a finished script running
 * (flush() does, while asked to). Browsers have no unref (timers are numbers).
 */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms) as unknown as { unref?: () => void };
    timer.unref?.();
  });
}
