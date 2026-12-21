import { describe, expect, it } from "vitest";
import { logExcerpt, runsVerdict } from "./ci.js";
import type { Plan } from "./fix-prompt.js";
import { commitMessage, pullRequestText } from "./pr-text.js";

describe("runsVerdict", () => {
  const run = (status: string, conclusion: string | null = null) => ({ status, conclusion });

  it("waits until every run has finished (no run yet = waiting)", () => {
    expect(runsVerdict([])).toBe("pending");
    expect(runsVerdict([run("queued")])).toBe("pending");
    expect(runsVerdict([run("completed", "success"), run("in_progress")])).toBe("pending");
  });

  it("passes only when every run passed or was skipped", () => {
    expect(runsVerdict([run("completed", "success"), run("completed", "skipped")])).toBe("passed");
    expect(runsVerdict([run("completed", "success"), run("completed", "failure")])).toBe("failed");
    expect(runsVerdict([run("completed", "cancelled")])).toBe("failed");
    expect(runsVerdict([run("completed", "timed_out")])).toBe("failed");
  });
});

// A GitHub Actions job log: timestamps, groups per step, colour codes, an error at the end
const LOG = [
  "2026-12-21T12:00:00.0000000Z ##[group]Run actions/checkout@v4",
  "2026-12-21T12:00:01.0000000Z checking out",
  "2026-12-21T12:00:02.0000000Z ##[endgroup]",
  "2026-12-21T12:00:03.0000000Z ##[group]Run npm test",
  "2026-12-21T12:00:03.1000000Z \u001b[36;1mnpm test\u001b[0m",
  "2026-12-21T12:00:03.2000000Z ##[endgroup]",
  "2026-12-21T12:00:04.0000000Z  FAIL  src/checkout/promo.test.ts > applyPromo > keeps the total",
  "2026-12-21T12:00:04.1000000Z AssertionError: expected 100 to be 101",
  "2026-12-21T12:00:05.0000000Z ##[error]Process completed with exit code 1.",
  "2026-12-21T12:00:06.0000000Z Post job cleanup.",
].join("\r\n");

describe("logExcerpt", () => {
  it("keeps the failed step, from its start to the error, without timestamps or colours", () => {
    expect(logExcerpt(LOG)).toBe(
      [
        "Run npm test",
        "npm test",
        " FAIL  src/checkout/promo.test.ts > applyPromo > keeps the total",
        "AssertionError: expected 100 to be 101",
        "ERROR: Process completed with exit code 1.",
      ].join("\n"),
    );
  });

  it("cuts long output from the top", () => {
    const long = Array.from({ length: 500 }, (_, i) => `line ${i}`).join("\n");
    const text = logExcerpt(long, 200);
    expect(text.startsWith("[... earlier output cut]")).toBe(true);
    expect(text.endsWith("line 499")).toBe(true);
  });
});

const plan: Plan = {
  cause: "applyPromo reads percent of an undefined promo",
  approach: "Return the total unchanged when there is no promo",
  changes: [{ file: "src/checkout/promo.ts", symbol: "applyPromo", change: "guard for a missing promo" }],
  callers: [],
  behaviourChange: "An expired code gives no discount instead of a 500",
  test: { file: "src/checkout/promo.test.ts", name: "keeps the total without a promo", checks: "applyPromo(100, undefined) is 100" },
  risks: ["Check that no caller relies on the crash"],
  why: [],
};

describe("pull request and commit texts", () => {
  it("writes a pull request a reviewer can check", () => {
    const { title, body } = pullRequestText({
      issueTitle: "TypeError: Cannot read properties of undefined (reading 'percent')",
      issueUrl: "http://localhost:5173/projects/p/issues/i",
      plan,
      files: [
        { path: "src/checkout/promo.ts", isTest: false, added: 2, removed: 1 },
        { path: "src/checkout/promo.test.ts", isTest: true, added: 6, removed: 0 },
      ],
      impact: [
        { from: 'app.post("/checkout") handler', path: "src/server.ts", line: 37, isTest: false, effect: "no change needed" },
        { from: 'describe("applyPromo") handler', path: "src/checkout/promo.test.ts", line: 22, isTest: true, effect: "" },
      ],
      safety: [
        { name: "Small change", ok: true, detail: "" },
        { name: "No hidden errors", ok: true, detail: "" },
      ],
      attempt: 2,
      runUrl: "https://github.com/o/r/actions/runs/1",
      model: "qwen/qwen3.8-27b",
    });
    expect(title).toBe("Fix: TypeError: Cannot read properties of undefined (reading 'percent')");
    expect(body).toContain("([Tracewise issue](http://localhost:5173/projects/p/issues/i))");
    expect(body).toContain("- `applyPromo` (src/checkout/promo.ts): guard for a missing promo");
    expect(body).toContain("- src/checkout/promo.test.ts (+6 -0) (test)");
    expect(body).toContain('- app.post("/checkout") handler (src/server.ts:37): no change needed');
    expect(body).not.toContain('describe("applyPromo")'); // test callers are not listed
    expect(body).toContain("GitHub Actions passed on attempt 2 of 3 ([run](https://github.com/o/r/actions/runs/1))");
    expect(body).toContain("Safety checks before committing: 2/2 passed");
    expect(body).toContain("- Check that no caller relies on the crash");
    expect(body).toContain("The agent never merges.");
  });

  it("keeps the commit subject short", () => {
    const message = commitMessage("applyPromo", "TypeError: Cannot read properties of undefined (reading 'percent')", plan.approach, "http://x/i");
    const [subject, blank, ...rest] = message.split("\n");
    expect(subject!.length).toBeLessThanOrEqual(72);
    expect(subject!.startsWith("Fix crash in applyPromo: TypeError")).toBe(true);
    expect(blank).toBe("");
    expect(rest).toEqual([plan.approach, "", "Tracewise issue: http://x/i"]);
  });
});
