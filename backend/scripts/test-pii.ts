// Acceptance test for C14 (storage side): personal data never reaches MongoDB.
//
//   npm run test:pii      (needs the API + worker running)
//
// It sends an event and logs FULL of personal data straight to the API,
// bypassing the SDK (which would already have removed it), so this proves the
// worker scrubs too: an old or third-party SDK can't put PII in the database.
// Then it reads MongoDB directly and checks that none of it was stored, while
// what's needed to debug (request ID, stack, normal text) is still there.
import { randomBytes, randomUUID } from "node:crypto";
import { connectDB, disconnectDB } from "../src/db.js";
import { AlertModel, EventModel, IssueModel, LogEntryModel, ProjectModel } from "../src/models/index.js";
import { getEventContext } from "../src/services/event-context.js";
import { Checks, sdkSend, waitUntil } from "./lib/client.js";

/** Every one of these must be gone from everything stored */
const PII = {
  email: "jane.doe@example.com",
  card: "4111 1111 1111 1111",
  jwt: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJqYW5lIn0.c2lnbmF0dXJlX2hlcmVfeHg",
  bearer: "Bearer sk_live_9f8e7d6c5b4a",
  phone: "+1 415 555 0123",
  ip: "81.2.69.160",
  password: "hunter2-secret",
  cookie: "sid=s%3Aabcdef123456",
  apiKeyInCode: "sk_live_HARDCODED_123",
};

async function main() {
  await connectDB();
  const c = new Checks();
  const project = await ProjectModel.create({
    name: `pii-test-${Date.now()}`,
    apiKey: `tw_test_${randomBytes(16).toString("hex")}`,
  });
  const projectId = project._id;
  const eventId = randomUUID();
  const requestId = `req_${randomUUID()}`;
  const now = new Date().toISOString();

  try {
    // --- Send logs + an event, both full of personal data ---------------------
    const logsStatus = await sdkSend("/api/v1/logs", project.apiKey, {
      batchId: randomUUID(),
      logs: [
        {
          timestamp: now,
          level: "info",
          service: "api",
          requestId,
          message: `Login for ${PII.email} from ${PII.ip}`,
          attributes: { orderId: 991, password: PII.password, headers: { cookie: PII.cookie } },
        },
        { timestamp: now, level: "warn", service: "payments", requestId, message: `Card ${PII.card} declined, call ${PII.phone}` },
      ],
    });
    c.check("Logs accepted", 202, logsStatus);

    const eventStatus = await sdkSend("/api/v1/events", project.apiKey, {
      eventId,
      timestamp: now,
      platform: "node",
      exception: { type: "PaymentError", message: `Charge failed for ${PII.email} (card ${PII.card})` },
      stacktrace: [
        {
          function: "chargeCard",
          file: "src/billing/charge.ts",
          line: 13,
          inApp: true,
          context: [`const STRIPE_API_KEY = "${PII.apiKeyInCode}";`, "export function chargeCard(order: Order) {", "  return stripe.charge(order.total);"],
          contextStart: 12,
        },
      ],
      service: "payments",
      requestId,
      user: { id: "user_77", email: PII.email, ip_address: PII.ip, name: "Jane Doe" },
      tags: { region: "eu", session: "abc123", client_ip: PII.ip },
      breadcrumbs: [
        { timestamp: now, category: "console", message: `Sending receipt to ${PII.email}` },
        {
          timestamp: now,
          category: "http",
          message: "POST https://api.stripe.com/v1/charges",
          data: { headers: { authorization: PII.bearer }, token: PII.jwt, status: 402 },
        },
      ],
    });
    c.check("Event accepted", 202, eventStatus);

    // --- Read back what the worker stored ------------------------------------------
    await waitUntil("the event to be stored", async () => (await EventModel.exists({ projectId, eventId })) !== null, 20_000);
    await waitUntil("the logs to be stored", async () => (await LogEntryModel.countDocuments({ projectId, requestId })) === 2, 20_000);

    const event = await EventModel.findOne({ projectId, eventId }).lean();
    const issue = await IssueModel.findOne({ projectId }).lean();
    const logs = await LogEntryModel.find({ projectId, requestId }).sort({ service: 1 }).lean();
    const context = await getEventContext(projectId.toString(), event!._id.toString());

    const stored = {
      event: JSON.stringify(event),
      issue: JSON.stringify(issue),
      logs: JSON.stringify(logs),
      "event context (what the dashboard and the AI read)": JSON.stringify(context),
    };
    for (const [where, json] of Object.entries(stored)) {
      const leaked = Object.entries(PII)
        .filter(([, value]) => json.includes(value))
        .map(([kind]) => kind);
      c.check(`No personal data in the stored ${where}`, "none", leaked.length ? leaked.join(", ") : "none");
    }

    // Redacted where expected, the rest kept
    c.check("Message: email + card redacted", "Charge failed for [REDACTED:email] (card [REDACTED:card])", event?.message);
    c.check("Issue title is redacted too", "PaymentError: Charge failed for [REDACTED:email] (card [REDACTED:card])", issue?.title);
    const frame = (event?.stacktrace ?? [])[0] as unknown as
      | { function?: string; file?: string; line?: number; context?: string[] }
      | undefined;
    c.check("Source line: hard-coded key redacted", 'const STRIPE_API_KEY = "[REDACTED:secret]";', frame?.context?.[0]);
    c.check("Source line: normal code kept", "export function chargeCard(order: Order) {", frame?.context?.[1]);
    c.check("Stack frame kept (function, file, line)", "chargeCard src/billing/charge.ts 13", `${frame?.function} ${frame?.file} ${frame?.line}`);
    c.check("User: only the id is kept", JSON.stringify({ id: "user_77" }), JSON.stringify(event?.user));
    c.check(
      "Tags: session + IP redacted, region kept",
      JSON.stringify({ region: "eu", session: "[REDACTED:session]", client_ip: "[REDACTED:ip]" }),
      JSON.stringify(event?.tags),
    );
    const crumbs = (event?.breadcrumbs ?? []) as { message?: string; data?: Record<string, unknown> }[];
    c.check("Breadcrumb message redacted", "Sending receipt to [REDACTED:email]", crumbs[0]?.message);
    c.check(
      "Breadcrumb headers + token redacted, status kept",
      JSON.stringify({ headers: { authorization: "[REDACTED:authorization]" }, token: "[REDACTED:token]", status: 402 }),
      JSON.stringify(crumbs[1]?.data),
    );
    c.check("Request ID kept (correlation still works)", requestId, event?.requestId);

    const apiLog = logs.find((l) => l.service === "api");
    const paymentsLog = logs.find((l) => l.service === "payments");
    c.check("Log message: email + IP redacted", "Login for [REDACTED:email] from [REDACTED:ip]", apiLog?.message);
    c.check(
      "Log attributes: password + cookie redacted, orderId kept",
      JSON.stringify({ orderId: 991, password: "[REDACTED:password]", headers: { cookie: "[REDACTED:cookie]" } }),
      JSON.stringify(apiLog?.attributes),
    );
    c.check("Log message: card + phone redacted", "Card [REDACTED:card] declined, call [REDACTED:phone]", paymentsLog?.message);
    c.check("Event context still finds both services' logs", "api,payments", [...(context?.services ?? [])].sort().join(","));
  } finally {
    await Promise.all([
      EventModel.deleteMany({ projectId }),
      IssueModel.deleteMany({ projectId }),
      AlertModel.deleteMany({ projectId }),
      LogEntryModel.deleteMany({ projectId }),
      ProjectModel.deleteOne({ _id: projectId }),
    ]);
    await disconnectDB();
  }
  process.exitCode = c.report() ? 1 : 0;
}

main().catch(async (err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
  await disconnectDB();
});
