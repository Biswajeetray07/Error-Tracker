// Acceptance test for the AI root-cause analysis (C10-C14).
//
//   npm run test:ai     (needs: API + worker running, MONGODB_URI on Atlas,
//                        `npm run ai:index` done, LLM_* and VOYAGE_API_KEY in .env)
//
// Story:
//   1. Bug A (a coupon crash) arrives, is analysed, and gets RESOLVED with a fix note.
//   2. Bug B (a similar promo crash, different code) arrives with logs full of
//      personal data.
//   3. B's analysis must: cite real code lines (C10) and real log lines (C11),
//      find A by vector search and cite it (C12), quote A's fix (C13), and its
//      prompt must contain no personal data (C14).
// The model's wording changes from run to run; the checks look at citations and
// stored data, not at exact sentences. Calls real AI APIs (free tiers): 1-3 min.
import { randomBytes, randomUUID } from "node:crypto";
import type { Types } from "mongoose";
import { aiConfig } from "../src/config.js";
import { connectDB, disconnectDB } from "../src/db.js";
import { AlertModel, EventModel, IssueModel, LogEntryModel, ProjectModel } from "../src/models/index.js";
import { Checks, sdkSend } from "./lib/client.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const PII = { email: "jane.doe@example.com", card: "4111 1111 1111 1111", phone: "+1 415 555 0123" };
const FIX_NOTE = "applyCoupon now checks that the coupon exists (expired codes return undefined) before reading .discount";

type Ai = {
  status?: string;
  error?: string;
  cause?: string;
  fix?: string;
  fixSources?: string[];
  evidence?: { text: string; sources: string[] }[];
  sources?: { id: string; kind: string; label: string; text: string; ref: string }[];
  similar?: { issueId: string; score: number }[];
  droppedCitations?: string[];
};

/** Wait until the issue's AI analysis is finished (done or failed). */
async function waitForAi(projectId: Types.ObjectId, title: string, label: string) {
  const deadline = Date.now() + 4 * 60_000;
  let last = "";
  while (Date.now() < deadline) {
    const issue = await IssueModel.findOne({ projectId, title }).select("+aiPrompt").lean();
    const status = (issue?.ai as Ai | undefined)?.status ?? "(no issue yet)";
    if (status !== last) console.log(`  ${label}: ${status}`);
    last = status;
    if (issue && (status === "done" || status === "failed" || status === "off")) return issue;
    await sleep(2000);
  }
  throw new Error(`${label}: no AI result after 4 minutes. Is the worker running? Check its terminal for errors.`);
}

function frame(fn: string, file: string, line: number, context: string[]) {
  // context = [line before, the crashing line, line after]
  return { function: fn, file, line, inApp: true, context, contextStart: line - 1 };
}

async function main() {
  if (!aiConfig.summaries || !aiConfig.embeddings) {
    throw new Error("Set LLM_API_KEY, LLM_MODEL and VOYAGE_API_KEY in backend/.env first (and restart the API + worker).");
  }
  await connectDB();
  const c = new Checks();
  const project = await ProjectModel.create({ name: `ai-test-${Date.now()}`, apiKey: `tw_test_${randomBytes(16).toString("hex")}` });
  const projectId = project._id;
  const now = () => new Date().toISOString();

  try {
    // --- 1. Bug A: analysed, then resolved with a fix note ------------------------------
    console.log("Sending bug A (coupon crash) and waiting for its analysis...");
    const statusA = await sdkSend("/api/v1/events", project.apiKey, {
      eventId: randomUUID(),
      timestamp: now(),
      platform: "node",
      service: "payments",
      release: "shop@1.0.0",
      exception: { type: "TypeError", message: "Cannot read properties of undefined (reading 'discount')" },
      stacktrace: [
        frame("applyCoupon", "src/checkout/coupon.ts", 13, [
          "export function applyCoupon(amount: number, coupon: Coupon | undefined): number {",
          "  const discount = (coupon as Coupon).discount;",
          "  return Math.max(0, amount - discount);",
        ]),
      ],
    });
    c.check("Bug A accepted", 202, statusA);
    const issueA = await waitForAi(projectId, "TypeError: Cannot read properties of undefined (reading 'discount')", "bug A");
    const aiA = (issueA.ai ?? {}) as Ai;
    c.check("C10: bug A analysed", "done", aiA.status === "done" ? "done" : `${aiA.status}: ${aiA.error}`);
    await IssueModel.updateOne(
      { _id: issueA._id },
      { $set: { status: "resolved", resolution: { note: FIX_NOTE, fixedInRelease: "shop@1.0.1", resolvedAt: new Date() } } },
    );

    // --- 2. Bug B: similar crash, with logs full of personal data ---------------------
    console.log("Sending bug B (similar promo crash, logs with personal data) and waiting...");
    const requestId = `req_${randomUUID()}`;
    const t = Date.now();
    const at = (ms: number) => new Date(t - 400 + ms).toISOString();
    const logs = [
      { timestamp: at(0), level: "info", service: "api", requestId, message: `POST /checkout from ${PII.email}` },
      { timestamp: at(50), level: "info", service: "api", requestId, message: `Paying with card ${PII.card}, phone ${PII.phone}` },
      { timestamp: at(100), level: "info", service: "payments", requestId, message: "Charging order 1042" },
      { timestamp: at(150), level: "warn", service: "payments", requestId, message: "Promo code SPRING20 not found (expired)" },
    ];
    c.check("Bug B logs accepted", 202, await sdkSend("/api/v1/logs", project.apiKey, { batchId: randomUUID(), logs }));
    c.check(
      "Bug B accepted",
      202,
      await sdkSend("/api/v1/events", project.apiKey, {
        eventId: randomUUID(),
        timestamp: at(200),
        platform: "node",
        service: "payments",
        release: "shop@1.1.0",
        requestId,
        user: { id: "user_9", email: PII.email },
        exception: { type: "TypeError", message: "Cannot read properties of undefined (reading 'percent')" },
        stacktrace: [
          frame("applyPromo", "src/checkout/promo.ts", 21, [
            "export function applyPromo(total: number, promo: Promo | undefined): number {",
            "  const percent = (promo as Promo).percent;",
            "  return total * (1 - percent / 100);",
          ]),
          frame("charge", "src/payments.ts", 30, ["  const promo = findPromo(code);", "  const total = applyPromo(order.total, promo);", "  return gateway.charge(total);"]),
        ],
      }),
    );

    const issueB = await waitForAi(projectId, "TypeError: Cannot read properties of undefined (reading 'percent')", "bug B");
    const ai = (issueB.ai ?? {}) as Ai;
    c.check("Bug B analysed", "done", ai.status === "done" ? "done" : `${ai.status}: ${ai.error}`);
    if (ai.status !== "done") return; // the results are printed below

    const sources = ai.sources ?? [];
    const kinds = (kind: string) => sources.filter((s) => s.kind === kind);
    const allText = [ai.cause, ai.fix, ...(ai.evidence ?? []).map((e) => e.text)].join(" ");
    console.log(`\nCause: ${ai.cause}\nFix: ${ai.fix}\n`);

    // C10: cites source lines of the real stack
    const frameCites = kinds("frame");
    c.check("C10: cites at least one stack frame", true, frameCites.length > 0);
    c.check(
      "C10: cited frames are real frames with their code",
      true,
      frameCites.length > 0 && frameCites.every((s) => /src\/(checkout\/promo|payments)\.ts:\d+/.test(s.label) && s.text.includes("|")),
    );
    c.check("C10: the crashing line is in a cited source", true, frameCites.some((s) => /^>.*\(promo as Promo\)\.percent/m.test(s.text)));

    // C11: cites real log lines of this request
    const logCites = kinds("log");
    const storedLogIds = new Set((await LogEntryModel.find({ projectId, requestId }, { _id: 1 }).lean()).map((l) => String(l._id)));
    c.check("C11: cites at least one log line", true, logCites.length > 0);
    c.check("C11: cited logs are stored lines of this request", true, logCites.length > 0 && logCites.every((s) => storedLogIds.has(s.ref)));

    // C12: vector search found bug A, and the answer cites it
    const foundA = (ai.similar ?? []).find((s) => s.issueId === issueA._id.toString());
    c.check("C12: vector search found the similar resolved issue", true, Boolean(foundA));
    console.log(`  (similarity of bug A: ${foundA?.score?.toFixed(3) ?? "-"})`);
    const citedA = kinds("issue").find((s) => s.ref === issueA._id.toString());
    c.check("C12: the answer cites the similar issue", true, Boolean(citedA));

    // C13: the past fix is quoted
    c.check("C13: the cited issue carries its fix note", true, Boolean(citedA?.text.includes(FIX_NOTE)));
    c.check(
      "C13: the suggested fix is based on the past fix",
      true,
      Boolean(citedA && ((ai.fixSources ?? []).includes(citedA.id) || (ai.fix ?? "").includes(`[${citedA.id}]`))),
    );

    // Citation check on the server
    const ids = new Set(sources.map((s) => s.id));
    const usedIds = [...allText.matchAll(/\[([A-Z]\d+)\]/g)].map((m) => m[1]!);
    c.check("Every citation in the answer points to a stored source", true, usedIds.every((id) => ids.has(id)));
    if (ai.droppedCitations?.length) console.log(`  (invented citations removed by the server: ${ai.droppedCitations.join(", ")})`);

    // C14: the prompt that was sent has no personal data
    const prompt = (issueB as { aiPrompt?: string }).aiPrompt ?? "";
    c.check("C14: prompt was stored for inspection", true, prompt.length > 0);
    const leaked = Object.entries(PII).filter(([, v]) => prompt.includes(v)).map(([k]) => k);
    c.check("C14: no personal data in the prompt sent to the model", "none", leaked.length ? leaked.join(", ") : "none");
    c.check("C14: the prompt shows the redaction markers instead", true, prompt.includes("[REDACTED:email]") && prompt.includes("[REDACTED:card]"));
  } finally {
    await Promise.all([
      EventModel.deleteMany({ projectId }),
      IssueModel.deleteMany({ projectId }),
      AlertModel.deleteMany({ projectId }),
      LogEntryModel.deleteMany({ projectId }),
      ProjectModel.deleteOne({ _id: projectId }),
    ]);
    await disconnectDB();
    process.exitCode = c.report() ? 1 : 0;
  }
}

main().catch(async (err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
  await disconnectDB();
});
