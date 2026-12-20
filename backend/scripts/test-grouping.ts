// End-to-end acceptance test for grouping (C4) and idempotency (C9).
// Needs the API (npm run dev) and the worker (npm run worker) running.
//
//   npm run test:grouping
//
// Creates a throw-away project, sends events through the real API, waits for
// the worker, checks the results in MongoDB, then deletes the test data.
import { randomBytes, randomUUID } from "node:crypto";
import { config } from "../src/config.js";
import { connectDB, disconnectDB } from "../src/db.js";
import { EventModel, IssueModel, ProjectModel } from "../src/models/index.js";
import type { Types } from "mongoose";
import { processEvents } from "../src/processing/process-events.js";
import type { EventJobData } from "../src/jobs.js";
import { EventPayloadSchema } from "../src/ingest/schemas.js";

const API = `http://localhost:${config.PORT}/api/v1/events`;
const BURST = 1000;

type Frame = { function: string; file: string; line: number; column: number; inApp: boolean };

const STACK_A: Frame[] = [
  { function: "applyCoupon", file: "/app/src/checkout.ts", line: 42, column: 18, inApp: true },
  { function: "handleCheckout", file: "/app/src/routes/orders.ts", line: 17, column: 5, inApp: true },
];
const STACK_A_SHIFTED = STACK_A.map((f) => ({ ...f, line: f.line + 12 }));
const STACK_B: Frame[] = [
  { function: "chargeCard", file: "/app/src/payments.ts", line: 88, column: 3, inApp: true },
];

function makeEvent(stacktrace: Frame[], eventId: string = randomUUID(), release = "shop@1.0.0") {
  return {
    eventId,
    timestamp: new Date().toISOString(),
    platform: "node",
    exception: { type: "TypeError", message: "Cannot read properties of undefined (reading 'discount')" },
    stacktrace,
    release,
    service: "api",
  };
}

/** Send one event; on 429/503 wait for Retry-After and resend, like the SDK will. */
async function send(apiKey: string, body: object): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt++) {
    const res = await fetch(API, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": apiKey },
      body: JSON.stringify(body),
    });
    if (res.status === 202) return;
    if (res.status === 429 || res.status === 503) {
      const wait = Number(res.headers.get("retry-after") ?? 1) * 1000;
      await new Promise((r) => setTimeout(r, wait));
      continue;
    }
    throw new Error(`API answered ${res.status}: ${await res.text()}`);
  }
  throw new Error("Gave up after 20 retries");
}

async function sendAll(apiKey: string, bodies: object[]) {
  for (let i = 0; i < bodies.length; i += 50) {
    await Promise.all(bodies.slice(i, i + 50).map((b) => send(apiKey, b)));
  }
}

async function waitForEvents(projectId: Types.ObjectId, expected: number, timeoutMs = 120_000) {
  const start = Date.now();
  let count = 0;
  while (Date.now() - start < timeoutMs) {
    count = await EventModel.countDocuments({ projectId });
    if (count >= expected) {
      // Give duplicates a moment to be processed (and skipped) too.
      await new Promise((r) => setTimeout(r, 1500));
      return Date.now() - start;
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Timed out: ${count}/${expected} events stored. Is the worker running?`);
}

async function main() {
  await connectDB();
  const project = await ProjectModel.create({
    name: `grouping-test-${Date.now()}`,
    apiKey: `tw_test_${randomBytes(16).toString("hex")}`,
  });
  const projectId = project._id;
  const results: { check: string; expected: unknown; actual: unknown }[] = [];
  const check = (name: string, expected: unknown, actual: unknown) =>
    results.push({ check: name, expected, actual });

  try {
    // 1. A burst of the same bug with different event ids
    const started = Date.now();
    await sendAll(project.apiKey, Array.from({ length: BURST }, () => makeEvent(STACK_A)));
    const sendMs = Date.now() - started;

    // 2. The SAME event sent 5 times (SDK retries)
    const repeatedId = randomUUID();
    await sendAll(project.apiKey, Array.from({ length: 5 }, () => makeEvent(STACK_A, repeatedId)));

    // 3. Same bug after code moved (line numbers changed)
    await send(project.apiKey, makeEvent(STACK_A_SHIFTED));

    // 4. A different bug
    await send(project.apiKey, makeEvent(STACK_B));

    const drainMs = await waitForEvents(projectId, BURST + 3);

    const issues = await IssueModel.find({ projectId }).lean();
    const issueA = issues.find((i) => i.culprit?.startsWith("applyCoupon"));
    const issueB = issues.find((i) => i.culprit?.startsWith("chargeCard"));

    check("C4: issues created (bug A + bug B)", 2, issues.length);
    check("C4: bug A eventCount (1000 burst + 1 repeated + 1 shifted)", BURST + 2, issueA?.eventCount);
    check("C4: bug A events stored", BURST + 2, await EventModel.countDocuments({ issueId: issueA?._id }));
    check("C4: bug B is its own issue, eventCount", 1, issueB?.eventCount);
    check("C9: same eventId sent 5x -> events stored", 1, await EventModel.countDocuments({ projectId, eventId: repeatedId }));

    // 5. Regression: resolve bug B (fixed in 1.0.1), then it happens in 1.0.1
    await IssueModel.updateOne(
      { _id: issueB?._id },
      { status: "resolved", resolution: { note: "test fix", fixedInRelease: "shop@1.0.1" } },
    );
    await send(project.apiKey, makeEvent(STACK_B, randomUUID(), "shop@1.0.0")); // old servers: not a regression
    await waitForEvents(projectId, BURST + 4);
    check("Old release after fix keeps issue resolved", "resolved", (await IssueModel.findById(issueB?._id).lean())?.status);

    await send(project.apiKey, makeEvent(STACK_B, randomUUID(), "shop@1.0.1")); // fix didn't work
    await waitForEvents(projectId, BURST + 5);
    const reopened = await IssueModel.findById(issueB?._id).lean();
    check("Fixed release still crashing reopens issue", "unresolved", reopened?.status);
    check("Bug B eventCount after 2 more events", 3, reopened?.eventCount);

    // 6. Database-level idempotency. The queue already drops re-sent jobs, so
    //    call the worker's processing code directly to prove the second layer
    //    (unique index + transaction) works on its own.
    const STACK_C: Frame[] = [{ function: "sendInvoice", file: "/app/src/billing.ts", line: 9, column: 1, inApp: true }];
    const job = (eventId: string): EventJobData => ({
      projectId: projectId.toString(),
      event: EventPayloadSchema.parse(makeEvent(STACK_C, eventId)),
      receivedAt: new Date().toISOString(),
    });
    const d1 = job(randomUUID());
    const first = await processEvents([d1, d1]);
    check("C9 (DB): same event twice in one batch", "new_issue,duplicate", first.map((r) => r.outcome).join(","));
    const again = await processEvents([d1]);
    check("C9 (DB): same event in a later batch", "duplicate", again[0]?.outcome);

    const d2 = job(randomUUID());
    const raced = await Promise.all([processEvents([d2]), processEvents([d2])]);
    check(
      "C9 (DB): two workers race on one event -> one stored",
      "duplicate,grouped",
      raced.map((r) => r[0]?.outcome).sort().join(","),
    );
    const issueC = await IssueModel.findOne({ projectId, culprit: /^sendInvoice/ }).lean();
    check("C9 (DB): bug C eventCount (2 unique events)", 2, issueC?.eventCount);
    check("C9 (DB): bug C events stored", 2, await EventModel.countDocuments({ issueId: issueC?._id }));

    console.log(`\nSent ${BURST} events in ${sendMs} ms; all stored ${drainMs} ms after the last send.\n`);
  } finally {
    await Promise.all([
      EventModel.deleteMany({ projectId }),
      IssueModel.deleteMany({ projectId }),
      ProjectModel.deleteOne({ _id: projectId }),
    ]);
    await disconnectDB();
  }

  let failed = 0;
  for (const r of results) {
    const ok = r.expected === r.actual;
    if (!ok) failed++;
    console.log(`${ok ? "PASS" : "FAIL"}  ${r.check}: expected ${r.expected}, got ${r.actual}`);
  }
  console.log(failed ? `\n${failed} check(s) FAILED` : "\nAll checks passed");
  process.exitCode = failed ? 1 : 0;
}

main().catch(async (err) => {
  console.error(err.message ?? err);
  process.exitCode = 1;
  await disconnectDB();
});
