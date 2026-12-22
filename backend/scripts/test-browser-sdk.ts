// Acceptance test for the browser SDK (C2, C7) and CORS on the ingestion API.
//
//   npm run test:browser                  part A + part B (needs you to click in a browser)
//   npm run test:browser -- --skip-click  part A only
//
// Part A (automatic, needs API + worker): the ingestion API accepts what a
//   browser sends (CORS, text/plain body, ?key=), and the dashboard API does
//   not open itself to other websites.
// Part B (real browser, needs also both demo services): you open the demo
//   page and click "Checkout". The test then checks the browser error arrived
//   with its breadcrumbs AND is linked to the backend crash + logs of the same
//   request.
import { randomBytes, randomUUID } from "node:crypto";
import { API_BASE } from "./lib/api-url.js";
import { connectDB, disconnectDB } from "../src/db.js";
import { AlertModel, EventModel, IssueModel, ProjectModel } from "../src/models/index.js";
import { getEventContext } from "../src/services/event-context.js";
import { Checks } from "./lib/client.js";

const BASE = API_BASE;
const PAGE = process.env["DEMO_API_URL"] ?? "http://localhost:5001";
const PAGE_ORIGIN = new URL(PAGE).origin;
const skipClick = process.argv.includes("--skip-click");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Call `fn` until it returns something, or give up after `timeoutMs` (returns null). */
async function poll<T>(fn: () => Promise<T | null | undefined>, timeoutMs: number, everyMs = 300): Promise<T | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await fn();
    if (value) return value;
    await sleep(everyMs);
  }
  return null;
}

type Crumb = { category?: string; message?: string; level?: string; data?: Record<string, unknown> };
type Frame = { function?: string; file?: string; inApp?: boolean };

/** Exactly what the browser SDK sends: text/plain body, key in the URL, no custom headers */
function browserSend(apiKey: string, body: string) {
  return fetch(`${BASE}/api/v1/events?key=${encodeURIComponent(apiKey)}`, {
    method: "POST",
    headers: { "content-type": "text/plain;charset=UTF-8", origin: PAGE_ORIGIN },
    body,
  });
}

async function partA(c: Checks) {
  const project = await ProjectModel.create({
    name: `browser-test-${Date.now()}`,
    apiKey: `tw_test_${randomBytes(16).toString("hex")}`,
  });
  const projectId = project._id;
  // Web pages use the browser key (Phase 16); the schema gives every new project one
  const browserKey = project.browserKey!;

  try {
    // Preflight (sent by browsers when a caller uses x-api-key / JSON content type)
    const preflight = await fetch(`${BASE}/api/v1/events`, {
      method: "OPTIONS",
      headers: {
        origin: PAGE_ORIGIN,
        "access-control-request-method": "POST",
        "access-control-request-headers": "content-type,x-api-key",
      },
    });
    c.check("CORS preflight on /api/v1 -> 204", 204, preflight.status);
    c.check("Preflight allows any origin", "*", preflight.headers.get("access-control-allow-origin"));
    c.check(
      "Preflight allows the x-api-key header",
      true,
      (preflight.headers.get("access-control-allow-headers") ?? "").includes("x-api-key"),
    );

    // A browser-style send
    const eventId = randomUUID();
    const accepted = await browserSend(
      browserKey,
      JSON.stringify({
        eventId,
        timestamp: new Date().toISOString(),
        platform: "browser",
        exception: { type: "TypeError", message: "Cannot read properties of null (reading 'items')" },
        stacktrace: [{ function: "showCart", file: "/app.js", line: 12, column: 9, inApp: true }],
        service: "web",
        breadcrumbs: [{ timestamp: new Date().toISOString(), category: "ui.click", message: "button#broken-cart.btn" }],
      }),
    );
    c.check("text/plain body + ?key= -> 202", 202, accepted.status);
    c.check("Response readable by any page (Allow-Origin *)", "*", accepted.headers.get("access-control-allow-origin"));
    c.check(
      "Retry-After readable by the SDK (exposed)",
      true,
      (accepted.headers.get("access-control-expose-headers") ?? "").toLowerCase().includes("retry-after"),
    );

    const badKey = await browserSend("tw_wrong", "{}");
    c.check("Wrong key -> 401, still readable by the page", "401 *", `${badKey.status} ${badKey.headers.get("access-control-allow-origin")}`);
    const badJson = await browserSend(browserKey, "{ not json");
    c.check("Bad JSON in text/plain -> 400, still readable by the page", "400 *", `${badJson.status} ${badJson.headers.get("access-control-allow-origin")}`);

    // The dashboard must NOT be callable from other websites
    const dashPreflight = await fetch(`${BASE}/api/dashboard/projects`, {
      method: "OPTIONS",
      headers: { origin: "http://evil.test", "access-control-request-method": "GET" },
    });
    c.check("Dashboard API sends no CORS headers", null, dashPreflight.headers.get("access-control-allow-origin"));
    const authCall = await fetch(`${BASE}/api/auth/me`, { headers: { origin: "http://evil.test" } });
    c.check("Auth API sends no CORS headers", null, authCall.headers.get("access-control-allow-origin"));

    // Stored by the worker like any other event
    const stored = await poll(async () => EventModel.findOne({ projectId, eventId }).lean(), 20_000);
    c.check("Browser event stored with platform 'browser'", "browser", stored?.platform);
    c.check(
      "Browser event keeps its click breadcrumb",
      "button#broken-cart.btn",
      ((stored?.breadcrumbs ?? []) as Crumb[])[0]?.message,
    );
  } finally {
    await Promise.all([
      EventModel.deleteMany({ projectId }),
      IssueModel.deleteMany({ projectId }),
      AlertModel.deleteMany({ projectId }),
      ProjectModel.deleteOne({ _id: projectId }),
    ]);
  }
}

async function partB(c: Checks) {
  const startedAt = new Date();
  console.log(`\nPart B: open ${PAGE} in your browser and click the blue "Checkout" button.`);
  console.log("Waiting up to 3 minutes...\n");

  const event = await poll(
    async () =>
      EventModel.findOne({ platform: "browser", message: "Checkout failed with 502", receivedAt: { $gte: startedAt } }).lean(),
    180_000,
    500,
  );
  if (!event) throw new Error(`No browser error arrived. Is the page open at ${PAGE}, and are the API, worker, api and payments running?`);

  const crumbs = (event.breadcrumbs ?? []) as Crumb[];
  const frames = (event.stacktrace ?? []) as unknown as Frame[];

  c.check("C2: browser error captured", "Error: Checkout failed with 502", `${event.exceptionType}: ${event.message}`);
  c.check("C2: platform", "browser", event.platform);
  c.check("C2: service", "web", event.service);
  c.check("C7: release", true, typeof event.release === "string" && event.release.length > 0);
  c.check("C7: environment", "development", event.environment);
  c.check("C7: user", "user_web", (event.user as { id?: string } | undefined)?.id);
  c.check("Stack points at the page's code", "/app.js true", `${frames[0]?.file} ${frames[0]?.inApp}`);

  c.check("C7: click breadcrumb", true, crumbs.some((b) => b.category === "ui.click" && b.message === "button#checkout.btn.primary"));
  c.check("C7: navigation breadcrumb", true, crumbs.some((b) => b.category === "navigation" && (b.message ?? "").endsWith("→ /cart")));
  c.check("C7: console breadcrumb", true, crumbs.some((b) => b.category === "console" && b.message === "Cart has 3 items"));
  const checkoutCrumb = crumbs.find((b) => b.category === "fetch" && (b.message ?? "").startsWith("POST"));
  c.check("C7: fetch breadcrumb with status", `POST ${PAGE_ORIGIN}/checkout → 502`, checkoutCrumb?.message);
  c.check("Browser error carries the checkout's request ID", event.requestId, checkoutCrumb?.data?.["requestId"]);
  c.check("The SDK's own sends are not breadcrumbs", false, JSON.stringify(crumbs).includes("/api/v1/"));

  // Browser -> api -> payments: one request ID across all three
  const requestId = event.requestId ?? "(none)";
  const backendCrash = await poll(async () => EventModel.findOne({ requestId, service: "payments" }).lean(), 15_000);
  c.check("Same request ID on the payments crash (browser -> api -> payments)", "TypeError", backendCrash?.exceptionType);

  let services = "";
  for (let i = 0; i < 40; i++) {
    const ctx = await getEventContext(event.projectId.toString(), event._id.toString());
    services = [...(ctx?.services ?? [])].sort().join(",");
    if (services === "api,payments") break;
    await sleep(500); // backend logs are sent every 2 s
  }
  c.check("Browser error's context shows logs from api + payments", "api,payments", services);
}

async function main() {
  await connectDB();
  const c = new Checks();
  try {
    await partA(c);
    if (!skipClick) {
      try {
        await partB(c);
      } catch (err) {
        // Still print part A's results below
        c.check(`Part B: ${err instanceof Error ? err.message : String(err)}`, "browser event", "none");
      }
    }
  } finally {
    await disconnectDB();
  }
  process.exitCode = c.report() ? 1 : 0;
}

main().catch(async (err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
  await disconnectDB();
});
