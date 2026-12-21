// Safety checks on the model's patch, before anyone sees it (Phase 12c).
// Pure: the files before and after, the plan and the code map in, a list of
// checks out. A patch that fails any check is sent back to the model with the
// reasons; after 3 tries the preview says "Couldn't prepare a safe fix".
//
// These catch what can be checked without running anything. Type errors,
// lint, the build and all tests run in the repo's GitHub Actions (12d).
import { commentStart, importBlockEnd, isTestFile, parseSource, strayTests, syntaxErrors, type CodeMap } from "./code-map.js";
import { diffLines, type FileDiff } from "./diff.js";
import { appCallers, type Plan } from "./fix-prompt.js";

export interface SafetyItem {
  name: string;
  ok: boolean;
  detail: string;
}

export interface PatchInput {
  plan: Plan;
  map: CodeMap;
  /** Every file the agent read (path -> text before the patch) */
  before: ReadonlyMap<string, string>;
  /** Changed and created files (path -> text after the patch) */
  after: ReadonlyMap<string, string>;
}

/** Most lines an app-code change may add + remove (tests are allowed more) */
export const MAX_APP_LINES = 40;
export const MAX_TOTAL_LINES = 120;

/** Things that hide errors or switch off the checks */
const FORBIDDEN: [RegExp, string][] = [
  [/\bcatch\s*[({]/, "a catch block (hides the error)"],
  [/\.catch\s*\(/, ".catch() (hides the error)"],
  [/@ts-(ignore|expect-error|nocheck)/, "a @ts- comment (switches off the typecheck)"],
  [/eslint-disable/, "eslint-disable (switches off the lint)"],
  [/\bas\s+any\b|:\s*any\b|<any>/, '"any" (switches off the types)'],
];

const ok = (name: string, detail: string): SafetyItem => ({ name, ok: true, detail });
const fail = (name: string, detail: string): SafetyItem => ({ name, ok: false, detail });

/** Packages a file imports (not relative paths) */
function packagesOf(path: string, text: string): Set<string> {
  return new Set(parseSource(path, text).imports.map((i) => i.from).filter((f) => !f.startsWith(".")));
}

export function checkPatch({ plan, map, before, after }: PatchInput): SafetyItem[] {
  const items: SafetyItem[] = [];
  const diffs = new Map<string, FileDiff>([...after].map(([path, text]) => [path, diffLines(before.get(path) ?? "", text)]));
  const isTest = (path: string) => map.files.get(path)?.isTest ?? isTestFile(path);
  const appPaths = [...after.keys()].filter((p) => !isTest(p));
  const testPaths = [...after.keys()].filter(isTest);

  // 1. Only the files in the plan
  const planned = new Set([...plan.changes.map((c) => c.file), plan.test.file]);
  const extra = [...after.keys()].filter((p) => !planned.has(p));
  items.push(extra.length === 0 ? ok("Only the planned files", [...after.keys()].join(", ")) : fail("Only the planned files", `Also changed: ${extra.join(", ")}`));

  // 2. Inside the planned functions (or the imports at the top)
  const outside: string[] = [];
  for (const path of appPaths) {
    const old = before.get(path);
    if (old === undefined) {
      outside.push(`${path} is a new app file (only new test files may be created)`);
      continue;
    }
    const ranges = plan.changes
      .filter((c) => c.file === path)
      .map((c) => map.symbol({ path, name: c.symbol }))
      .filter((s) => s !== undefined)
      .map((s) => ({ from: commentStart(old, s.line), to: s.endLine }));
    const imports = importBlockEnd(path, old);
    if (imports > 0) ranges.push({ from: 1, to: imports });
    const allowedLine = (n: number) => ranges.some((r) => n >= r.from && n <= r.to);
    const allowedInsert = (afterLine: number) => ranges.some((r) => afterLine >= r.from - 1 && afterLine <= r.to);

    for (const hunk of diffs.get(path)!.hunks) {
      let lastOld = hunk.oldStart - 1;
      for (const line of hunk.lines) {
        if (line.kind === "context") lastOld = line.oldLine!;
        else if (line.kind === "del") {
          if (!allowedLine(line.oldLine!)) outside.push(`${path}:${line.oldLine} (removed: ${line.text.trim().slice(0, 60)})`);
          lastOld = line.oldLine!;
        } else if (!allowedInsert(lastOld)) outside.push(`${path} after line ${lastOld} (added: ${line.text.trim().slice(0, 60)})`);
      }
    }
  }
  items.push(
    outside.length === 0
      ? ok("Changes stay inside the planned functions", plan.changes.map((c) => `${c.symbol} (${c.file})`).join(", "))
      : fail("Changes stay inside the planned functions", `Changed outside them: ${[...new Set(outside)].slice(0, 5).join("; ")}`),
  );

  // 3. Existing tests unchanged (adding is fine)
  const editedTests = testPaths.filter((p) => before.has(p) && diffs.get(p)!.removed > 0);
  items.push(
    editedTests.length === 0
      ? ok("Existing tests unchanged", testPaths.length ? "only new lines added" : "no test file changed")
      : fail("Existing tests unchanged", `Lines changed or removed in ${editedTests.join(", ")}: existing tests must stay as they are`),
  );

  // 4. A new test that reproduces the crash
  const testDiff = diffs.get(plan.test.file);
  const addsTest = testDiff?.hunks.some((h) => h.lines.some((l) => l.kind === "add" && /\b(it|test)\s*\(/.test(l.text)));
  // A test appended after the last "});" lands outside its describe block (it runs, but reads as if inside)
  const addedLines = new Set(testDiff?.hunks.flatMap((h) => h.lines.filter((l) => l.kind === "add").map((l) => l.newLine!)) ?? []);
  const testText = after.get(plan.test.file);
  const stray = testText === undefined ? [] : strayTests(plan.test.file, testText).filter((n) => addedLines.has(n));
  items.push(
    !addsTest
      ? fail("New test added", `No new it(...) or test(...) in ${plan.test.file}`)
      : stray.length > 0
        ? fail(
            "New test added",
            `${plan.test.file}:${stray[0]}: the new test is outside any describe block (APPEND adds after the file's last "});"). Append a whole describe(...) block, or add the it(...) inside an existing describe with FIND/REPLACE`,
          )
        : ok("New test added", `${plan.test.file}: "${plan.test.name}"`),
  );

  // 4b. The new test can reach the change: it imports a changed file
  const changedFiles = [...new Set(plan.changes.map((c) => c.file))];
  const imported = testText === undefined ? [] : parseSource(plan.test.file, testText).imports.map((i) => map.resolveModule(plan.test.file, i.from));
  items.push(
    testText === undefined
      ? fail("New test checks the changed code", `${plan.test.file} was not changed`)
      : changedFiles.some((f) => imported.includes(f))
        ? ok("New test checks the changed code", `${plan.test.file} imports ${changedFiles.filter((f) => imported.includes(f)).join(", ")}`)
        : fail(
            "New test checks the changed code",
            `${plan.test.file} does not import ${changedFiles.join(" or ")}, so the new test can't fail before the fix and pass after it. Test the code you changed`,
          ),
  );

  // 5. Small
  const appLines = appPaths.reduce((n, p) => n + diffs.get(p)!.added + diffs.get(p)!.removed, 0);
  const allLines = [...diffs.values()].reduce((n, d) => n + d.added + d.removed, 0);
  items.push(
    appLines <= MAX_APP_LINES && allLines <= MAX_TOTAL_LINES
      ? ok("Small change", `${appLines} line(s) of app code, ${allLines} in total`)
      : fail("Small change", `${appLines} lines of app code (max ${MAX_APP_LINES}), ${allLines} in total (max ${MAX_TOTAL_LINES}): fix only the cause`),
  );

  // 6. Nothing that hides the error or switches off checks (in app code)
  const found: string[] = [];
  for (const path of appPaths) {
    for (const h of diffs.get(path)!.hunks) {
      for (const l of h.lines) {
        if (l.kind !== "add") continue;
        for (const [pattern, what] of FORBIDDEN) if (pattern.test(l.text)) found.push(`${what} in ${path}: ${l.text.trim().slice(0, 60)}`);
      }
    }
  }
  items.push(found.length === 0 ? ok("No hidden errors", "no try/catch, any or disabled checks added") : fail("No hidden errors", found.slice(0, 3).join("; ")));

  // 7. Valid syntax
  const syntax = [...after].flatMap(([path, text]) => syntaxErrors(path, text).map((e) => `${path} ${e}`));
  items.push(syntax.length === 0 ? ok("Valid TypeScript syntax", "every changed file parses") : fail("Valid TypeScript syntax", syntax.slice(0, 3).join("; ")));

  // 8. The planned functions still exist, and callers still match
  const problems: string[] = [];
  const notes: string[] = [];
  for (const c of plan.changes) {
    const text = after.get(c.file);
    if (text === undefined) continue;
    const old = map.symbol({ path: c.file, name: c.symbol });
    const now = parseSource(c.file, text).symbols.find((s) => s.name === c.symbol);
    if (!now) {
      problems.push(`${c.symbol} no longer exists in ${c.file}`);
      continue;
    }
    const norm = (s: string) => s.replace(/\s+/g, "");
    if (old && norm(old.signature) !== norm(now.signature)) {
      const callers = appCallers(map, { path: c.file, name: c.symbol }).filter((u) => u.path !== c.file);
      const notUpdated = [...new Set(callers.map((u) => u.path))].filter((p) => !after.has(p));
      if (notUpdated.length > 0) problems.push(`${c.symbol}'s signature changed but its callers in ${notUpdated.join(", ")} were not updated`);
      else notes.push(`${c.symbol}'s signature changed; its callers were updated`);
    }
  }
  items.push(
    problems.length === 0
      ? ok("Callers still match", notes.join("; ") || "signatures unchanged, so every caller works as before")
      : fail("Callers still match", problems.join("; ")),
  );

  // 9. No new packages
  const known = new Set([...map.files.values()].flatMap((f) => f.imports.map((i) => i.from).filter((m) => !m.startsWith("."))));
  const added: string[] = [];
  for (const [path, text] of after) {
    const old = before.has(path) ? packagesOf(path, before.get(path)!) : new Set<string>();
    for (const pkg of packagesOf(path, text)) if (!old.has(pkg) && !known.has(pkg) && !pkg.startsWith("node:")) added.push(`${pkg} (${path})`);
  }
  items.push(added.length === 0 ? ok("No new packages", "only packages the app already uses") : fail("No new packages", `New: ${added.join(", ")}`));

  return items;
}
