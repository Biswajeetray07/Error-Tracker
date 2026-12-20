// End-to-end test of the Node SDK (C1, C3, C5, source lines for C10).
// Needs 4 processes running: backend API (npm run dev), worker (npm run worker),
// and in demo-app/: npm run payments, npm run api.
//
//   npm run test:sdk
//
// It calls the demo api like a real user would. Nothing is sent to Tracewise by
// this script: everything it checks was sent by the SDK inside the demo services.
import { randomUUID } from "node:crypto";
import { connectDB, disconnectDB } from "../src/db.js";
import { EventModel } from "../src/models/index.js";
import { getEventContext } from "../src/services/event-context.js";
import { Checks } from "./lib/client.js";

const DEMO_API = process.env["DEMO_API_URL"] ?? "http://localhost:5001";

type Frame = { function?: string; file?: string; line?: number; inApp?: boolean; context?: string[]; contextStart?: number };

async function callDemo(path: string, init: RequestInit = {}) {
  try {
    return await fetch(`${DEMO_API}${path}`, init);
  } catch {
    throw new Error(`Cannot reach the demo api at ${DEMO_API}. In demo-app/, run "npm run payments" and "npm run api".`);
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Poll until the worker has stored the event the SDK sent for this request. */
async function findEvent(requestId: string, service: string) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const event = await EventModel.findOne({ requestId, service }).lean();
    if (event) return event;
    await sleep(300);
  }
  throw new Error(`Timed out waiting for the ${service} event of ${requestId}. Are the API, worker and both demo services running?`);
}

async function main() {
  await connectDB();
  const c = new Checks();

  // --- 1. One checkout: api -> payments -> crash -----------------------------
  const requestId = `req_e2e_${randomUUID()}`;
  const res = await callDemo("/checkout", {
    method: "POST",
    headers: { "content-type": "application/json", "x-request-id": requestId },
    body: JSON.stringify({ userId: "user_e2e" }),
  });
  c.check("Demo api answers 502 (payments crashed)", 502, res.status);
  c.check("Demo api echoes our x-request-id", requestId, res.headers.get("x-request-id"));

  const event = await findEvent(requestId, "payments");
  const frames = (event.stacktrace ?? []) as unknown as Frame[];
  const top = frames[0];

  c.check("C1: crash captured with type", "TypeError", event.exceptionType);
  c.check("C1: message", "Cannot read properties of undefined (reading 'discount')", event.message);
  c.check("C1: platform", "node", event.platform);
  c.check("C1: release sent", true, typeof event.release === "string" && event.release.length > 0);
  c.check("C1: environment", "development", event.environment);
  c.check("C1: user set in the payments route", "user_e2e", (event.user as { id?: string } | undefined)?.id);
  c.check("C5: request ID reached payments through the api's fetch", requestId, event.requestId);

  c.check("Top frame is the bug: function", "applyCoupon", top?.function);
  c.check("Top frame file is relative to the app", "src/checkout/coupon.ts", top?.file);
  c.check("Top frame is in-app", true, top?.inApp);
  c.check(
    "No frame contains an absolute path (user name stays private)",
    true,
    frames.every((f) => !f.file || !/^([A-Za-z]:[\\/]|\/)/.test(f.file)),
  );
  const crashingLine =
    top?.context && top.line && top.contextStart ? top.context[top.line - top.contextStart] : undefined;
  c.check("C10: source lines sent, crashing line points at .discount", true, crashingLine?.includes(".discount") ?? false);

  const crumbs = (event.breadcrumbs ?? []) as { category?: string; message?: string }[];
  c.check(
    "Breadcrumbs include the incoming request",
    true,
    crumbs.some((b) => b.category === "http" && b.message === "POST /charge"),
  );
  c.check(
    "Breadcrumbs include the warning logged before the crash",
    true,
    crumbs.some((b) => b.category === "console" && b.message === "Coupon lookup returned nothing"),
  );

  // --- 2. Logs from both services, linked by the request ID ------------------
  // The api sends its logs every 2 s, so wait for them.
  const expected = [
    "POST /checkout received",
    "Cart 991 has 3 items",
    "Calling payments service",
    "Charging card for order 991",
    "Coupon lookup returned nothing",
  ];
  const context = await (async () => {
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      const ctx = await getEventContext(event.projectId.toString(), event._id.toString());
      const messages = ctx?.requestLogs.map((l) => l.message) ?? [];
      if (ctx && expected.every((m) => messages.includes(m)) && messages.includes("Payments failed with 500")) return ctx;
      await sleep(300);
    }
    throw new Error("Timed out waiting for the logs of both services (the SDK sends logs every 2 s)");
  })();
  const lastRequestLog = context.requestLogs[context.requestLogs.length - 1];
  const lastPaymentsLog = context.recentLogs[context.recentLogs.length - 1];

  c.check("C5: services in this request", "api,payments", [...context.services].sort().join(","));
  c.check(
    "C5: request logs from both services in time order",
    expected.join(" > "),
    context.requestLogs.map((l) => l.message).filter((m) => expected.includes(m)).join(" > "),
  );
  c.check(
    "C5: the api logged the failure after the crash",
    "Payments failed with 500",
    lastRequestLog?.message,
  );
  c.check("C3: payments' last log before the crash", "Coupon lookup returned nothing", lastPaymentsLog?.message);

  // --- 3. An error in an async route of the api -------------------------------
  const asyncRequestId = `req_e2e_async_${randomUUID()}`;
  const asyncRes = await callDemo("/crash/async", { headers: { "x-request-id": asyncRequestId } });
  c.check("Async route error -> 500", 500, asyncRes.status);
  const asyncEvent = await findEvent(asyncRequestId, "api");
  c.check("C1: async route error captured", "RangeError", asyncEvent.exceptionType);
  c.check("C1: async route error keeps its request ID", asyncRequestId, asyncEvent.requestId);

  // --- 4. The same bug again is the same issue (grouping works with SDK frames)
  const again = `req_e2e_${randomUUID()}`;
  await callDemo("/checkout", { method: "POST", headers: { "x-request-id": again } });
  const secondEvent = await findEvent(again, "payments");
  c.check("Same bug twice -> same issue", event.issueId.toString(), secondEvent.issueId.toString());

  await disconnectDB();
  process.exitCode = c.report() ? 1 : 0;
}

main().catch(async (err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
  await disconnectDB();
});
