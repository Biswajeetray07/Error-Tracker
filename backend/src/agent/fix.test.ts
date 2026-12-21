import { describe, expect, it } from "vitest";
import { CodeMap, isTestFile, parseSource, type StoredFile } from "./code-map.js";
import { diffLines, formatDiff } from "./diff.js";
import { applyEdits, parseEdits } from "./edits.js";
import { checkPlan, parsePlan, sameSymbol, type Plan } from "./fix-prompt.js";
import { checkPatch, type SafetyItem } from "./safety.js";

// A tiny shop with the same kind of crash as the demo shop (line numbers matter)
const SOURCES: Record<string, string[]> = {
  "src/money.ts": ["export function round2(n: number): number {", "  return Math.round(n * 100) / 100;", "}"],
  "src/promo.ts": [
    'import { round2 } from "./money.js";', // 1
    "",
    "export interface Promo {", // 3
    "  code: string;",
    "  percent: number;",
    "}",
    "",
    'const promos: Promo[] = [{ code: "A", percent: 10 }];', // 8
    "",
    "export function findPromo(code: string): Promo | undefined {", // 10
    "  return promos.find((p) => p.code === code);",
    "}",
    "",
    "/** Apply a promo to a total */", // 14
    "export function applyPromo(total: number, promo: Promo | undefined): number {", // 15
    "  const percent = (promo as Promo).percent;", // 16
    "  return round2(total * (1 - percent / 100));", // 17
    "}", // 18
    "",
    "export function other(): number {", // 20
    "  return 1;",
    "}",
  ],
  "src/server.ts": [
    'import express from "express";',
    'import { applyPromo, findPromo } from "./promo.js";',
    "",
    "const app = express();",
    "",
    'app.post("/checkout", (req, res) => {', // 6
    "  const promo = findPromo(req.body.code);",
    "  res.json({ total: applyPromo(100, promo) });", // 8
    "});",
  ],
  "src/promo.test.ts": [
    'import { describe, expect, it } from "vitest";',
    'import { applyPromo } from "./promo.js";',
    "",
    'describe("applyPromo", () => {',
    '  it("applies a percentage", () => expect(applyPromo(100, { code: "A", percent: 10 })).toBe(90));',
    "});",
  ],
};

const before = new Map(Object.entries(SOURCES).map(([path, lines]) => [path, `${lines.join("\n")}\n`]));
const files: StoredFile[] = [...before].map(([path, text]) => ({ path, isTest: isTestFile(path), ...parseSource(path, text) }));
const map = new CodeMap(files);
const HANDLER = 'app.post("/checkout") handler';

function makePlan(overrides: Partial<Plan> = {}): Plan {
  return {
    cause: "applyPromo reads percent of an undefined promo",
    approach: "Return the total unchanged when there is no promo",
    changes: [{ file: "src/promo.ts", symbol: "applyPromo", change: "handle a missing promo" }],
    callers: [{ file: "src/server.ts", symbol: HANDLER, effect: "unknown codes no longer crash checkout" }],
    behaviourChange: "An unknown promo code gives no discount instead of a 500",
    test: { file: "src/promo.test.ts", name: "keeps the total without a promo", checks: "applyPromo(100, undefined) is 100" },
    risks: [],
    why: [{ text: "The stack trace ends in applyPromo", sources: ["F1"] }],
    ...overrides,
  };
}

// --- diff ----------------------------------------------------------------------------

describe("diffLines", () => {
  it("finds the changed line, with line numbers on both sides", () => {
    const d = diffLines("a\nb\nc\n", "a\nB\nc\n");
    expect(d.added).toBe(1);
    expect(d.removed).toBe(1);
    expect(d.hunks).toHaveLength(1);
    const lines = d.hunks[0]!.lines;
    expect(lines.find((l) => l.kind === "del")).toMatchObject({ text: "b", oldLine: 2 });
    expect(lines.find((l) => l.kind === "add")).toMatchObject({ text: "B", newLine: 2 });
  });

  it("gives no hunks for identical text", () => {
    expect(diffLines("x\ny\n", "x\ny\n")).toEqual({ hunks: [], added: 0, removed: 0 });
  });

  it("keeps far-apart changes in separate hunks", () => {
    const old = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join("\n");
    const changed = old.replace("line 2\n", "line two\n").replace("line 28", "line twenty-eight");
    expect(diffLines(old, changed).hunks).toHaveLength(2);
  });

  it("formats a unified diff", () => {
    const text = formatDiff("src/a.ts", diffLines("a\nb\n", "a\nB\n"));
    expect(text).toContain("--- a/src/a.ts");
    expect(text).toContain("+++ b/src/a.ts");
    expect(text).toContain("-b");
    expect(text).toContain("+B");
  });
});

// --- edit blocks ---------------------------------------------------------------------

describe("parseEdits", () => {
  it("reads FIND/REPLACE and APPEND blocks, with or without code fences", () => {
    const reply = [
      "FILE: src/promo.ts",
      "<<<<<<< FIND",
      "  const percent = (promo as Promo).percent;",
      "=======",
      "  const percent = promo?.percent ?? 0;",
      ">>>>>>> REPLACE",
      "",
      "FILE: `./src/promo.test.ts`",
      "<<<<<<< APPEND",
      "```ts",
      'it("x", () => {});',
      "```",
      ">>>>>>> END",
    ].join("\n");
    const { edits, errors } = parseEdits(reply);
    expect(errors).toEqual([]);
    expect(edits).toEqual([
      { file: "src/promo.ts", kind: "replace", find: "  const percent = (promo as Promo).percent;", replace: "  const percent = promo?.percent ?? 0;" },
      { file: "src/promo.test.ts", kind: "append", text: 'it("x", () => {});' },
    ]);
  });

  it("explains what is wrong", () => {
    expect(parseEdits("Sure! Here is the fix.").errors[0]).toMatch(/No edit blocks/);
    expect(parseEdits("FILE: a.ts\n<<<<<<< FIND\nx\n>>>>>>> REPLACE").errors[0]).toMatch(/no ======= line/);
    expect(parseEdits("<<<<<<< APPEND\nx\n>>>>>>> END").errors[0]).toMatch(/no "FILE: <path>"/);
    expect(parseEdits("FILE: a.ts\n<<<<<<< FIND\nx\n=======\ny").errors[0]).toMatch(/not closed/);
  });
});

describe("applyEdits", () => {
  it("replaces text even when the model re-indented it", () => {
    const find = "    const percent = (promo as Promo).percent;\n    return round2(total * (1 - percent / 100));"; // 4 spaces, the file has 2
    const replace = "  const percent = promo?.percent ?? 0;\n  return round2(total * (1 - percent / 100));";
    const { changed, errors } = applyEdits(before, [{ file: "src/promo.ts", kind: "replace", find, replace }]);
    expect(errors).toEqual([]);
    expect(changed.get("src/promo.ts")).toContain(`): number {\n${replace}\n}`);
  });

  it("refuses FIND text that is missing or not unique", () => {
    expect(applyEdits(before, [{ file: "src/promo.ts", kind: "replace", find: "nope", replace: "" }]).errors[0]).toMatch(/not found/);
    expect(applyEdits(before, [{ file: "src/promo.ts", kind: "replace", find: "}", replace: "" }]).errors[0]).toMatch(/appears \d+ times/);
  });

  it("appends with a blank line, creates only new files, and ignores files it was not given", () => {
    const r = applyEdits(before, [
      { file: "src/promo.test.ts", kind: "append", text: "// more" },
      { file: "src/new.test.ts", kind: "create", text: "// new" },
      { file: "src/money.ts", kind: "create", text: "// overwrite" },
      { file: "src/secret.ts", kind: "append", text: "x" },
    ]);
    expect(r.changed.get("src/promo.test.ts")).toMatch(/\}\);\n\n\/\/ more\n$/);
    expect(r.changed.get("src/new.test.ts")).toBe("// new\n");
    expect([...r.created]).toEqual(["src/new.test.ts"]);
    expect(r.errors).toEqual([expect.stringMatching(/money\.ts already exists/), expect.stringMatching(/secret\.ts is not one of the files/)]);
  });

  it("drops an edit that changes nothing", () => {
    const line = "  return 1;";
    expect(applyEdits(before, [{ file: "src/promo.ts", kind: "replace", find: line, replace: line }]).changed.size).toBe(0);
  });
});

// --- the plan ------------------------------------------------------------------------

describe("parsePlan", () => {
  it("finds the JSON in a chatty reply and cleans the paths", () => {
    const reply = `Here is my plan:\n\`\`\`json\n${JSON.stringify(makePlan({ test: { file: "./src/promo.test.ts", name: "t", checks: "" } }))}\n\`\`\``;
    const parsed = parsePlan(reply);
    expect("plan" in parsed && parsed.plan.test.file).toBe("src/promo.test.ts");
  });

  it("says why a plan can't be read", () => {
    expect(parsePlan("no json here")).toEqual({ error: "The reply has no JSON object" });
    expect(parsePlan("{ not json }")).toMatchObject({ error: expect.stringMatching(/not valid/) });
    expect(parsePlan('{"cause": "x"}')).toMatchObject({ error: expect.stringMatching(/approach/) });
  });
});

describe("sameSymbol", () => {
  it("matches the same function written differently", () => {
    expect(sameSymbol(HANDLER, "app.post('/checkout') handler")).toBe(true);
    expect(sameSymbol(HANDLER, "POST /checkout handler")).toBe(true);
    expect(sameSymbol("applyPromo", "applypromo")).toBe(true);
    expect(sameSymbol("applyPromo", "findPromo")).toBe(false);
    expect(sameSymbol("app", "apply")).toBe(false); // too short to count as part of a name
  });
});

describe("checkPlan", () => {
  it("accepts a plan that names every caller", () => {
    expect(checkPlan(makePlan(), map)).toEqual([]);
  });

  it("fixes a symbol name written in another case", () => {
    const plan = makePlan({ changes: [{ file: "src/promo.ts", symbol: "applypromo", change: "" }] });
    expect(checkPlan(plan, map)).toEqual([]);
    expect(plan.changes[0]!.symbol).toBe("applyPromo");
  });

  it("requires every caller (the caller rule)", () => {
    const problems = checkPlan(makePlan({ callers: [] }), map);
    expect(problems).toEqual([expect.stringMatching(/app\.post\("\/checkout"\) handler in src\/server\.ts \(line 8\) uses applyPromo/)]);
  });

  it("rejects unknown files and functions, test files, and a test file name that isn't one", () => {
    const problems = checkPlan(
      makePlan({
        changes: [
          { file: "src/nope.ts", symbol: "x", change: "" },
          { file: "src/promo.ts", symbol: "applyDiscount", change: "" },
          { file: "src/promo.test.ts", symbol: "x", change: "" },
        ],
        test: { file: "src/promo.spec-helper.ts", name: "t", checks: "" },
      }),
      map,
    );
    expect(problems).toEqual([
      expect.stringMatching(/src\/nope\.ts is not a file of this app/),
      expect.stringMatching(/has no function "applyDiscount" \(it has: .*applyPromo/),
      expect.stringMatching(/is a test file/),
      expect.stringMatching(/"test\.file".*is not a test file name/),
    ]);
  });

  it("refuses a fix only in a route handler (no test can call it)", () => {
    const plan = makePlan({ changes: [{ file: "src/server.ts", symbol: HANDLER, change: "skip applyPromo without a promo" }], callers: [] });
    expect(checkPlan(plan, map)).toEqual([expect.stringMatching(/is a callback \(route handler\) that no test can import/)]);
    // With the function that crashed changed too, it is fine
    const both = makePlan({ changes: [...makePlan().changes, { file: "src/server.ts", symbol: HANDLER, change: "" }], callers: [] });
    expect(checkPlan(both, map)).toEqual([]);
  });

  it("limits a fix to 3 files", () => {
    const changes = ["a", "b", "c", "d"].map((f) => ({ file: `src/${f}.ts`, symbol: "x", change: "" }));
    expect(checkPlan(makePlan({ changes }), map)[0]).toMatch(/touches 4 files/);
  });
});

// --- safety checks on the patch ------------------------------------------------------

const GOOD_FIX = [
  "FILE: src/promo.ts",
  "<<<<<<< FIND",
  "  const percent = (promo as Promo).percent;",
  "  return round2(total * (1 - percent / 100));",
  "=======",
  "  if (!promo) return total;",
  "  return round2(total * (1 - promo.percent / 100));",
  ">>>>>>> REPLACE",
];
const NEW_TEST = [
  "FILE: src/promo.test.ts",
  "<<<<<<< APPEND",
  'describe("applyPromo without a promo", () => {',
  '  it("keeps the total without a promo", () => expect(applyPromo(100, undefined)).toBe(100));',
  "});",
  ">>>>>>> END",
];

function check(reply: string[], plan = makePlan()): SafetyItem[] {
  const { edits, errors } = parseEdits(reply.join("\n"));
  expect(errors).toEqual([]);
  const applied = applyEdits(before, edits);
  expect(applied.errors).toEqual([]);
  return checkPatch({ plan, map, before, after: applied.changed });
}
const failed = (items: SafetyItem[]) => items.filter((i) => !i.ok).map((i) => i.name);

describe("checkPatch", () => {
  it("passes a small fix inside the planned function, with a new test", () => {
    const items = check([...GOOD_FIX, ...NEW_TEST]);
    expect(failed(items)).toEqual([]);
    expect(items.map((i) => i.name)).toEqual([
      "Only the planned files",
      "Changes stay inside the planned functions",
      "Existing tests unchanged",
      "New test added",
      "New test checks the changed code",
      "Small change",
      "No hidden errors",
      "Valid TypeScript syntax",
      "Callers still match",
      "No new packages",
    ]);
  });

  it("needs a new test", () => {
    expect(failed(check(GOOD_FIX))).toEqual(["New test added", "New test checks the changed code"]);
  });

  it("needs the new test to import the changed file", () => {
    const reply = [
      ...GOOD_FIX,
      "FILE: src/money.test.ts",
      "<<<<<<< CREATE",
      'import { expect, it } from "vitest";',
      'import { round2 } from "./money.js";',
      "",
      'it("rounds", () => expect(round2(1.005)).toBe(1.01));',
      ">>>>>>> END",
    ];
    const items = check(reply, makePlan({ test: { file: "src/money.test.ts", name: "rounds", checks: "" } }));
    expect(failed(items)).toEqual(["New test checks the changed code"]);
    expect(items.find((i) => i.name === "New test checks the changed code")!.detail).toMatch(/does not import src\/promo\.ts/);
  });

  it("catches a new test appended outside its describe block", () => {
    const reply = [...GOOD_FIX, "FILE: src/promo.test.ts", "<<<<<<< APPEND", '  it("keeps the total", () => expect(applyPromo(100, undefined)).toBe(100));', ">>>>>>> END"];
    const items = check(reply);
    expect(failed(items)).toEqual(["New test added"]);
    expect(items.find((i) => i.name === "New test added")!.detail).toMatch(/promo\.test\.ts:8: the new test is outside any describe block/);
  });

  it("catches hidden errors and changes outside the plan", () => {
    const reply = [
      "FILE: src/promo.ts",
      "<<<<<<< FIND",
      "  const percent = (promo as Promo).percent;",
      "  return round2(total * (1 - percent / 100));",
      "=======",
      "  try {",
      "    return round2(total * (1 - (promo as any).percent / 100));",
      "  } catch {",
      "    return total;",
      "  }",
      ">>>>>>> REPLACE",
      "<<<<<<< FIND",
      "  return 1;",
      "=======",
      "  return 2;",
      ">>>>>>> REPLACE",
      ...NEW_TEST,
    ];
    const items = check(reply);
    expect(failed(items)).toEqual(["Changes stay inside the planned functions", "No hidden errors"]);
    expect(items.find((i) => i.name === "Changes stay inside the planned functions")!.detail).toContain("src/promo.ts:21");
  });

  it("protects existing tests and unplanned files", () => {
    const reply = [
      ...GOOD_FIX,
      "FILE: src/promo.test.ts",
      "<<<<<<< FIND",
      ".toBe(90)",
      "=======",
      ".toBe(91)",
      ">>>>>>> REPLACE",
      "<<<<<<< APPEND",
      'it("keeps the total", () => expect(applyPromo(100, undefined)).toBe(100));',
      ">>>>>>> END",
      "FILE: src/money.ts",
      "<<<<<<< FIND",
      "  return Math.round(n * 100) / 100;",
      "=======",
      "  return Math.round(n * 100) / 100 + 0;",
      ">>>>>>> REPLACE",
    ];
    expect(failed(check(reply))).toEqual(["Only the planned files", "Changes stay inside the planned functions", "Existing tests unchanged"]);
  });

  it("flags a changed signature whose callers were not updated", () => {
    const reply = [
      "FILE: src/promo.ts",
      "<<<<<<< FIND",
      "export function applyPromo(total: number, promo: Promo | undefined): number {",
      "  const percent = (promo as Promo).percent;",
      "=======",
      "export function applyPromo(total: number, promo: Promo | undefined, strict: boolean): number {",
      "  if (!promo) return total;",
      "  const percent = promo.percent;",
      ">>>>>>> REPLACE",
      ...NEW_TEST,
    ];
    const items = check(reply);
    expect(failed(items)).toEqual(["Callers still match"]);
    expect(items.find((i) => i.name === "Callers still match")!.detail).toContain("src/server.ts");
  });

  it("flags new packages and broken syntax", () => {
    const reply = [
      "FILE: src/promo.ts",
      "<<<<<<< FIND",
      'import { round2 } from "./money.js";',
      "=======",
      'import { round2 } from "./money.js";',
      'import _ from "lodash";',
      ">>>>>>> REPLACE",
      "<<<<<<< FIND",
      "  const percent = (promo as Promo).percent;",
      "=======",
      "  const percent = (promo as Promo).percent +;",
      ">>>>>>> REPLACE",
      ...NEW_TEST,
    ];
    expect(failed(check(reply))).toEqual(["Valid TypeScript syntax", "No new packages"]);
  });
});
