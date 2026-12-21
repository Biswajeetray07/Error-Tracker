// Phase 13a: is the Docker stack up and wired together? Run on this PC (not in
// a container) after `docker compose up -d --build`:
//
//   npm run test:docker -- <apiKey>
//
// <apiKey>: the Demo App key of the database IN DOCKER (docker compose exec api npm run seed).
// Talks only HTTP: the dashboard container (nginx, :8080) and the api container
// (:4000). The deeper tests run inside the containers (docker compose exec api npm run test:...).
import { randomUUID } from "node:crypto";
import { Checks } from "./lib/client.js";

const DASHBOARD = process.env["TW_DASHBOARD_URL"] ?? "http://localhost:8080";
const API = process.env["TW_DOCKER_API_URL"] ?? "http://localhost:4000";
const apiKey = process.argv[2]?.trim();

interface Health {
  db: string;
  redis: string;
  queues: { events: { waiting: number; active: number; delayed: number; failed: number } } | null;
}

async function get(url: string): Promise<{ status: number; type: string; text: string }> {
  try {
    const res = await fetch(url);
    return { status: res.status, type: res.headers.get("content-type") ?? "", text: await res.text() };
  } catch {
    throw new Error(`Nothing answers on ${url}: is the stack up? (docker compose ps)`);
  }
}

async function health(base: string): Promise<Health> {
  return JSON.parse((await get(`${base}/health`)).text) as Health;
}

async function main() {
  if (!apiKey) throw new Error("Give the Demo App key from Docker: docker compose exec api npm run seed, then npm run test:docker -- <key>");
  const checks = new Checks();

  // 1. nginx serves the built dashboard, also for deep links (single-page app)
  const home = await get(`${DASHBOARD}/`);
  checks.check("dashboard: home page served by nginx", true, home.status === 200 && home.text.includes('id="root"'));
  const deep = await get(`${DASHBOARD}/projects/x/issues/y`);
  checks.check("dashboard: an issue link opens the app (alert links use it)", true, deep.status === 200 && deep.text.includes('id="root"'));

  // 2. nginx forwards /api to the api container (one origin: the login cookie works)
  const me = await get(`${DASHBOARD}/api/auth/me`);
  checks.check("dashboard -> api: /api/auth/me answers 401 JSON when logged out", "401 json", `${me.status} ${me.type.includes("json") ? "json" : me.type}`);

  // 3. The api container reaches MongoDB (Atlas Local) and Redis
  const viaDashboard = await health(DASHBOARD);
  checks.check("api -> MongoDB (through the dashboard)", "up", viaDashboard.db);
  const before = await health(API);
  checks.check("api -> MongoDB", "up", before.db);
  checks.check("api -> Redis", "up", before.redis);

  // 4. An event sent like the SDK does is queued (202) and the worker container processes it
  const res = await fetch(`${API}/api/v1/events`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": apiKey },
    body: JSON.stringify({
      eventId: randomUUID(),
      timestamp: new Date().toISOString(),
      platform: "node",
      exception: { type: "Error", message: "Docker smoke test" },
      stacktrace: [{ function: "dockerSmokeTest", file: "/app/src/smoke.ts", line: 1, column: 1, inApp: true }],
      environment: "docker",
      service: "smoke",
    }),
  });
  checks.check("api: event accepted (queued, 202)", 202, res.status);
  if (res.status !== 202) {
    // Nothing was queued, so an empty queue would prove nothing about the worker
    if (res.status === 401) console.log("The API key was refused: use the key printed by docker compose exec api npm run seed");
    checks.check("worker: processed the event", "processed", "not checked (the event was not accepted)");
    process.exitCode = checks.report() ? 1 : 0;
    return;
  }

  // (The "completed" count is capped at 10,000 kept jobs, so watch the queue empty instead.)
  const pending = (h: Health) => (h.queues ? h.queues.events.waiting + h.queues.events.active + h.queues.events.delayed : -1);
  let after = await health(API);
  for (let i = 0; i < 40 && pending(after) !== 0; i++) {
    await new Promise((r) => setTimeout(r, 250));
    after = await health(API);
  }
  checks.check("worker: emptied the events queue (nothing left waiting)", 0, pending(after));
  checks.check("worker: processed it without failing", before.queues?.events.failed ?? 0, after.queues?.events.failed ?? 0);

  process.exitCode = checks.report() ? 1 : 0;
}

main().catch((err: Error) => {
  console.error(err.message);
  process.exitCode = 1;
});
