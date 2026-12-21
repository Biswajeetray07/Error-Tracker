import { describe, expect, it } from "vitest";
import { batchByTokens, makeChunks } from "./chunks.js";
import { CodeMap, MODULE, isTestFile, parseSource, type StoredFile } from "./code-map.js";
import { findRulesFile, pickCodeFiles, type TreeEntry } from "./repo.js";

// A tiny app, line by line (line numbers matter in the checks below)
const SOURCES: Record<string, string[]> = {
  "src/money.ts": [
    "export function round2(n: number): number {", // 1
    "  return Math.round(n * 100) / 100;",
    "}",
  ],
  "src/checkout/promo.ts": [
    'import { round2 } from "../money.js";', // 1
    "",
    "/** A promo */",
    "export interface Promo {", // 4
    "  code: string;",
    "  percent: number;",
    "}",
    "",
    'const promos: Promo[] = [{ code: "A", percent: 10 }];', // 9
    "",
    "export function findPromo(code: string): Promo | undefined {", // 11
    "  return promos.find((p) => p.code === code);",
    "}",
    "",
    "export const applyPromo = (total: number, promo: Promo | undefined): number => {", // 15
    "  const percent = (promo as Promo).percent;", // 16
    "  return round2(total * (1 - percent / 100));", // 17
    "};",
  ],
  "src/checkout/index.ts": [
    'export * from "./promo.js";', //
    'export { round2 as roundMoney } from "../money.js";',
  ],
  "src/cart.ts": [
    "export default class Cart {", // 1
    "  items: number[] = [];",
    "  total(): number {", // 3
    "    return this.items.reduce((a, b) => a + b, 0);",
    "  }",
    "  add = (n: number) => {", // 6
    "    this.items.push(n);",
    "  };",
    "}",
  ],
  "src/server.ts": [
    'import express from "express";', // 1
    'import { applyPromo, findPromo } from "./checkout/index.js";',
    'import * as money from "./money.js";',
    'import Cart from "./cart.js";',
    "",
    "const app = express();", // 6
    "",
    'app.post("/checkout", (req, res) => {', // 8
    "  const promo = findPromo(req.body.code);", // 9
    "  const cart = new Cart();", // 10
    "  res.json({ total: money.round2(applyPromo(cart.total(), promo)) });", // 11
    "});",
    "",
    'app.listen(3000, () => console.log("up"));', // 14
    'app.listen(3001, () => console.log("up"));', // 15
    "",
    "export const handlers = { applyPromo };", // 17
  ],
  "src/checkout/promo.test.ts": [
    'import { describe, expect, it } from "vitest";',
    'import { applyPromo } from "./promo.js";',
    "",
    'describe("applyPromo", () => {', // 4
    '  it("works", () => expect(applyPromo(100, undefined)).toBe(100));', // 5
    "});",
  ],
};

const text = (path: string) => SOURCES[path]!.join("\n");
const files: StoredFile[] = Object.keys(SOURCES).map((path) => ({ path, isTest: isTestFile(path), ...parseSource(path, text(path)) }));
const map = new CodeMap(files);
const file = (path: string) => files.find((f) => f.path === path)!;

describe("parseSource", () => {
  it("finds top-level functions, types and constants with their lines", () => {
    const symbols = file("src/checkout/promo.ts").symbols.map((s) => [s.name, s.kind, s.line, s.endLine, s.exported]);
    expect(symbols).toEqual([
      ["Promo", "interface", 4, 7, true],
      ["promos", "variable", 9, 9, false],
      ["findPromo", "function", 11, 13, true],
      ["applyPromo", "function", 15, 18, true],
    ]);
    const applyPromo = file("src/checkout/promo.ts").symbols.find((s) => s.name === "applyPromo")!;
    expect(applyPromo.signature).toBe("export const applyPromo = (total: number, promo: Promo | undefined): number =>");
  });

  it("finds class methods, including arrow-function properties", () => {
    const symbols = file("src/cart.ts").symbols.map((s) => [s.name, s.kind, s.line, s.endLine]);
    expect(symbols).toEqual([
      ["Cart", "class", 1, 9],
      ["Cart.total", "method", 3, 5],
      ["Cart.add", "method", 6, 8],
    ]);
    expect(file("src/cart.ts").exports).toEqual([{ local: "Cart", exported: "default" }]);
  });

  it("names anonymous functions in top-level code after the call they are passed to", () => {
    const names = file("src/server.ts").symbols.map((s) => s.name);
    expect(names).toEqual(["app", 'app.post("/checkout") handler', "app.listen() callback", "app.listen() callback #2", "handlers"]);
    // A function inside a named function belongs to that function: no extra symbol
    expect(file("src/checkout/promo.ts").symbols.some((s) => s.kind === "callback")).toBe(false);
  });

  it("records each use with the symbol it is in and how it is used", () => {
    const uses = file("src/server.ts").refs.map((r) => `${r.from} ${r.kind} ${r.name} @${r.line}`);
    expect(uses).toContain('app.post("/checkout") handler call findPromo @9');
    expect(uses).toContain('app.post("/checkout") handler new Cart @10');
    expect(uses).toContain('app.post("/checkout") handler call money.round2 @11');
    expect(uses).toContain('app.post("/checkout") handler call applyPromo @11');
    expect(uses).toContain(`${MODULE} ref app @8`);
    expect(uses).toContain("handlers ref applyPromo @17"); // { applyPromo } shorthand
    expect(uses).toContain("app call express @6");
    const promoUses = file("src/checkout/promo.ts").refs.map((r) => `${r.from} ${r.kind} ${r.name} @${r.line}`);
    expect(promoUses).toEqual(
      expect.arrayContaining(["applyPromo call round2 @17", "applyPromo type Promo @16", "findPromo ref promos @12", "promos type Promo @9"]),
    );
  });

  it("reads imports, re-exports and default exports", () => {
    expect(file("src/server.ts").imports.map((i) => [i.from, i.names.map((n) => `${n.imported}:${n.local}`)])).toEqual([
      ["express", ["default:express"]],
      ["./checkout/index.js", ["applyPromo:applyPromo", "findPromo:findPromo"]],
      ["./money.js", ["*:money"]],
      ["./cart.js", ["default:Cart"]],
    ]);
    expect(file("src/checkout/index.ts").reexports).toEqual([
      { from: "./promo.js", star: true, names: [] },
      { from: "../money.js", star: false, names: [{ imported: "round2", exported: "roundMoney" }] },
    ]);
  });
});

describe("CodeMap", () => {
  it("maps NodeNext imports (.js) to the .ts source, and folders to index files", () => {
    expect(map.resolveModule("src/server.ts", "./checkout/index.js")).toBe("src/checkout/index.ts");
    expect(map.resolveModule("src/server.ts", "./checkout")).toBe("src/checkout/index.ts");
    expect(map.resolveModule("src/checkout/promo.ts", "../money.js")).toBe("src/money.ts");
    expect(map.resolveModule("src/server.ts", "express")).toBeNull();
    expect(map.resolveModule("src/server.ts", "../../outside.js")).toBeNull();
  });

  it("follows re-exports to the real declaration", () => {
    expect(map.resolveExport("src/checkout/index.ts", "applyPromo")).toEqual({ path: "src/checkout/promo.ts", name: "applyPromo" });
    expect(map.resolveExport("src/checkout/index.ts", "roundMoney")).toEqual({ path: "src/money.ts", name: "round2" });
    expect(map.resolveExport("src/cart.ts", "default")).toEqual({ path: "src/cart.ts", name: "Cart" });
  });

  it("lists every caller of a function, across files and re-exports", () => {
    const callers = map.callersOf({ path: "src/checkout/promo.ts", name: "applyPromo" }).map((u) => `${u.path} ${u.from} ${u.kind} @${u.line}`);
    expect(callers.sort()).toEqual([
      'src/checkout/promo.test.ts describe("applyPromo") handler call @5',
      'src/server.ts app.post("/checkout") handler call @11',
      "src/server.ts handlers ref @17",
    ]);
    const round2 = map.callersOf({ path: "src/money.ts", name: "round2" }).map((u) => `${u.path} ${u.from}`);
    expect(round2.sort()).toEqual(['src/checkout/promo.ts applyPromo', 'src/server.ts app.post("/checkout") handler']); // money.round2 too
    expect(map.callersOf({ path: "src/cart.ts", name: "Cart" }).map((u) => u.kind)).toEqual(["new"]);
  });

  it("lists what a function uses", () => {
    const callees = map.calleesOf({ path: "src/checkout/promo.ts", name: "applyPromo" }).map((u) => `${u.kind} ${u.target.path}#${u.target.name}`);
    expect(callees).toEqual(["type src/checkout/promo.ts#Promo", "type src/checkout/promo.ts#Promo", "call src/money.ts#round2"]);
  });

  it("finds the innermost symbol at a line (where a stack frame points)", () => {
    expect(map.symbolAt("src/cart.ts", 4)?.name).toBe("Cart.total");
    expect(map.symbolAt("src/server.ts", 11)?.name).toBe('app.post("/checkout") handler');
    expect(map.symbolAt("src/server.ts", 2)).toBeNull();
  });

  it("finds the files and tests that import a file", () => {
    expect(map.importersOf("src/checkout/promo.ts")).toEqual(["src/checkout/index.ts", "src/checkout/promo.test.ts"]);
    expect(map.testsFor("src/checkout/promo.ts")).toEqual(["src/checkout/promo.test.ts"]);
    expect(map.testsFor("src/money.ts")).toEqual([]);
  });
});

describe("isTestFile", () => {
  it("recognises test files and folders", () => {
    expect(isTestFile("src/a.test.ts")).toBe(true);
    expect(isTestFile("src/a.spec.tsx")).toBe(true);
    expect(isTestFile("src/__tests__/a.ts")).toBe(true);
    expect(isTestFile("test/a.ts")).toBe(true);
    expect(isTestFile("src/latest.ts")).toBe(false);
    expect(isTestFile("src/contest/a.ts")).toBe(false);
  });
});

describe("pickCodeFiles", () => {
  const entries: TreeEntry[] = [
    { path: "shop", type: "tree", sha: "t0" },
    { path: "shop/src/a.ts", type: "blob", sha: "s1", size: 10 },
    { path: "shop/src/a.test.ts", type: "blob", sha: "s2", size: 10 },
    { path: "shop/node_modules/x/index.js", type: "blob", sha: "s3", size: 10 },
    { path: "shop/dist/a.js", type: "blob", sha: "s4", size: 10 },
    { path: "shop/.github/scripts/x.js", type: "blob", sha: "s5", size: 10 },
    { path: "shop/src/types.d.ts", type: "blob", sha: "s6", size: 10 },
    { path: "shop/src/big.ts", type: "blob", sha: "s7", size: 300_000 },
    { path: "shop/README.md", type: "blob", sha: "s8", size: 10 },
    { path: "other/src/b.ts", type: "blob", sha: "s9", size: 10 },
  ];

  it("keeps the app's own source files, with paths inside the root folder", () => {
    const { files: picked, skipped } = pickCodeFiles(entries, "shop");
    expect(picked.map((f) => [f.path, f.repoPath, f.isTest]).sort()).toEqual([
      ["src/a.test.ts", "shop/src/a.test.ts", true],
      ["src/a.ts", "shop/src/a.ts", false],
    ]);
    expect(skipped).toBe(1); // big.ts
  });

  it("takes the whole repo when the root folder is the repo root", () => {
    expect(pickCodeFiles(entries, "").files.map((f) => f.path).sort()).toEqual(["other/src/b.ts", "shop/src/a.test.ts", "shop/src/a.ts"]);
  });

  it("finds TRACEWISE.md in the root folder first, then at the repo root", () => {
    const rules: TreeEntry[] = [
      { path: "TRACEWISE.md", type: "blob", sha: "r1" },
      { path: "shop/TRACEWISE.md", type: "blob", sha: "r2" },
    ];
    expect(findRulesFile(rules, "shop")?.sha).toBe("r2");
    expect(findRulesFile(rules, "")?.sha).toBe("r1");
    expect(findRulesFile(rules, "other")?.sha).toBe("r1");
    expect(findRulesFile([], "")).toBeNull();
  });
});

describe("code search chunks", () => {
  it("makes one chunk per function and type, with its doc comment", () => {
    const chunks = makeChunks("src/checkout/promo.ts", file("src/checkout/promo.ts").symbols, text("src/checkout/promo.ts"));
    // `const promos = [...]` is a one-line private constant: left out
    expect(chunks.map((c) => c.symbol)).toEqual(["Promo", "findPromo", "applyPromo"]);
    expect(chunks[0]!.text).toContain("/** A promo */");
    expect(chunks[2]!.text.split("\n")[0]).toBe("// src/checkout/promo.ts: function applyPromo (lines 15-18)");
  });

  it("batches by estimated tokens", () => {
    const items = Array.from({ length: 5 }, (_, i) => ({ text: "x".repeat(30), i })); // 10 tokens each
    expect(batchByTokens(items, 25).map((b) => b.length)).toEqual([2, 2, 1]);
    expect(batchByTokens([{ text: "x".repeat(300) }, { text: "y" }], 25).map((b) => b.length)).toEqual([1, 1]);
  });
});
