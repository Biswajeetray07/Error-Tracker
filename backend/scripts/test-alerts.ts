// Acceptance test for "alerts once per issue" (C6).
// Needs the API (npm run dev) and the worker (npm run worker) running.
//
//   npm run test:alerts
//
// Starts a fake webhook on http://127.0.0.1:4999 that counts every alert it
// receives, points a throw-away project at it, and checks:
//   - a burst of 5,000 crashes of one bug  -> exactly 1 alert
//   - resolved, then crashes in the "fixed" release -> exactly 1 more (regression)
//   - more crashes of the reopened issue   -> no more alerts
//   - webhook down on first try            -> retried, delivered once
import http from "node:http";
import type { Types } from "mongoose";
import { randomBytes, randomUUID } from "node:crypto";
import { config } from "../src/config.js";
import { connectDB, disconnectDB } from "../src/db.js";
import { AlertModel, EventModel, IssueModel, LogEntryModel, ProjectModel } from "../src/models/index.js";

const API = `http://localhost:${config.PORT}/api/v1/events`;
const HOOK_PORT = 4999;
const BURST = 5000;

// --- Fake webhook -------------------------------------------------------------
type Received = { status: number; body: { type?: string; issue?: { title?: string }; previousFix?: string | null } };
const received: Received[] = [];
let failNextRequests = 0;

const hook = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (chunk) => (raw += chunk));
  req.on("end", () => {
    const body = raw ? JSON.parse(raw) : {};
    if (failNextRequests > 0) {
      failNextRequests--;
      received.push({ status: 500, body });
      res.writeHead(500).end("simulated outage");
      return;
    }
    received.push({ status: 200, body });
    res.writeHead(204).end();
  });
});
const delivered = () => received.filter((r) => r.status === 200);

// --- Helpers ------------------------------------------------------------------
type Frame = { function: string; file: string; line: number; column: number; inApp: boolean };
const STACK_A: Frame[] = [{ function: "applyCoupon", file: "/app/src/checkout.ts", line: 42, column: 18, inApp: true }];
const STACK_B: Frame[] = [{ function: "chargeCard", file: "/app/src/payments.ts", line: 88, column: 3, inApp: true }];

function makeEvent(stacktrace: Frame[], release: string) {
  return {
    eventId: randomUUID(),
    timestamp: new Date().toISOString(),
    platform: "node",
    exception: { type: "TypeError", message: "Cannot read properties of undefined (reading 'discount')" },
    stacktrace,
    release,
    service: "api",
  };
}

/** Send like the SDK will: on 429/503 wait for Retry-After and resend. */
async function send(apiKey: string, body: object) {
  for (let attempt = 0; attempt < 30; attempt++) {
    const res = await fetch(API, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": apiKey },
      body: JSON.stringify(body),
    });
    if (res.status === 202) return;
    if (res.status === 429 || res.status === 503) {
      await new Promise((r) => setTimeout(r, Number(res.headers.get("retry-after") ?? 1) * 1000));
      continue;
    }
    throw new Error(`API answered ${res.status}: ${await res.text()}`);
  }
  throw new Error("Gave up after 30 retries");
}

async function sendMany(apiKey: string, bodies: object[]) {
  for (let i = 0; i < bodies.length; i += 50) {
    await Promise.all(bodies.slice(i, i + 50).map((b) => send(apiKey, b)));
  }
}

async function waitUntil(what: string, condition: () => Promise<boolean> | boolean, timeoutMs = 120_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await condition()) return;
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Timed out waiting for ${what}. Are the API and worker running?`);
}

/** Wait for the worker to store `count` events, then give alerts time to go out. */
async function settle(projectId: Types.ObjectId, count: number) {
  await waitUntil(`${count} events stored`, async () => (await EventModel.countDocuments({ projectId })) >= count);
  await new Promise((r) => setTimeout(r, 3000));
}

// --- Test -----------------------------------------------------------------------
async function main() {
  await new Promise<void>((resolve) => hook.listen(HOOK_PORT, "127.0.0.1", resolve));
  await connectDB();

  const project = await ProjectModel.create({
    name: `alerts-test-${Date.now()}`,
    apiKey: `tw_test_${randomBytes(16).toString("hex")}`,
    alertWebhookUrl: `http://127.0.0.1:${HOOK_PORT}/hook`,
  });
  const projectId = project._id;
  const results: { check: string; expected: unknown; actual: unknown }[] = [];
  const check = (name: string, expected: unknown, actual: unknown) =>
    results.push({ check: name, expected, actual });

  try {
    // 1. Burst: 5,000 crashes of the same bug
    const started = Date.now();
    await sendMany(project.apiKey, Array.from({ length: BURST }, () => makeEvent(STACK_A, "shop@1.0.0")));
    console.log(`Sent ${BURST} events in ${Date.now() - started} ms`);
    await settle(projectId, BURST);

    check(`C6: ${BURST}-event burst -> alerts delivered`, 1, delivered().length);
    check("C6: first alert is a new-issue alert", "issue.new", delivered()[0]?.body.type);
    check(
      "C6: alert names the bug",
      "TypeError: Cannot read properties of undefined (reading 'discount')",
      delivered()[0]?.body.issue?.title,
    );

    // 2. Resolve it (fixed in 1.0.1), then it crashes in 1.0.1 anyway
    const issueA = await IssueModel.findOne({ projectId }).lean();
    await IssueModel.updateOne(
      { _id: issueA!._id },
      { status: "resolved", resolution: { note: "Added null check for coupon", fixedInRelease: "shop@1.0.1" } },
    );
    await sendMany(project.apiKey, Array.from({ length: 200 }, () => makeEvent(STACK_A, "shop@1.0.1")));
    await settle(projectId, BURST + 200);

    check("C6: regression (200 events) -> 1 more alert", 2, delivered().length);
    check("C6: second alert is a regression alert", "issue.regression", delivered()[1]?.body.type);
    check("Regression alert quotes the previous fix", "Added null check for coupon", delivered()[1]?.body.previousFix);

    // 3. The reopened issue keeps crashing: no new alert
    await sendMany(project.apiKey, Array.from({ length: 100 }, () => makeEvent(STACK_A, "shop@1.0.1")));
    await settle(projectId, BURST + 300);
    check("C6: more events on the open issue -> no new alert", 2, delivered().length);

    // 4. A new bug while the webhook is down for one request -> retried, sent once
    failNextRequests = 1;
    await send(project.apiKey, makeEvent(STACK_B, "shop@1.0.1"));
    await settle(projectId, BURST + 301);
    await waitUntil("retried alert", () => delivered().length >= 3, 30_000).catch(() => {});
    check("Webhook down once -> alert retried and delivered", 3, delivered().length);
    check("Webhook down once -> requests received (1 failed + 1 ok)", 2, received.length - 2);

    const alerts = await AlertModel.find({ projectId }).lean();
    check("Alert records in MongoDB", 3, alerts.length);
    check("All alert records marked sent", true, alerts.every((a) => a.status === "sent"));
  } finally {
    await Promise.all([
      AlertModel.deleteMany({ projectId }),
      LogEntryModel.deleteMany({ projectId }),
      EventModel.deleteMany({ projectId }),
      IssueModel.deleteMany({ projectId }),
      ProjectModel.deleteOne({ _id: projectId }),
    ]);
    await disconnectDB();
    hook.close();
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
  hook.close();
  await disconnectDB();
});
