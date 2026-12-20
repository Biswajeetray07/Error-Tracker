// Acceptance test for logs + cross-service correlation (C3, C5).
// Needs the API (npm run dev) and the worker (npm run worker) running.
//
//   npm run test:correlation
//
// Simulates one checkout request going through two services:
//   api (receives the request) -> payments (crashes)
// plus unrelated log lines from another request, then checks that the
// context endpoint returns exactly the right logs.
import { randomBytes, randomUUID } from "node:crypto";
import { config } from "../src/config.js";
import { connectDB, disconnectDB } from "../src/db.js";
import { AlertModel, EventModel, IssueModel, LogEntryModel, ProjectModel, UserModel } from "../src/models/index.js";
import { SessionClient } from "./lib/client.js";
import { processLogs } from "../src/processing/process-logs.js";
import { LogsPayloadSchema } from "../src/ingest/schemas.js";

const BASE = `http://localhost:${config.PORT}`;

/** POST like the SDK will: on 429/503 wait for Retry-After and resend. */
async function post(path: string, apiKey: string, body: object) {
  for (let attempt = 0; attempt < 20; attempt++) {
    const res = await fetch(`${BASE}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": apiKey },
      body: JSON.stringify(body),
    });
    if (res.status === 202) return;
    if (res.status === 429 || res.status === 503) {
      await new Promise((r) => setTimeout(r, Number(res.headers.get("retry-after") ?? 1) * 1000));
      continue;
    }
    throw new Error(`${path} answered ${res.status}: ${await res.text()}`);
  }
  throw new Error("Gave up after 20 retries");
}

async function waitFor(what: string, condition: () => Promise<boolean>, timeoutMs = 30_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await condition()) return;
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Timed out waiting for ${what}. Is the worker running?`);
}

async function main() {
  await connectDB();

  // A logged-in dashboard user who owns the test project
  const owner = new SessionClient();
  const email = `correlation-test-${Date.now()}@example.com`;
  const signup = await owner.post("/api/auth/signup", { email, name: "Test", password: "correct-horse-battery" });
  if (signup.status !== 201) throw new Error(`Signup failed (${signup.status}): ${JSON.stringify(signup.body)}`);

  const project = await ProjectModel.create({
    name: `correlation-test-${Date.now()}`,
    ownerId: signup.body.user.id,
    apiKey: `tw_test_${randomBytes(16).toString("hex")}`,
  });
  const projectId = project._id;
  const results: { check: string; expected: unknown; actual: unknown }[] = [];
  const check = (name: string, expected: unknown, actual: unknown) =>
    results.push({ check: name, expected, actual });

  try {
    const checkoutRequest = `req_${randomUUID()}`;
    const otherRequest = `req_${randomUUID()}`;
    const t0 = Date.now() - 10_000;
    const at = (seconds: number) => new Date(t0 + seconds * 1000).toISOString();

    // --- Logs from the "api" service ---------------------------------------
    await post("/api/v1/logs", project.apiKey, {
      batchId: randomUUID(),
      logs: [
        { timestamp: at(0), level: "info", service: "api", requestId: otherRequest, message: "GET /products" },
        { timestamp: at(1), level: "info", service: "api", requestId: checkoutRequest, message: "POST /checkout received" },
        { timestamp: at(2), level: "info", service: "api", requestId: checkoutRequest, message: "Cart 991 has 3 items" },
        { timestamp: at(3), level: "info", service: "api", requestId: checkoutRequest, message: "Calling payments service" },
      ],
    });

    // --- Logs from the "payments" service (sent TWICE: an SDK retry) --------
    const paymentsBatch = {
      batchId: randomUUID(),
      logs: [
        { timestamp: at(0.5), level: "info", service: "payments", requestId: otherRequest, message: "Health check ok" },
        { timestamp: at(1.5), level: "debug", service: "payments", requestId: otherRequest, message: "Refreshed exchange rates" },
        { timestamp: at(4), level: "info", service: "payments", requestId: checkoutRequest, message: "Charging card for order 991" },
        { timestamp: at(4.5), level: "warn", service: "payments", requestId: checkoutRequest, message: "Coupon lookup returned nothing" },
      ],
    };
    await post("/api/v1/logs", project.apiKey, paymentsBatch);
    await post("/api/v1/logs", project.apiKey, paymentsBatch);

    // --- The crash, in "payments" ------------------------------------------
    await post("/api/v1/events", project.apiKey, {
      eventId: randomUUID(),
      timestamp: at(5),
      platform: "node",
      exception: { type: "TypeError", message: "Cannot read properties of undefined (reading 'discount')" },
      stacktrace: [{ function: "applyCoupon", file: "/app/src/payments/coupon.ts", line: 12, column: 3, inApp: true }],
      service: "payments",
      requestId: checkoutRequest,
      release: "shop@1.4.2",
    });

    await waitFor("event", async () => (await EventModel.countDocuments({ projectId })) === 1);
    await waitFor("logs", async () => (await LogEntryModel.countDocuments({ projectId })) >= 8);
    await new Promise((r) => setTimeout(r, 1000)); // let a duplicate batch (if any) land

    check("Re-sent log batch stored once (8 lines, not 12)", 8, await LogEntryModel.countDocuments({ projectId }));

    // --- Ask the dashboard API for the crash's context (logged in as owner) --
    const event = await EventModel.findOne({ projectId }).lean();
    const anonymous = await fetch(`${BASE}/api/dashboard/projects/${projectId}/events/${event!._id}/context`);
    check("Context endpoint without login -> 401", 401, anonymous.status);

    const res = await owner.get(`/api/dashboard/projects/${projectId}/events/${event!._id}/context`);
    check("Context endpoint answers 200", 200, res.status);
    const ctx = res.body as {
      services: string[];
      requestLogs: { message: string; service: string; requestId: string; timestamp: string }[];
      recentLogs: { message: string; service: string; timestamp: string }[];
    };

    check("C5: services in this request", "api,payments", [...ctx.services].sort().join(","));
    check("C5: request logs = 3 from api + 2 from payments", 5, ctx.requestLogs.length);
    check(
      "C5: request logs contain only this request",
      true,
      ctx.requestLogs.every((l) => l.requestId === checkoutRequest),
    );
    check(
      "C5: request logs in time order across services",
      "POST /checkout received > Cart 991 has 3 items > Calling payments service > Charging card for order 991 > Coupon lookup returned nothing",
      ctx.requestLogs.map((l) => l.message).join(" > "),
    );
    check(
      "C3: recent logs = the 4 payments lines before the crash, oldest first",
      "Health check ok > Refreshed exchange rates > Charging card for order 991 > Coupon lookup returned nothing",
      ctx.recentLogs.map((l) => l.message).join(" > "),
    );
    check("C3: recent logs only from the crashing service", true, ctx.recentLogs.every((l) => l.service === "payments"));

    // --- Edge cases ----------------------------------------------------------
    const missing = await owner.get(`/api/dashboard/projects/${projectId}/events/507f1f77bcf86cd799439011/context`);
    check("Unknown event -> 404", 404, missing.status);
    const garbage = await owner.get(`/api/dashboard/projects/${projectId}/events/not-an-id/context`);
    check("Invalid event id -> 404", 404, garbage.status);
    const otherProject = await owner.get(`/api/dashboard/projects/507f1f77bcf86cd799439011/events/${event!._id}/context`);
    check("Event of another project -> 404", 404, otherProject.status);
    const readWithSdkKey = await fetch(`${BASE}/api/v1/events/${event!._id}`, { headers: { "x-api-key": project.apiKey } });
    check("SDK key cannot read data (no read routes under /api/v1)", 404, readWithSdkKey.status);

    // --- Database-level idempotency for logs ----------------------------------
    const jobId = `${projectId}_${randomUUID()}`;
    const data = {
      projectId: projectId.toString(),
      logs: LogsPayloadSchema.parse({
        logs: [
          { timestamp: at(6), level: "info", service: "api", message: "retry test 1" },
          { timestamp: at(6), level: "info", service: "api", message: "retry test 2" },
        ],
      }).logs,
      receivedAt: new Date().toISOString(),
    };
    const firstRun = await processLogs(jobId, data);
    const retryRun = await processLogs(jobId, data);
    check("Logs job processed twice (worker retry): first run stores", 2, firstRun);
    check("Logs job processed twice (worker retry): retry stores", 0, retryRun);
  } finally {
    await Promise.all([
      LogEntryModel.deleteMany({ projectId }),
      EventModel.deleteMany({ projectId }),
      IssueModel.deleteMany({ projectId }),
      ProjectModel.deleteOne({ _id: projectId }),
      AlertModel.deleteMany({ projectId }),
      UserModel.deleteOne({ email }),
    ]);
    await disconnectDB();
  }

  let failed = 0;
  for (const r of results) {
    const ok = r.expected === r.actual;
    if (!ok) failed++;
    console.log(`${ok ? "PASS" : "FAIL"}  ${r.check}: expected ${JSON.stringify(r.expected)}, got ${JSON.stringify(r.actual)}`);
  }
  console.log(failed ? `\n${failed} check(s) FAILED` : "\nAll checks passed");
  process.exitCode = failed ? 1 : 0;
}

main().catch(async (err) => {
  console.error(err.message ?? err);
  process.exitCode = 1;
  await disconnectDB();
});
