import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseRetryAfter, Transport } from "./transport.js";

// A fake Tracewise API: answers each request with the next status in `script`.
interface Received {
  path: string;
  apiKey: string | undefined;
  body: string;
}
let received: Received[] = [];
let script: { status: number; headers?: Record<string, string> }[] = [];
let server: Server;
let endpoint: string;

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      received.push({ path: req.url ?? "", apiKey: req.headers["x-api-key"] as string | undefined, body });
      const next = script.shift() ?? { status: 202 };
      res.writeHead(next.status, next.headers).end("{}");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

function reset(...statuses: { status: number; headers?: Record<string, string> }[]) {
  received = [];
  script = statuses;
}

describe("Transport", () => {
  it("sends with the API key and stops after a 202", async () => {
    reset({ status: 202 });
    const t = new Transport({ endpoint, apiKey: "tw_test" });
    t.send("event", "/api/v1/events", { eventId: "e1" });
    expect(await t.flush(2000)).toBe(true);
    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({ path: "/api/v1/events", apiKey: "tw_test" });
  });

  it("on 429 waits for Retry-After and re-sends the SAME body (same eventId)", async () => {
    reset({ status: 429, headers: { "retry-after": "0" } }, { status: 503, headers: { "retry-after": "0" } }, { status: 202 });
    const t = new Transport({ endpoint, apiKey: "tw_test" });
    t.send("event", "/api/v1/events", { eventId: "e2" });
    expect(await t.flush(3000)).toBe(true);
    expect(received).toHaveLength(3);
    expect(new Set(received.map((r) => r.body)).size).toBe(1);
    expect(t.pending).toBe(0);
  });

  it("drops a payload the server rejects with 400 (retrying cannot help)", async () => {
    reset({ status: 400 });
    const t = new Transport({ endpoint, apiKey: "tw_test" });
    t.send("event", "/api/v1/events", { bad: true });
    expect(await t.flush(2000)).toBe(true);
    expect(received).toHaveLength(1);
    expect(t.pending).toBe(0);
  });

  it("keeps the order: logs queued before an event are sent before it", async () => {
    reset();
    const t = new Transport({ endpoint, apiKey: "tw_test" });
    t.send("logs", "/api/v1/logs", { n: 1 });
    t.send("event", "/api/v1/events", { n: 2 });
    t.send("logs", "/api/v1/logs", { n: 3 });
    await t.flush(2000);
    expect(received.map((r) => JSON.parse(r.body).n)).toEqual([1, 2, 3]);
  });

  it("gives up after maxAttempts", async () => {
    reset(...Array.from({ length: 5 }, () => ({ status: 500, headers: { "retry-after": "0" } })));
    const t = new Transport({ endpoint, apiKey: "tw_test", maxAttempts: 3 });
    t.send("event", "/api/v1/events", {});
    expect(await t.flush(3000)).toBe(true);
    expect(received).toHaveLength(3);
  });

  it("when the queue is full, drops the oldest logs before any event", () => {
    // Unreachable server: nothing gets sent, so the queue fills up
    const t = new Transport({ endpoint: "http://127.0.0.1:1", apiKey: "tw_test", maxQueue: 3 });
    t.send("event", "/api/v1/events", { n: "event-1" });
    t.send("logs", "/api/v1/logs", { n: "logs-1" });
    t.send("event", "/api/v1/events", { n: "event-2" });
    t.send("event", "/api/v1/events", { n: "event-3" });
    const queue = (t as unknown as { queue: { body: string }[] }).queue;
    expect(queue.map((i) => JSON.parse(i.body).n)).toEqual(["event-1", "event-2", "event-3"]);
    queue.splice(0); // stop retrying the unreachable server after this test
  });
});

describe("parseRetryAfter", () => {
  it("reads seconds, HTTP dates, and caps at 60 s", () => {
    expect(parseRetryAfter("5")).toBe(5000);
    expect(parseRetryAfter(null)).toBeUndefined();
    expect(parseRetryAfter("3600")).toBe(60_000);
    const inTenSeconds = new Date(Date.now() + 10_000).toUTCString();
    expect(parseRetryAfter(inTenSeconds)).toBeGreaterThan(8000);
  });
});
