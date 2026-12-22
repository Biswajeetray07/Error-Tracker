// Acceptance test for Phase 16: a server key + a browser key per project, and allowed origins.
// Needs the API (npm run dev) and the worker (npm run worker) running.
//
//   npm run test:keys
//
// A test user creates a project in the dashboard API, then sends errors the way a
// Node.js server does (x-api-key, no Origin header) and the way a web page does
// (?key=, text/plain body, an Origin header), with each key, from allowed and other sites.
import { randomUUID } from "node:crypto";
import { Types } from "mongoose";
import { connectDB, disconnectDB } from "../src/db.js";
import { EventModel } from "../src/models/index.js";
import { deleteProjectAndData } from "../src/services/project-data.js";
import { createVerifiedUser, deleteTestUsers } from "./lib/accounts.js";
import { BASE_URL, Checks, SessionClient, waitUntil } from "./lib/client.js";

const email = `keys-${Date.now()}@example.com`;
const PASSWORD = "correct-horse-battery";
const SHOP = "http://localhost:5001";
const OTHER = "http://evil.test";

function event(label: string) {
  return {
    eventId: randomUUID(),
    timestamp: new Date().toISOString(),
    platform: "node",
    exception: { type: "Error", message: `keys test: ${label}` },
    stacktrace: [{ function: "test", file: "/app/keys.ts", line: 1, column: 1, inApp: true }],
  };
}

/** Like the Node.js SDK: x-api-key header, JSON, no Origin */
async function fromServer(key: string, body: object) {
  const res = await fetch(`${BASE_URL}/api/v1/events`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": key },
    body: JSON.stringify(body),
  });
  return { status: res.status, error: ((await res.json().catch(() => ({}))) as { error?: string }).error ?? "" };
}

/** Like the browser SDK: ?key=, text/plain body, and the page's Origin (browsers always send it) */
async function fromPage(key: string, origin: string, body: object) {
  const res = await fetch(`${BASE_URL}/api/v1/events?key=${encodeURIComponent(key)}`, {
    method: "POST",
    headers: { "content-type": "text/plain;charset=UTF-8", origin },
    body: JSON.stringify(body),
  });
  return { status: res.status, error: ((await res.json().catch(() => ({}))) as { error?: string }).error ?? "" };
}

async function main() {
  await connectDB();
  const t = new Checks();
  const user = new SessionClient();
  let projectId = "";

  try {
    await createVerifiedUser(email, "Keys Test", PASSWORD);
    await user.login(email, PASSWORD);
    const created = await user.post("/api/dashboard/projects", { name: "Keys test" });
    projectId = created.body.project.id;
    const base = `/api/dashboard/projects/${projectId}`;
    let serverKey: string = created.body.project.apiKey;
    let browserKey: string = created.body.project.browserKey;

    // --- Two keys --------------------------------------------------------------------
    t.check("New project has a server key (tw_srv_…)", true, serverKey.startsWith("tw_srv_"));
    t.check("New project has a browser key (tw_pub_…)", true, browserKey.startsWith("tw_pub_"));
    t.check("Allowed origins start empty (any site)", "[]", JSON.stringify(created.body.project.allowedOrigins));

    // --- Server key ------------------------------------------------------------------
    const stored = event("server key from Node");
    t.check("Server key from Node.js -> 202", 202, (await fromServer(serverKey, stored)).status);
    const leaked = await fromPage(serverKey, SHOP, event("server key in a page"));
    t.check("Server key sent from a web page (Origin header) -> 403", 403, leaked.status);
    t.check("... and the answer says to use the browser key", true, leaked.error.includes("browser key"));

    // --- Browser key, empty list = any site --------------------------------------------
    const anySite = event("browser key, empty list");
    t.check("Browser key, empty list, any site -> 202", 202, (await fromPage(browserKey, OTHER, anySite)).status);

    // --- Allowed origins ---------------------------------------------------------------
    const bad = await user.patch(base, { allowedOrigins: ["not a website"] });
    t.check("Saving an origin that is not a website -> 400", 400, bad.status);
    const saved = await user.patch(base, { allowedOrigins: [`${SHOP}/cart`, SHOP.toUpperCase()] });
    t.check("Origins saved as origins, without duplicates", JSON.stringify([SHOP]), JSON.stringify(saved.body.project?.allowedOrigins));

    const allowed = event("browser key, allowed site");
    t.check("Browser key from an allowed site -> 202", 202, (await fromPage(browserKey, SHOP, allowed)).status);
    const other = await fromPage(browserKey, OTHER, event("browser key, other site"));
    t.check("Browser key from another site -> 403 (applies at once)", 403, other.status);
    t.check("... and the answer names the site", true, other.error.includes(OTHER));
    t.check("Browser key with no Origin while a list is set -> 403", 403, (await fromServer(browserKey, event("browser key, no origin"))).status);

    // --- Rotating one key leaves the other working --------------------------------------
    const rotatedBrowser = await user.post(`${base}/rotate-key`, { key: "browser" });
    const newBrowserKey: string = rotatedBrowser.body.browserKey ?? "";
    t.check("Rotate the browser key -> a new tw_pub_ key", true, newBrowserKey.startsWith("tw_pub_") && newBrowserKey !== browserKey);
    t.check("Old browser key -> 401", 401, (await fromPage(browserKey, SHOP, event("old browser key"))).status);
    t.check("New browser key -> 202", 202, (await fromPage(newBrowserKey, SHOP, event("new browser key"))).status);
    t.check("Server key still works after the browser key rotated", 202, (await fromServer(serverKey, event("server key after browser rotate"))).status);
    browserKey = newBrowserKey;

    const rotatedServer = await user.post(`${base}/rotate-key`, { key: "server" });
    const newServerKey: string = rotatedServer.body.apiKey ?? "";
    t.check("Rotate the server key -> a new tw_srv_ key", true, newServerKey.startsWith("tw_srv_") && newServerKey !== serverKey);
    t.check("Old server key -> 401", 401, (await fromServer(serverKey, event("old server key"))).status);
    t.check("New server key -> 202", 202, (await fromServer(newServerKey, event("new server key"))).status);
    t.check("Browser key still works after the server key rotated", 202, (await fromPage(browserKey, SHOP, event("browser key after server rotate"))).status);
    serverKey = newServerKey;

    // --- The accepted sends were stored by the worker ------------------------------------
    const pid = new Types.ObjectId(projectId);
    await waitUntil("the accepted events to be stored", async () => (await EventModel.countDocuments({ projectId: pid })) >= 7, 30_000).catch(() => {});
    const ids = [stored, anySite, allowed].map((e) => e.eventId);
    t.check("Accepted events were stored (server key, any site, allowed site)", 3, await EventModel.countDocuments({ projectId: pid, eventId: { $in: ids } }));
    t.check("Refused events were not stored (7 accepted in all)", 7, await EventModel.countDocuments({ projectId: pid }));
  } finally {
    await new Promise((r) => setTimeout(r, 1500)); // let the last event land before cleanup
    if (projectId) await deleteProjectAndData({ _id: new Types.ObjectId(projectId) });
    await deleteTestUsers([email]);
    await disconnectDB();
  }

  process.exitCode = t.report() ? 1 : 0;
}

main().catch(async (err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
  await disconnectDB();
});
