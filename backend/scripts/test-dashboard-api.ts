// Acceptance test for the dashboard API + login (Phase 9 backend, C7, C13).
// Needs the API (npm run dev) and the worker (npm run worker) running.
//
//   npm run test:dashboard
//
// Two users, A and B. A creates a project, its SDK key sends two different
// bugs, then A uses every dashboard route. B must not see any of A's data.
import { randomUUID } from "node:crypto";
import { connectDB, disconnectDB } from "../src/db.js";
import { AlertModel, EventModel, IssueModel, ProjectModel, UserModel } from "../src/models/index.js";
import { Checks, SessionClient, sdkSend, waitUntil } from "./lib/client.js";

const run = Date.now();
const emailA = `dash-a-${run}@example.com`;
const emailB = `dash-b-${run}@example.com`;
const emailLocked = `dash-locked-${run}@example.com`;
const PASSWORD = "correct-horse-battery";

function bugEvent(kind: "coupon" | "payment") {
  const coupon = kind === "coupon";
  return {
    eventId: randomUUID(),
    timestamp: new Date().toISOString(),
    platform: "node",
    exception: coupon
      ? { type: "TypeError", message: "Cannot read properties of undefined (reading 'discount')" }
      : { type: "PaymentError", message: "Card declined: gateway timeout" },
    stacktrace: [
      coupon
        ? { function: "applyCoupon", file: "/app/src/checkout.ts", line: 42, column: 18, inApp: true }
        : { function: "chargeCard", file: "/app/src/payments.ts", line: 88, column: 3, inApp: true },
    ],
    release: "shop@2.0.0",
    environment: coupon ? "production" : "staging",
    service: coupon ? "api" : "payments",
    user: { id: "user_42" },
    breadcrumbs: [{ timestamp: new Date().toISOString(), category: "click", message: "button#checkout" }],
  };
}

async function main() {
  await connectDB();
  const t = new Checks();
  const a = new SessionClient();
  const b = new SessionClient();
  const anonymous = new SessionClient();
  let projectId = "";

  try {
    // --- Login ----------------------------------------------------------------
    t.check("No login -> 401", 401, (await anonymous.get("/api/dashboard/projects")).status);
    t.check(
      "Signup with short password -> 400",
      400,
      (await a.post("/api/auth/signup", { email: emailA, name: "A", password: "short" })).status,
    );
    t.check("Signup A -> 201", 201, (await a.post("/api/auth/signup", { email: emailA, name: "A", password: PASSWORD })).status);
    t.check(
      "Signup same email again -> 409",
      409,
      (await anonymous.post("/api/auth/signup", { email: emailA.toUpperCase(), name: "A", password: PASSWORD })).status,
    );
    t.check("Me after signup", emailA, (await a.get("/api/auth/me")).body?.user?.email);

    const wrong = await anonymous.post("/api/auth/login", { email: emailA, password: "not-my-password" });
    t.check("Login wrong password -> 401", 401, wrong.status);
    t.check("Login right password -> 200", 200, (await a.post("/api/auth/login", { email: emailA, password: PASSWORD })).status);

    const meResponse = await a.get("/api/auth/me");
    t.check("Me never returns the password hash", false, JSON.stringify(meResponse.body).includes("scrypt"));

    // --- Project + data from the SDK -----------------------------------------
    const created = await a.post("/api/dashboard/projects", { name: "Shop" });
    t.check("Create project -> 201", 201, created.status);
    projectId = created.body.project.id;
    const apiKey: string = created.body.project.apiKey;
    const base = `/api/dashboard/projects/${projectId}`;

    for (let i = 0; i < 3; i++) await sdkSend("/api/v1/events", apiKey, bugEvent("coupon"));
    for (let i = 0; i < 2; i++) await sdkSend("/api/v1/events", apiKey, bugEvent("payment"));
    await waitUntil("5 events stored", async () => (await EventModel.countDocuments({ projectId })) === 5);

    const projects = await a.get("/api/dashboard/projects");
    t.check("Project list shows 2 open issues", 2, projects.body.projects?.find((p: { id: string }) => p.id === projectId)?.openIssues);

    // --- Issues list: filters, search, sort ------------------------------------
    const all = await a.get(`${base}/issues`);
    t.check("Issues list total", 2, all.body.total);
    t.check("Filter options: services", "api,payments", [...(all.body.filters?.services ?? [])].sort().join(","));
    t.check("Filter options: environments", "production,staging", [...(all.body.filters?.environments ?? [])].sort().join(","));
    t.check("Filter service=payments", 1, (await a.get(`${base}/issues?service=payments`)).body.total);
    t.check("Filter environment=production", 1, (await a.get(`${base}/issues?environment=production`)).body.total);
    t.check("Filter release=shop@2.0.0", 2, (await a.get(`${base}/issues?release=${encodeURIComponent("shop@2.0.0")}`)).body.total);
    t.check("Search q=declined", 1, (await a.get(`${base}/issues?q=declined`)).body.total);
    t.check("Search with regex characters is safe", 200, (await a.get(`${base}/issues?q=${encodeURIComponent("(.*")}`)).status);
    const byCount = await a.get(`${base}/issues?sort=eventCount`);
    t.check("Sort by eventCount: biggest first", 3, byCount.body.issues?.[0]?.eventCount);
    t.check("Bad filter -> 400", 400, (await a.get(`${base}/issues?status=banana`)).status);

    // --- Issue detail, events, context (C7: release, user, prior actions) ------
    const couponIssueId: string = byCount.body.issues[0]._id;
    const detail = await a.get(`${base}/issues/${couponIssueId}`);
    t.check("Issue detail -> 200", 200, detail.status);
    t.check("C7: issue shows release", "shop@2.0.0", detail.body.issue?.releases?.[0]);
    t.check("C7: latest event has user", "user_42", detail.body.latestEvent?.user?.id);
    t.check("C7: latest event has breadcrumbs (prior actions)", "button#checkout", detail.body.latestEvent?.breadcrumbs?.[0]?.message);
    t.check("Issue detail has its alert history", 1, detail.body.alerts?.length);
    t.check("Issue detail hides the AI embedding", undefined, detail.body.issue?.embedding);

    const events = await a.get(`${base}/issues/${couponIssueId}/events?limit=2`);
    t.check("Events list total", 3, events.body.total);
    t.check("Events list page size", 2, events.body.events?.length);

    const eventId: string = detail.body.latestEvent._id;
    t.check("Event detail has stack trace", "applyCoupon", (await a.get(`${base}/events/${eventId}`)).body.event?.stacktrace?.[0]?.function);
    t.check("Event context -> 200", 200, (await a.get(`${base}/events/${eventId}/context`)).status);

    // --- Another user sees nothing --------------------------------------------
    await b.post("/api/auth/signup", { email: emailB, name: "B", password: PASSWORD });
    t.check("B: A's project -> 404", 404, (await b.get(base)).status);
    t.check("B: A's issues -> 404", 404, (await b.get(`${base}/issues`)).status);
    t.check("B: A's issue detail -> 404", 404, (await b.get(`${base}/issues/${couponIssueId}`)).status);
    t.check("B: resolve A's issue -> 404", 404, (await b.post(`${base}/issues/${couponIssueId}/resolve`, { note: "hack" })).status);
    t.check("B: project list is empty", 0, (await b.get("/api/dashboard/projects")).body.projects?.length);

    // --- Resolve (C13: fix note), ignore, reopen --------------------------------
    t.check("Resolve without a fix note -> 400", 400, (await a.post(`${base}/issues/${couponIssueId}/resolve`, {})).status);
    t.check(
      "Resolve with a bad link -> 400",
      400,
      (await a.post(`${base}/issues/${couponIssueId}/resolve`, { note: "Fixed", link: "javascript:alert(1)" })).status,
    );
    const resolved = await a.post(`${base}/issues/${couponIssueId}/resolve`, {
      note: "Added null check for coupon",
      link: "https://github.com/me/shop/pull/12",
      fixedInRelease: "shop@2.0.1",
    });
    t.check("C13: resolve -> resolved", "resolved", resolved.body.issue?.status);
    t.check("C13: fix note saved", "Added null check for coupon", resolved.body.issue?.resolution?.note);
    t.check("C13: fixed-in release saved", "shop@2.0.1", resolved.body.issue?.resolution?.fixedInRelease);
    t.check("Ignore -> ignored", "ignored", (await a.post(`${base}/issues/${couponIssueId}/ignore`)).body.issue?.status);
    t.check("Reopen -> unresolved", "unresolved", (await a.post(`${base}/issues/${couponIssueId}/reopen`)).body.issue?.status);
    t.check("Filter status=unresolved", 2, (await a.get(`${base}/issues?status=unresolved`)).body.total);

    // --- Project settings ----------------------------------------------------------
    t.check("Webhook must be http(s) -> 400", 400, (await a.patch(base, { alertWebhookUrl: "ftp://example.com/hook" })).status);
    const saved = await a.patch(base, { alertWebhookUrl: "https://example.com/hook", name: "Shop (prod)" });
    t.check("Save webhook", "https://example.com/hook", saved.body.project?.alertWebhookUrl);
    t.check("Rename project", "Shop (prod)", saved.body.project?.name);
    t.check("Remove webhook (null)", null, (await a.patch(base, { alertWebhookUrl: null })).body.project?.alertWebhookUrl);

    // --- Rotate the SDK key: old key stops working at once ---------------------------
    const rotated = await a.post(`${base}/rotate-key`);
    const newKey: string = rotated.body.apiKey;
    t.check("Rotate key returns a new key", true, Boolean(newKey) && newKey !== apiKey);
    t.check("Old SDK key -> 401", 401, await sdkSend("/api/v1/events", apiKey, bugEvent("coupon")));
    t.check("New SDK key -> 202", 202, await sdkSend("/api/v1/events", newKey, bugEvent("coupon")));

    // --- Brute-force protection --------------------------------------------------------
    let last = 0;
    for (let i = 0; i < 11; i++) {
      last = (await anonymous.post("/api/auth/login", { email: emailLocked, password: `guess-${i}` })).status;
    }
    t.check("11th failed login in a row -> 429", 429, last);

    // --- Logout ----------------------------------------------------------------------
    await a.post("/api/auth/logout");
    t.check("After logout -> 401", 401, (await a.get("/api/dashboard/projects")).status);
  } finally {
    await new Promise((r) => setTimeout(r, 1500)); // let the last event land before cleanup
    if (projectId) {
      await Promise.all([
        AlertModel.deleteMany({ projectId }),
        EventModel.deleteMany({ projectId }),
        IssueModel.deleteMany({ projectId }),
        ProjectModel.deleteOne({ _id: projectId }),
      ]);
    }
    await UserModel.deleteMany({ email: { $in: [emailA, emailB] } });
    await disconnectDB();
  }

  process.exitCode = t.report() ? 1 : 0;
}

main().catch(async (err) => {
  console.error(err.message ?? err);
  process.exitCode = 1;
  await disconnectDB();
});
