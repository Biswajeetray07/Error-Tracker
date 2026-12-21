// What the fix agent sends to the model, and the checks on what comes back
// (Phase 12c). Pure functions: unit-tested in fix.test.ts.
//
//   1. PLAN  (JSON): cause, which functions change, every caller, the new test, risks
//      -> checkPlan(): the files and functions exist, no caller is forgotten,
//         existing tests are not changed (the "caller rule" from the ROADMAP)
//   2. PATCH (edit blocks, see edits.ts) for the approved plan only
import { scrubText } from "tracewise-sdk/scrub";
import { z } from "zod";
import { MODULE, isTestFile, type CodeMap, type CodeSymbol, type SymbolRef, type Use } from "./code-map.js";

// --- The plan -----------------------------------------------------------------------------

const PlanSchema = z.object({
  cause: z.string().min(1),
  approach: z.string().min(1),
  changes: z.array(z.object({ file: z.string().min(1), symbol: z.string().min(1), change: z.string().default("") })).min(1).max(6),
  callers: z.array(z.object({ file: z.string(), symbol: z.string(), effect: z.string().default("") })).default([]),
  behaviourChange: z.string().default(""),
  test: z.object({ file: z.string().min(1), name: z.string().min(1), checks: z.string().default("") }),
  risks: z.array(z.string()).default([]),
  why: z.array(z.object({ text: z.string(), sources: z.array(z.string()).default([]) })).default([]),
});
export type Plan = z.infer<typeof PlanSchema>;

/** The JSON object in a reply (models sometimes add text or ``` around it) */
export function parsePlan(reply: string): { plan: Plan } | { error: string } {
  const start = reply.indexOf("{");
  const end = reply.lastIndexOf("}");
  if (start === -1 || end <= start) return { error: "The reply has no JSON object" };
  let json: unknown;
  try {
    json = JSON.parse(reply.slice(start, end + 1));
  } catch (err) {
    return { error: `The JSON is not valid (${err instanceof Error ? err.message : err})` };
  }
  const parsed = PlanSchema.safeParse(json);
  if (!parsed.success) {
    return { error: `The JSON does not match the format: ${parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ")}` };
  }
  const plan = parsed.data;
  const clean = (p: string) => p.trim().replace(/^\.?\//, "").replace(/\\/g, "/");
  plan.changes = plan.changes.map((c) => ({ ...c, file: clean(c.file), symbol: c.symbol.trim() }));
  plan.callers = plan.callers.map((c) => ({ ...c, file: clean(c.file), symbol: c.symbol.trim() }));
  plan.test = { ...plan.test, file: clean(plan.test.file) };
  return { plan };
}

/** "app.post("/checkout") handler" ~ "app.post('/checkout') handler" ~ "POST /checkout handler" */
export function sameSymbol(a: string, b: string): boolean {
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  const x = norm(a);
  const y = norm(b);
  return x === y || (x.length >= 4 && y.includes(x)) || (y.length >= 4 && x.includes(y));
}

/**
 * The symbol the model meant: the exact name, else the same name in another
 * case, else the closest partial match ("applypromo" is applyPromo, not the
 * shorter Promo type that it also contains).
 */
function closestSymbol<T extends { name: string }>(symbols: T[], wanted: string): T | undefined {
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  const target = norm(wanted);
  return (
    symbols.find((s) => s.name === wanted) ??
    symbols.find((s) => norm(s.name) === target) ??
    symbols
      .filter((s) => sameSymbol(s.name, wanted))
      .sort((a, b) => Math.abs(norm(a.name).length - target.length) - Math.abs(norm(b.name).length - target.length))[0]
  );
}

/** Uses of a symbol outside tests, one per calling function */
export function appCallers(map: CodeMap, target: SymbolRef): Use[] {
  const seen = new Map<string, Use>();
  for (const u of map.callersOf(target)) {
    if (map.files.get(u.path)?.isTest) continue;
    const key = `${u.path}|${u.from}`;
    if (!seen.has(key)) seen.set(key, u);
  }
  return [...seen.values()];
}

/** Problems with a plan, checked against the code map (empty = the plan may be used) */
export function checkPlan(plan: Plan, map: CodeMap): string[] {
  const problems: string[] = [];
  const files = new Set(plan.changes.map((c) => c.file));
  if (files.size > 3) problems.push(`"changes" touches ${files.size} files: keep the fix to at most 3 files`);

  const changed: SymbolRef[] = [];
  const callbacks: string[] = [];
  for (const c of plan.changes) {
    const file = map.files.get(c.file);
    if (!file) {
      problems.push(`"changes": ${c.file} is not a file of this app`);
      continue;
    }
    if (file.isTest) {
      problems.push(`"changes": ${c.file} is a test file. Existing tests must not change; put the new test in "test"`);
      continue;
    }
    const symbol = closestSymbol(file.symbols, c.symbol);
    if (!symbol) {
      const names = file.symbols.filter((s) => s.kind !== "interface" && s.kind !== "type").map((s) => s.name);
      problems.push(`"changes": ${c.file} has no function "${c.symbol}" (it has: ${names.join(", ") || "none"})`);
      continue;
    }
    c.symbol = symbol.name; // the exact name, for the checks after the patch
    changed.push({ path: c.file, name: symbol.name });
    if (symbol.kind === "callback") callbacks.push(symbol.name);
  }

  // The new test must be able to call the changed code: a route handler can't be imported by a test
  if (changed.length > 0 && callbacks.length === changed.length) {
    problems.push(
      `"changes": ${callbacks.join(", ")} is a callback (route handler) that no test can import or call, so a new test couldn't show the fix works. ` +
        "Put the fix in a named, exported function (for example the function that crashed); a handler may change too, but not alone",
    );
  }

  // Caller rule: every function that uses a changed function must be in the plan
  for (const target of changed) {
    for (const u of appCallers(map, target)) {
      if (changed.some((c) => c.path === u.path && c.name === u.from)) continue; // changed itself
      const listed = plan.callers.some((p) => p.file === u.path && sameSymbol(p.symbol, u.from));
      if (!listed) problems.push(`"callers": ${u.from === MODULE ? "top-level code" : u.from} in ${u.path} (line ${u.line}) uses ${target.name} but is not in your list`);
    }
  }

  if (!isTestFile(plan.test.file)) {
    problems.push(`"test.file": ${plan.test.file} is not a test file name (it must end in .test.ts, like the existing tests)`);
  }
  return problems;
}

// --- Context for the model -------------------------------------------------------------------

export interface CrashFrame {
  path: string;
  line: number;
  /** Code-map symbol at that line */
  symbol: string | null;
}

export interface FixContextInput {
  error: { exceptionType: string; message: string; release?: string | null };
  /** The app's own frames, innermost first; [0] is where it crashed */
  frames: CrashFrame[];
  map: CodeMap;
  /** File texts read from GitHub (path -> text) */
  texts: ReadonlyMap<string, string>;
  summaries: ReadonlyMap<string, string>;
  rules: string | null;
  ai: { cause?: string | null; fix?: string | null; sources: { id: string; label?: string | null; text?: string | null }[] } | null;
  /** "Try another way": what the user wants done differently */
  hint?: string | null;
  /** The previous preview, so the model does not repeat it */
  previous?: { approach: string; status: string } | null;
}

const MAX_FILE_CHARS = 7000;
const MAX_SNIPPET_CHARS = 2500;

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}\n// ... (cut here)` : text);
const fence = (code: string) => `\`\`\`ts\n${scrubText(code)}\n\`\`\``;

function snippet(text: string, from: number, to: number): string {
  return text.split("\n").slice(from - 1, to).join("\n");
}

/** Files the model needs: where it crashed, the other frames, all callers, the tests, the types used */
export function filesForFix(map: CodeMap, frames: CrashFrame[]): string[] {
  const top = frames[0];
  if (!top) return [];
  const paths = new Set<string>([top.path, ...frames.map((f) => f.path)]);
  if (top.symbol) {
    const target = { path: top.path, name: top.symbol };
    for (const u of appCallers(map, target)) paths.add(u.path);
    for (const u of map.calleesOf(target)) if (u.target.path !== top.path) paths.add(u.target.path);
  }
  for (const t of map.testsFor(top.path)) paths.add(t);
  return [...paths];
}

const KIND_TEXT: Record<string, string> = { call: "calls it", new: "creates it", ref: "uses it", type: "uses its type" };

export function buildPlanPrompt(input: FixContextInput): string {
  const { map, texts, frames } = input;
  const top = frames[0]!;
  const parts: string[] = [];
  const crashName = top.symbol ?? "(top-level code)";

  parts.push(
    "# The crash",
    `${input.error.exceptionType}: ${scrubText(input.error.message)}`,
    `It crashed in ${crashName} (${top.path}, line ${top.line})${input.error.release ? `, release ${input.error.release}` : ""}.`,
    "",
    "Stack (the app's own code, innermost first):",
    ...frames.map((f) => `- ${f.symbol ?? "(top-level code)"} (${f.path}:${f.line})`),
  );

  if (input.ai) {
    parts.push("", "# AI analysis of this crash (cite these source ids in \"why\")");
    if (input.ai.cause) parts.push(`Likely cause: ${input.ai.cause}`);
    if (input.ai.fix) parts.push(`Suggested fix: ${input.ai.fix}`);
    for (const s of input.ai.sources) parts.push(`[${s.id}] ${s.label ?? ""}\n${clip(s.text ?? "", 600)}`);
  }

  parts.push("", "# Project rules (TRACEWISE.md): follow them", input.rules ? clip(input.rules, 4000) : "(none)");

  // The file that crashed, whole
  parts.push("", "# Code", `## ${top.path} (where it crashed)`);
  if (input.summaries.get(top.path)) parts.push(`Summary: ${input.summaries.get(top.path)}`);
  parts.push(fence(clip(texts.get(top.path) ?? "", MAX_FILE_CHARS)));

  // Every caller, with its code
  if (top.symbol) {
    const target = { path: top.path, name: top.symbol };
    const callers = appCallers(map, target);
    parts.push("", `## Callers of ${top.symbol}: list EVERY one in "callers" (copy file and symbol exactly)`);
    if (callers.length === 0) parts.push("(none outside the tests)");
    for (const u of callers) {
      parts.push(`- file: ${u.path}, symbol: ${u.from === MODULE ? MODULE : u.from} (line ${u.line}, ${KIND_TEXT[u.kind] ?? u.kind})`);
    }
    for (const u of callers.slice(0, 3)) {
      const text = texts.get(u.path);
      if (!text) continue;
      const sym = u.from === MODULE ? null : map.symbol({ path: u.path, name: u.from });
      const from = sym ? sym.line : Math.max(1, u.line - 5);
      const to = sym ? sym.endLine : u.line + 5;
      parts.push(`### ${u.path}, lines ${from}-${to}`, fence(clip(snippet(text, from, to), MAX_SNIPPET_CHARS)));
    }
    const testCallers = map.callersOf(target).filter((u) => map.files.get(u.path)?.isTest);
    if (testCallers.length > 0) parts.push(`(Also used by existing tests: ${[...new Set(testCallers.map((u) => u.path))].join(", ")}. They must keep passing.)`);

    // What the crashing function uses from other files: signatures only
    const used = new Map<string, CodeSymbol>();
    for (const u of map.calleesOf(target)) {
      if (u.target.path === top.path) continue;
      const s = map.symbol(u.target);
      if (s) used.set(`${u.target.path}#${s.name}`, s);
    }
    if (used.size > 0) {
      parts.push("", `## Used by ${top.symbol} from other files`);
      for (const [key, s] of used) parts.push(`- ${key.split("#")[0]}: ${s.signature}`);
    }
  }

  // The other frames of the stack
  for (const f of frames.slice(1, 3)) {
    if (f.path === top.path || !f.symbol) continue;
    const s = map.symbol({ path: f.path, name: f.symbol });
    const text = texts.get(f.path);
    if (!s || !text || parts.some((p) => p.startsWith(`### ${f.path}, lines ${s.line}`))) continue;
    parts.push("", `## ${f.symbol} (${f.path}, lines ${s.line}-${s.endLine}), next in the stack`, fence(clip(snippet(text, s.line, s.endLine), MAX_SNIPPET_CHARS)));
  }

  // Existing tests
  const tests = map.testsFor(top.path);
  parts.push("", "# Tests");
  if (tests.length === 0) parts.push(`No test file imports ${top.path} yet: create one next to it (e.g. ${top.path.replace(/\.(\w+)$/, ".test.$1")}).`);
  for (const t of tests.slice(0, 2)) parts.push(`## ${t} (existing, must not be changed; you may ADD tests)`, fence(clip(texts.get(t) ?? "", 4000)));

  if (input.previous) {
    parts.push("", "# An earlier fix was rejected by the user: do it differently", `Earlier approach: ${input.previous.approach}`);
  }
  if (input.hint) parts.push("", "# The user's note for this fix (follow it unless it breaks the rules)", scrubText(input.hint));
  return parts.join("\n");
}

export const PLAN_SYSTEM = `You are a careful senior engineer fixing a crash in a TypeScript app. You get the error, an AI analysis with numbered sources ([F1] stack frames, [L1] log lines), the code involved, every caller of the crashing function, the existing tests and the project's rules (TRACEWISE.md).

Write a PLAN only (no code yet). Rules:
- Fix the cause, not the symptom. Never hide the error with try/catch, never swallow it.
- Follow TRACEWISE.md: it says how the app must behave.
- Change as little as possible: usually one function.
- Keep function signatures. If you must change one, every caller changes too.
- Existing tests must not change. Add ONE new test that fails before the fix and passes after it.
- The new test must import the file you change and call the changed code. A route handler (an app.get/app.post callback) can't be imported by a test: prefer a fix in a named function that a test can call.

Reply with only this JSON object:
{
  "cause": "one sentence: the real cause",
  "approach": "one or two sentences: what the fix does",
  "changes": [{"file": "path of an app file", "symbol": "exact function name from the code", "change": "what changes in it"}],
  "callers": [{"file": "path", "symbol": "exact symbol from the Callers list", "effect": "what changes for this caller"}],
  "behaviourChange": "what the app does differently after the fix",
  "test": {"file": "the existing test file of the changed code (or a new *.test.ts next to it)", "name": "the new test's name", "checks": "what it checks"},
  "risks": ["anything a reviewer should look at"],
  "why": [{"text": "a reason for this fix", "sources": ["F1", "L2"]}]
}`;

// --- The patch ------------------------------------------------------------------------------------

export const PATCH_SYSTEM = `You write the code for an approved fix plan in a TypeScript app. Output ONLY edit blocks in this exact format, no other text:

FILE: path/of/file.ts
<<<<<<< FIND
lines copied exactly from the current file
=======
the new lines that replace them
>>>>>>> REPLACE

To add a test at the end of an existing test file (APPEND puts it after the file's last line, so after the last "});"):
FILE: path/of/file.test.ts
<<<<<<< APPEND
describe("what is tested", () => {
  it("what it checks", () => {
    ...
  });
});
>>>>>>> END
An appended test must be a whole describe(...) block. To add an it(...) inside an existing describe block, use FIND/REPLACE on that block's last lines instead.

To create a new test file:
FILE: path/of/new.test.ts
<<<<<<< CREATE
the whole file
>>>>>>> END

Rules:
- FIND text must be copied exactly from the file shown, and appear only once in it (include 2-5 lines).
- Change only the files and functions named in the plan. Do not reformat other code.
- Never change or delete existing tests: only add the new test from the plan. If it needs a function the test file does not import yet, add a FIND/REPLACE on the import line.
- No try/catch, no "any", no ts-ignore or eslint-disable. No new packages.
- Keep the file's code style.`;

/** `extra`: more to say before the request (Apply's retries: the failed test output) */
export function buildPatchPrompt(plan: Plan, files: { path: string; text: string | null }[], rules: string | null, extra?: string): string {
  const parts = ["# Approved plan", JSON.stringify(plan, null, 2), "", "# Project rules (TRACEWISE.md)", rules ? clip(rules, 4000) : "(none)", "", "# Current files"];
  for (const f of files) {
    if (f.text === null) parts.push(`## ${f.path}`, "(does not exist yet: CREATE it)");
    else parts.push(`## ${f.path}`, fence(f.text));
  }
  if (extra) parts.push("", extra);
  parts.push("", "Write the edit blocks now.");
  return parts.join("\n");
}
