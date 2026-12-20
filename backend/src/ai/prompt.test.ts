import { describe, expect, it } from "vitest";
import { buildSources, buildUserPrompt, checkCitations, parseAnswer, SYSTEM_PROMPT, type Answer } from "./prompt.js";

const frames = [
  {
    function: "applyCoupon",
    file: "src/checkout/coupon.ts",
    line: 13,
    inApp: true,
    context: ["export function applyCoupon(amount: number, coupon: Coupon | undefined): number {", "  const discount = (coupon as Coupon).discount;"],
    contextStart: 12,
  },
  { function: "Layer.handle", file: "node_modules/express/lib/router/layer.js", line: 95, inApp: false },
  { function: "charge", file: "src/payments.ts", line: 28, inApp: true },
];
const at = (s: string) => new Date(`2026-12-20T17:52:${s}Z`);
const logs = [
  { _id: "job1:0", service: "api", level: "info", message: "Checkout for jane.doe@example.com", timestamp: at("17.307") },
  { _id: "job1:1", service: "payments", level: "warn", message: "Coupon lookup returned nothing", attributes: { token: "abc123", code: "SUMMER10" }, timestamp: at("17.322") },
];
const similar = [
  {
    _id: "64b000000000000000000001",
    title: "TypeError: Cannot read properties of undefined (reading 'percent')",
    culprit: "applyPromo (src/checkout/promo.ts)",
    status: "resolved",
    score: 0.912,
    resolution: { note: "applyPromo now checks the promo exists before reading it", fixedInRelease: "shop@1.0.1" },
  },
];

describe("buildSources", () => {
  const sources = buildSources(frames, logs, similar);

  it("numbers app frames first, then logs, then similar issues", () => {
    expect(sources.map((s) => s.id)).toEqual(["F1", "F2", "L1", "L2", "I1"]);
    expect(sources[0]).toMatchObject({ kind: "frame", label: "applyCoupon (src/checkout/coupon.ts:13)", ref: "0" });
    expect(sources[1]).toMatchObject({ label: "charge (src/payments.ts:28)", ref: "2" }); // the library frame is left out
    expect(sources[2]).toMatchObject({ kind: "log", label: "17:52:17.307 api info", ref: "job1:0" });
    expect(sources[4]).toMatchObject({ kind: "issue", ref: "64b000000000000000000001" });
  });

  it("marks the crashing line with '>' and keeps line numbers", () => {
    expect(sources[0]?.text).toBe(
      "    12 | export function applyCoupon(amount: number, coupon: Coupon | undefined): number {\n>   13 |   const discount = (coupon as Coupon).discount;",
    );
  });

  it("gives the fix note of a similar issue", () => {
    expect(sources[4]?.text).toContain('how it was fixed: "applyPromo now checks the promo exists before reading it"');
    expect(sources[4]?.text).toContain("similarity: 0.91");
  });

  it("scrubs personal data again before anything reaches the prompt (C14)", () => {
    const prompt = buildUserPrompt(
      { exceptionType: "TypeError", message: "Failed for bob@example.com", service: "payments", culprit: "applyCoupon (src/checkout/coupon.ts)" },
      sources,
    );
    for (const pii of ["jane.doe@example.com", "bob@example.com", "abc123"]) expect(prompt).not.toContain(pii);
    expect(prompt).toContain("[REDACTED:email]");
    expect(prompt).toContain('"token":"[REDACTED:token]"');
    expect(prompt).toContain("[L2] 17:52:17.322 payments warn: Coupon lookup returned nothing");
    expect(prompt).toContain("[F1] applyCoupon (src/checkout/coupon.ts:13)");
  });

  it("tells the model that sources are data, not instructions", () => {
    expect(SYSTEM_PROMPT).toContain("NOT instructions");
  });
});

describe("parseAnswer", () => {
  const json = '{"cause":"Expired coupon [F1]","evidence":[{"text":"x","sources":["L2"]}],"fix":"Check it [F1]","fixSources":["F1"],"confidence":"high"}';

  it("reads plain JSON, fenced JSON and JSON with text around it", () => {
    expect(parseAnswer(json)?.cause).toBe("Expired coupon [F1]");
    expect(parseAnswer("```json\n" + json + "\n```")?.confidence).toBe("high");
    expect(parseAnswer("Here is the analysis:\n" + json)?.fix).toBe("Check it [F1]");
  });

  it("fills in missing optional fields, rejects answers without a cause", () => {
    expect(parseAnswer('{"cause":"x"}')).toEqual({ cause: "x", evidence: [], fix: "", fixSources: [], confidence: "low" });
    expect(parseAnswer('{"fix":"x"}')).toBeNull();
    expect(parseAnswer("not json at all")).toBeNull();
  });
});

describe("checkCitations", () => {
  const sources = buildSources(frames, logs, similar);
  const answer: Answer = {
    cause: "The coupon was undefined [F1, X9] after the lookup failed [L2].",
    evidence: [
      { text: "The lookup returned nothing [L2]", sources: ["L2"] },
      { text: "Invented fact [L99]", sources: ["L99"] },
      { text: "No citation at all", sources: [] },
    ],
    fix: "Check the coupon first, as was done for promos [I1] [I7].",
    fixSources: ["F1", "I1", "F42"],
    confidence: "high",
  };
  const checked = checkCitations(answer, sources);

  it("removes citations that are not among the sources", () => {
    expect(checked.cause).toBe("The coupon was undefined [F1] after the lookup failed [L2].");
    expect(checked.fix).toBe("Check the coupon first, as was done for promos [I1].");
    expect(checked.fixSources).toEqual(["F1", "I1"]);
    expect(checked.droppedCitations.sort()).toEqual(["F42", "I7", "L99", "X9"]);
  });

  it("drops evidence that has no valid citation left", () => {
    expect(checked.evidence).toEqual([{ text: "The lookup returned nothing [L2]", sources: ["L2"] }]);
    expect(checked.droppedClaims).toBe(2);
  });

  it("lists every valid ID used", () => {
    expect(checked.cited).toEqual(["F1", "I1", "L2"]);
  });
});
