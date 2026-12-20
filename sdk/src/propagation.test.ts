import http, { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RequestContext } from "./context.js";
import { requestStorage } from "./context.js";
import { patchFetch, patchHttp } from "./propagation.js";

// A downstream service that records the x-request-id it receives
let seen: (string | undefined)[] = [];
let server: Server;
let base: string;

beforeAll(async () => {
  server = createServer((req, res) => {
    seen.push(req.headers["x-request-id"] as string | undefined);
    res.writeHead(req.url?.startsWith("/fail") ? 500 : 200).end("ok");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  patchFetch();
  patchHttp();
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

const newContext = (requestId: string): RequestContext => ({ requestId, breadcrumbs: [] });

function httpGet(url: string, headers: Record<string, string> = {}): Promise<number> {
  return new Promise((resolve, reject) => {
    http.get(url, { headers }, (res) => {
      res.resume();
      res.on("end", () => resolve(res.statusCode ?? 0));
    }).on("error", reject);
  });
}

describe("request ID propagation", () => {
  it("fetch inside a request sends x-request-id", async () => {
    seen = [];
    const ctx = newContext("req_fetch_1");
    await requestStorage.run(ctx, async () => {
      await (await fetch(`${base}/charge`)).text();
    });
    expect(seen).toEqual(["req_fetch_1"]);
  });

  it("fetch outside a request sends no header", async () => {
    seen = [];
    await (await fetch(`${base}/charge`)).text();
    expect(seen).toEqual([undefined]);
  });

  it("keeps an x-request-id the caller set itself", async () => {
    seen = [];
    await requestStorage.run(newContext("req_ignored"), async () => {
      await (await fetch(`${base}/charge`, { headers: { "x-request-id": "req_explicit" } })).text();
    });
    expect(seen).toEqual(["req_explicit"]);
  });

  it("http.get inside a request sends x-request-id", async () => {
    seen = [];
    await requestStorage.run(newContext("req_http_1"), () => httpGet(`${base}/charge`));
    expect(seen).toEqual(["req_http_1"]);
  });

  it("two requests at the same time keep their own IDs", async () => {
    seen = [];
    await Promise.all([
      requestStorage.run(newContext("req_a"), () => httpGet(`${base}/a`)),
      requestStorage.run(newContext("req_b"), async () => (await fetch(`${base}/b`)).text()),
    ]);
    expect([...seen].sort()).toEqual(["req_a", "req_b"]);
  });

  it("records the call as a breadcrumb, without the query string", async () => {
    const ctx = newContext("req_crumbs");
    await requestStorage.run(ctx, async () => {
      await (await fetch(`${base}/fail?token=secret123`)).text();
      await httpGet(`${base}/charge?card=4242`);
    });
    expect(ctx.breadcrumbs.map((b) => b.message)).toEqual([
      `GET ${base}/fail → 500`,
      `GET ${base}/charge → 200`,
    ]);
    expect(ctx.breadcrumbs[0]).toMatchObject({ category: "fetch", level: "error" });
    expect(JSON.stringify(ctx.breadcrumbs)).not.toContain("secret123");
    expect(JSON.stringify(ctx.breadcrumbs)).not.toContain("4242");
  });
});
