// Acceptance test for the dashboard API + sign-in (Phase 9 backend, C7, C13; auth module).
// Needs the API (npm run dev) and the worker (npm run worker) running.
//
//   npm run test:dashboard
//
// Two users, A and B. A creates a project, its SDK key sends two different
// bugs, then A uses every dashboard route. B must not see any of A's data.
import { randomUUID } from "node:crypto";
import { connectDB, disconnectDB } from "../src/db.js";
import { AlertModel, EventModel, IssueModel, ProjectModel } from "../src/models/index.js";
import { createVerifiedUser, deleteTestUsers, setResetCode, setSignupCode } from "./lib/accounts.js";
import { BASE_URL, Checks, SessionClient, sdkSend, waitUntil } from "./lib/client.js";

const run = Date.now();
const emailA = `dash-a-${run}@example.com`;
const emailB = `dash-b-${run}@example.com`;
const emailLocked = `dash-locked-${run}@example.com`;
const PASSWORD = "correct-horse-battery";
const NEW_PASSWORD = "battery-staple-horse";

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
    // --- Sign-up with the emailed code, login (src/auth) ----------------------------
    t.check("No login -> 401", 401, (await anonymous.get("/api/dashboard/projects")).status);
    t.check(
      "Register with short password -> 400",
      400,
      (await a.post("/api/auth/register", { email: emailA, name: "Alice", password: "short" })).status,
    );
    const registered = await a.post("/api/auth/register", { email: emailA, name: "Alice", password: PASSWORD });
    t.check("Register A -> 201 (code emailed, no account yet)", 201, registered.status);
    const registrationToken: string = registered.body.registrationToken;
    t.check("No account before the code is entered", 401, (await anonymous.post("/api/auth/login", { email: emailA, password: PASSWORD })).status);
    t.check(
      "Verify with a wrong code -> 400",
      400,
      (await a.post("/api/auth/verify", { registrationToken, otp: "000000" })).status,
    );
    await setSignupCode(registrationToken, "424242");
    const verified = await a.post("/api/auth/verify", { registrationToken, otp: "424242" });
    t.check("Verify with the right code -> 200 (signed in)", 200, verified.status);
    t.check("Verify returns an access token", true, typeof verified.body?.accessToken === "string");
    t.check("Verify sets the refresh cookie (httpOnly)", true, (verified.headers.get("set-cookie") ?? "").includes("HttpOnly"));
    t.check(
      "Register the same email again -> 409",
      409,
      (await anonymous.post("/api/auth/register", { email: emailA.toUpperCase(), name: "Alice", password: PASSWORD })).status,
    );
    t.check("Me after sign-up", emailA, (await a.get("/api/auth/me")).body?.user?.email);

    const wrong = await anonymous.post("/api/auth/login", { email: emailA, password: "not-my-password" });
    t.check("Login wrong password -> 401", 401, wrong.status);
    t.check("Login right password -> 200", 200, (await a.post("/api/auth/login", { email: emailA, password: PASSWORD })).status);

    const meResponse = await a.get("/api/auth/me");
    t.check("Me never returns the password hash", false, /passwordHash|\$2[aby]\$/.test(JSON.stringify(meResponse.body)));
    t.check("Dashboard without the access token -> 401", 401, (await fetch(`${BASE_URL}/api/dashboard/projects`)).status);
    const refreshed = await a.post("/api/auth/refresh");
    t.check("Refresh -> 200 with a new access token", 200, refreshed.status);
    t.check("The new access token works", 200, (await a.get("/api/dashboard/projects")).status);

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
    await createVerifiedUser(emailB, "Bob", PASSWORD);
    await b.login(emailB, PASSWORD);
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

    // --- Delete the project (owner only, after typing its name) -------------------------
    await new Promise((r) => setTimeout(r, 1500)); // let the last event be stored first
    t.check("B: delete A's project -> 404", 404, (await b.request("DELETE", base, { confirm: "Shop (prod)" })).status);
    t.check("Delete with the wrong name -> 400", 400, (await a.request("DELETE", base, { confirm: "Shop" })).status);
    t.check("Delete with the project's name -> 200", 200, (await a.request("DELETE", base, { confirm: "Shop (prod)" })).status);
    t.check("Deleted project -> 404", 404, (await a.get(base)).status);
    t.check("Its events are gone", 0, await EventModel.countDocuments({ projectId }));
    t.check("Its key -> 401", 401, await sdkSend("/api/v1/events", newKey, bugEvent("coupon")));

    // --- Brute-force protection --------------------------------------------------------
    let last = 0;
    for (let i = 0; i < 11; i++) {
      last = (await anonymous.post("/api/auth/login", { email: emailLocked, password: `guess-${i}` })).status;
    }
    t.check("11th failed login in a row -> 429", 429, last);

    // --- Change password: every session and access token stops working -------------
    const oldToken = a.accessToken;
    const changed = await a.request("PATCH", "/api/auth/change-password", { currentPassword: PASSWORD, newPassword: NEW_PASSWORD });
    t.check("Change password -> 200", 200, changed.status);
    t.check("Old access token -> 401 after the change", 401, (await a.get("/api/dashboard/projects")).status);
    t.check("Old refresh cookie -> 401 after the change", 401, (await a.post("/api/auth/refresh")).status);
    t.check("Old password -> 401", 401, (await anonymous.post("/api/auth/login", { email: emailA, password: PASSWORD })).status);
    await a.login(emailA, NEW_PASSWORD);
    t.check("New password works", true, a.accessToken !== oldToken && a.accessToken !== "");

    // --- Forgot password: code by email, new password ----------------------------------
    const forgot = await anonymous.post("/api/auth/forgot-password", { email: emailA });
    t.check("Forgot password -> 200", 200, forgot.status);
    t.check(
      "Unknown email gets the same answer (no account probing)",
      forgot.body?.message,
      (await anonymous.post("/api/auth/forgot-password", { email: `nobody-${run}@example.com` })).body?.message,
    );
    t.check(
      "Reset with a wrong code -> 400",
      400,
      (await anonymous.post("/api/auth/reset-password", { email: emailA, otp: "000000", newPassword: PASSWORD })).status,
    );
    await setResetCode(emailA, "135790");
    t.check(
      "Reset with the right code -> 200",
      200,
      (await anonymous.post("/api/auth/reset-password", { email: emailA, otp: "135790", newPassword: PASSWORD })).status,
    );
    t.check("Signed out everywhere after the reset", 401, (await a.get("/api/dashboard/projects")).status);
    await a.login(emailA, PASSWORD);

    // --- Logout ----------------------------------------------------------------------
    await a.post("/api/auth/logout");
    t.check("After logout -> 401", 401, (await a.get("/api/dashboard/projects")).status);
    t.check("After logout the refresh cookie is revoked", 401, (await a.post("/api/auth/refresh")).status);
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
    await deleteTestUsers([emailA, emailB, emailLocked]);
    await disconnectDB();
  }

  process.exitCode = t.report() ? 1 : 0;
}

main().catch(async (err) => {
  console.error(err.message ?? err);
  process.exitCode = 1;
  await disconnectDB();
});
