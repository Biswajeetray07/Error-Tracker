// Phase 13b: the burst test (C8: queue-based ingestion absorbs bursts; C4/C6/C9 under load).
// Run inside Docker, against the whole stack:
//
//   docker compose exec api npm run test:burst
//   docker compose exec api npm run test:burst -- --events 10000 --concurrency 50 --resend 1000 --keep
//
// Sends N crashes of the same bug (unique eventIds) as fast as `concurrency`
// parallel clients can, like many SDKs at once, obeying 429/503 + Retry-After
// as the SDK does. Then re-sends a subset with the SAME eventIds (retries).
// While the burst runs, /health is timed every 250 ms (is the API still responsive?).
// Measures: ingest rate, API latency (p50/p95/p99), 429s, queue drain time,
// worker rate, and checks: 1 issue, eventCount = N, 0 duplicates, 1 alert.
// Uses a fresh project, deleted at the end (unless --keep).
import { randomBytes, randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { API_BASE } from "./lib/api-url.js";
import { Checks } from "./lib/client.js";
import { config } from "../src/config.js";
import { connectDB, disconnectDB } from "../src/db.js";
import { AlertModel, EventModel, IssueModel, LogEntryModel, ProjectModel } from "../src/models/index.js";

function flag(name: string, fallback: number): number {
  const i = process.argv.indexOf(`--${name}`);
  const value = i >= 0 ? Number(process.argv[i + 1]) : fallback;
  if (!Number.isInteger(value) || value < 0) throw new Error(`--${name} must be a whole number`);
  return value;
}

const EVENTS = flag("events", 10_000);
const CONCURRENCY = flag("concurrency", 50);
const RESEND = Math.min(flag("resend", 1000), EVENTS);
const keep = process.argv.includes("--keep");
const ENDPOINT = `${API_BASE}/api/v1/events`;

const STACK = [
  { function: "applyDiscount", file: "/app/src/checkout/discount.ts", line: 27, column: 14, inApp: true },
  { function: "handleCheckout", file: "/app/src/routes/checkout.ts", line: 61, column: 9, inApp: true },
  { function: "Layer.handle", file: "/app/node_modules/express/lib/router/layer.js", line: 95, column: 5, inApp: false },
];

function makeEvent(eventId: string) {
  return {
    eventId,
    timestamp: new Date().toISOString(),
    platform: "node",
    exception: { type: "TypeError", message: "Cannot read properties of undefined (reading 'rate')" },
    stacktrace: STACK,
    release: "burst@1.0.0",
    environment: "burst-test",
    service: "checkout",
    requestId: randomUUID(),
  };
}

// --- Measuring -------------------------------------------------------------------------

/** Value at percentile p (0-100) of a list of numbers */
function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]!;
}

const ms = (n: number) => `${Math.round(n)} ms`;
const sec = (n: number) => `${(n / 1000).toFixed(1)} s`;

interface SendStats {
  /** Time of every HTTP answer (202, 429, ...) */
  latencies: number[];
  statuses: Record<number, number>;
  /** Events that never got a 202 (gave up) */
  failed: number;
}

/** POST one event like the SDK: on 429/503 wait for Retry-After and send again */
async function sendEvent(body: string, apiKey: string, stats: SendStats): Promise<void> {
  for (let attempt = 0; attempt < 30; attempt++) {
    const started = performance.now();
    let status = 0;
    let retryAfter = 1;
    try {
      const res = await fetch(ENDPOINT, { method: "POST", headers: { "content-type": "application/json", "x-api-key": apiKey }, body });
      status = res.status;
      retryAfter = Number(res.headers.get("retry-after") ?? 1);
      await res.arrayBuffer();
    } catch {
      status = -1; // connection error: counts as "no answer"
    }
    stats.latencies.push(performance.now() - started);
    stats.statuses[status] = (stats.statuses[status] ?? 0) + 1;
    if (status === 202) return;
    if (status !== 429 && status !== 503 && status !== -1) break; // a real error: don't retry
    await new Promise((r) => setTimeout(r, retryAfter * 1000));
  }
  stats.failed++;
}

/** Send all bodies with `CONCURRENCY` clients in parallel; returns when every one got an answer */
async function sendAll(bodies: string[], apiKey: string): Promise<SendStats & { ms: number }> {
  const stats: SendStats = { latencies: [], statuses: {}, failed: 0 };
  let next = 0;
  const started = performance.now();
  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, bodies.length) }, async () => {
      while (next < bodies.length) await sendEvent(bodies[next++]!, apiKey, stats);
    }),
  );
  return { ...stats, ms: performance.now() - started };
}

interface QueueHealth {
  waiting: number;
  active: number;
  delayed: number;
}

async function eventsQueue(): Promise<QueueHealth | null> {
  try {
    const h = (await (await fetch(`${API_BASE}/health`)).json()) as { queues: { events: QueueHealth } | null };
    return h.queues?.events ?? null;
  } catch {
    return null;
  }
}

/** Time /health every 250 ms until stopped: is the API answering while the queue fills up? */
function watchHealth() {
  const times: number[] = [];
  let errors = 0;
  let running = true;
  const loop = (async () => {
    while (running) {
      const started = performance.now();
      try {
        const res = await fetch(`${API_BASE}/health`, { signal: AbortSignal.timeout(5000) });
        await res.arrayBuffer();
        if (res.ok) times.push(performance.now() - started);
        else errors++;
      } catch {
        errors++;
      }
      await new Promise((r) => setTimeout(r, 250));
    }
  })();
  return {
    stop: async () => {
      running = false;
      await loop;
      return { times, errors };
    },
  };
}

async function waitUntil(what: string, condition: () => Promise<boolean>, timeoutMs: number) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await condition()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Timed out after ${sec(timeoutMs)} waiting for ${what}. Is the worker running? (docker compose logs worker)`);
}

// --- Test ---------------------------------------------------------------------------------
async function main() {
  await connectDB();
  const project = await ProjectModel.create({ name: `burst-test-${Date.now()}`, apiKey: `tw_test_${randomBytes(16).toString("hex")}` });
  const projectId = project._id;
  const checks = new Checks();
  const stored = () => EventModel.countDocuments({ projectId });
  const queueEmpty = async () => {
    const q = await eventsQueue();
    return q !== null && q.waiting + q.active + q.delayed === 0;
  };

  console.log(`Burst test: ${EVENTS} events, ${CONCURRENCY} parallel clients, then ${RESEND} re-sent with the same eventIds`);
  console.log(`API ${API_BASE}, rate limit ${config.RATE_LIMIT_PER_SECOND}/s per project, worker batches of ${config.WORKER_BATCH_SIZE}\n`);

  try {
    if (!(await queueEmpty())) throw new Error("The events queue is not empty before the test: wait for the worker, then run again.");

    // 1. The burst
    const ids = Array.from({ length: EVENTS }, () => randomUUID());
    const bodies = ids.map((id) => JSON.stringify(makeEvent(id)));
    const health = watchHealth();
    const burstStart = performance.now();
    const burst = await sendAll(bodies, project.apiKey);
    const sentAt = performance.now();
    const storedWhenSent = await stored();

    // 2. The worker catches up: every event stored, queue empty
    await waitUntil(`${EVENTS} events stored`, async () => (await stored()) >= EVENTS && (await queueEmpty()), 10 * 60_000);
    const drainedAt = performance.now();
    const healthStats = await health.stop();

    // 3. Retries: the first RESEND events again, same eventIds
    const resend = await sendAll(bodies.slice(0, RESEND), project.apiKey);
    await waitUntil("the re-sent events to be processed", queueEmpty, 120_000);
    await new Promise((r) => setTimeout(r, 2000)); // let the alert step finish

    const issues = await IssueModel.find({ projectId }).lean();
    const eventsStored = await stored();
    const alerts = await AlertModel.countDocuments({ projectId });
    const accepted = burst.statuses[202] ?? 0;
    const burstMs = sentAt - burstStart;
    const drainMs = drainedAt - sentAt;

    console.log("Results");
    console.log(`  sent:      ${EVENTS} events in ${sec(burstMs)} = ${Math.round((accepted / burstMs) * 1000)} events/s accepted`);
    console.log(`  API:       answers p50 ${ms(percentile(burst.latencies, 50))}, p95 ${ms(percentile(burst.latencies, 95))}, p99 ${ms(percentile(burst.latencies, 99))}, max ${ms(Math.max(...burst.latencies))}`);
    console.log(`  answers:   ${JSON.stringify(burst.statuses)} (429 = over the rate limit: the client waited and sent again)`);
    console.log(`  queue:     ${storedWhenSent} of ${EVENTS} stored when the last one was accepted; the rest drained in ${sec(drainMs)}`);
    console.log(`  total:     first event sent -> all ${EVENTS} stored: ${sec(drainedAt - burstStart)} = ${Math.round((EVENTS / (drainedAt - burstStart)) * 1000)} events/s end to end`);
    console.log(`  /health:   ${healthStats.times.length} checks during the burst, p95 ${ms(percentile(healthStats.times, 95))}, max ${ms(Math.max(0, ...healthStats.times))}, ${healthStats.errors} failed`);
    console.log(`  re-sent:   ${RESEND} with the same eventIds: ${JSON.stringify(resend.statuses)}`);
    console.log(`  stored:    ${issues.length} issue, eventCount ${issues[0]?.eventCount ?? 0}, ${eventsStored} events, ${alerts} alert\n`);

    checks.check(`every event accepted (202), none lost`, EVENTS, accepted);
    checks.check("no other errors from the API (only 202, or 429 then retried)", 0, burst.failed + Object.keys(burst.statuses).filter((s) => s !== "202" && s !== "429").length);
    checks.check("API responsive during the burst: every /health check answered", 0, healthStats.errors);
    checks.check("API responsive during the burst: /health p95 under 1 s", true, percentile(healthStats.times, 95) < 1000);
    checks.check("C4: one issue for the whole burst", 1, issues.length);
    checks.check("C4: its eventCount = every event, counted once", EVENTS, issues[0]?.eventCount);
    checks.check(`C9: ${RESEND} re-sent events accepted again (202)`, RESEND, resend.statuses[202] ?? 0);
    checks.check("C9: 0 duplicates stored (events = unique eventIds)", EVENTS, eventsStored);
    checks.check("C6: one alert for the whole burst", 1, alerts);
    process.exitCode = checks.report() ? 1 : 0;
  } finally {
    if (keep) console.log(`\n--keep: project ${project.name} left in the database`);
    else
      await Promise.all([
        AlertModel.deleteMany({ projectId }),
        LogEntryModel.deleteMany({ projectId }),
        EventModel.deleteMany({ projectId }),
        IssueModel.deleteMany({ projectId }),
        ProjectModel.deleteOne({ _id: projectId }),
      ]);
    await disconnectDB();
  }
}

main().catch(async (err: Error) => {
  console.error(err.message);
  process.exitCode = 1;
  await disconnectDB().catch(() => {});
});
