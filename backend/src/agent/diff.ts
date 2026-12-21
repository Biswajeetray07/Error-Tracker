// Line diff for the fix preview (Phase 12c): which lines the patch removes
// (red) and adds (green), grouped into hunks with a few lines of context.
// Longest-common-subsequence on the lines that differ; files here are small.

export interface DiffLine {
  kind: "context" | "add" | "del";
  text: string;
  /** Line number in the old file (context and del) */
  oldLine?: number;
  /** Line number in the new file (context and add) */
  newLine?: number;
}

export interface Hunk {
  /** First old line in the hunk; for a hunk that only adds, the line it follows + 1 */
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: DiffLine[];
}

export interface FileDiff {
  hunks: Hunk[];
  added: number;
  removed: number;
}

/** Above this many cells, the middle part is shown as "all removed, all added" */
const MAX_TABLE = 4_000_000;

function diffOps(a: string[], b: string[]): DiffLine[] {
  const out: DiffLine[] = [];
  let oldNo = 0;
  let newNo = 0;
  const context = (text: string) => out.push({ kind: "context", text, oldLine: ++oldNo, newLine: ++newNo });
  const del = (text: string) => out.push({ kind: "del", text, oldLine: ++oldNo });
  const add = (text: string) => out.push({ kind: "add", text, newLine: ++newNo });

  // Same lines at the start and the end need no table
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }

  for (let i = 0; i < start; i++) context(a[i]!);
  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);
  const n = midA.length;
  const m = midB.length;

  if (n * m > MAX_TABLE) {
    midA.forEach(del);
    midB.forEach(add);
  } else {
    // lcs[i][j] = length of the longest common subsequence of midA[i..] and midB[j..]
    const lcs = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        lcs[i]![j] = midA[i] === midB[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (midA[i] === midB[j]) {
        context(midA[i]!);
        i++;
        j++;
      } else if (lcs[i + 1]![j]! >= lcs[i]![j + 1]!) {
        del(midA[i++]!);
      } else {
        add(midB[j++]!);
      }
    }
    while (i < n) del(midA[i++]!);
    while (j < m) add(midB[j++]!);
  }

  for (let i = endA; i < a.length; i++) context(a[i]!);
  return out;
}

const splitLines = (text: string) => (text === "" ? [] : text.replace(/\n$/, "").split("\n"));

export function diffLines(before: string, after: string, contextLines = 3): FileDiff {
  const ops = diffOps(splitLines(before), splitLines(after));
  const changed = ops.flatMap((op, i) => (op.kind === "context" ? [] : [i]));
  const hunks: Hunk[] = [];

  // Group changes that are close together, with `contextLines` around each group
  let index = 0;
  while (index < changed.length) {
    const from = Math.max(0, changed[index]! - contextLines);
    let to = Math.min(ops.length - 1, changed[index]! + contextLines);
    while (index + 1 < changed.length && changed[index + 1]! - contextLines <= to + 1) {
      index++;
      to = Math.min(ops.length - 1, changed[index]! + contextLines);
    }
    index++;

    const lines = ops.slice(from, to + 1);
    const oldBefore = ops.slice(0, from).filter((l) => l.kind !== "add").length;
    const newBefore = ops.slice(0, from).filter((l) => l.kind !== "del").length;
    hunks.push({
      oldStart: oldBefore + 1,
      oldLines: lines.filter((l) => l.kind !== "add").length,
      newStart: newBefore + 1,
      newLines: lines.filter((l) => l.kind !== "del").length,
      lines,
    });
  }

  return { hunks, added: ops.filter((l) => l.kind === "add").length, removed: ops.filter((l) => l.kind === "del").length };
}

/** The diff as text ("@@ -21,4 +21,5 @@" + / - lines), for the terminal and the pull request (12d) */
export function formatDiff(path: string, diff: FileDiff, created = false): string {
  const header = [`--- ${created ? "/dev/null" : `a/${path}`}`, `+++ b/${path}`];
  const body = diff.hunks.flatMap((h) => [
    `@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@`,
    ...h.lines.map((l) => `${l.kind === "add" ? "+" : l.kind === "del" ? "-" : " "}${l.text}`),
  ]);
  return [...header, ...body].join("\n");
}
