// Code search chunks (Phase 12b): one piece of code per function, type or
// constant, and batching them for Voyage's free-tier limits. Pure functions.
import type { CodeSymbol } from "./code-map.js";

const MAX_CHUNK_CHARS = 4000;

/** Kinds of symbols that become a searchable chunk (classes are covered by their methods) */
const CHUNK_KINDS = new Set(["function", "method", "callback", "interface", "type", "enum", "variable"]);

export interface ChunkDraft {
  path: string;
  symbol: string;
  kind: string;
  line: number;
  endLine: number;
  text: string;
}

/** One chunk per function/type/constant: its code with the doc comment above it */
export function makeChunks(path: string, symbols: CodeSymbol[], text: string): ChunkDraft[] {
  const lines = text.split("\n");
  return symbols
    .filter((s) => CHUNK_KINDS.has(s.kind))
    .filter((s) => !(s.kind === "variable" && s.line === s.endLine && !s.exported)) // e.g. `const app = express()`
    .map((s) => {
      let start = s.line;
      while (start > 1 && /^\s*(\/\/|\/\*|\*)/.test(lines[start - 2] ?? "")) start--;
      let code = lines.slice(start - 1, s.endLine).join("\n");
      if (code.length > MAX_CHUNK_CHARS) code = `${code.slice(0, MAX_CHUNK_CHARS)}\n// ...`;
      return { path, symbol: s.name, kind: s.kind, line: s.line, endLine: s.endLine, text: `// ${path}: ${s.kind} ${s.name} (lines ${s.line}-${s.endLine})\n${code}` };
    });
}

const estimateTokens = (text: string) => Math.ceil(text.length / 3);

/** Split into batches of about `budget` tokens (a chunk bigger than the budget gets its own batch) */
export function batchByTokens<T extends { text: string }>(items: T[], budget: number): T[][] {
  const batches: T[][] = [];
  let current: T[] = [];
  let used = 0;
  for (const item of items) {
    const cost = estimateTokens(item.text);
    if (current.length > 0 && used + cost > budget) {
      batches.push(current);
      current = [];
      used = 0;
    }
    current.push(item);
    used += cost;
  }
  if (current.length > 0) batches.push(current);
  return batches;
}
