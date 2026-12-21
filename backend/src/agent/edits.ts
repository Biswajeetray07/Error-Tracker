// The model's code changes (Phase 12c), as edit blocks instead of whole files:
// a smaller answer, and every change is tied to text that really exists.
//
//   FILE: src/checkout/promo.ts
//   <<<<<<< FIND
//   (lines copied from the file)
//   =======
//   (the new lines)
//   >>>>>>> REPLACE
//
//   FILE: src/checkout/promo.test.ts
//   <<<<<<< APPEND            (new code at the end of an existing file)
//   ...
//   >>>>>>> END
//
//   FILE: src/new.test.ts
//   <<<<<<< CREATE            (a new file)
//   ...
//   >>>>>>> END
//
// Applied in memory only: nothing is written to GitHub here.

export type Edit =
  | { file: string; kind: "replace"; find: string; replace: string }
  | { file: string; kind: "append"; text: string }
  | { file: string; kind: "create"; text: string };

const OPEN = /^<{5,9}\s*(FIND|SEARCH|APPEND|CREATE)\s*$/i;
const MIDDLE = /^={5,9}\s*$/;
const CLOSE = /^>{5,9}\s*(REPLACE|END)?\s*$/i;
const FILE = /^\s*(?:\*\*)?FILE:?\s*(?:\*\*)?\s*`?([^`\s]+)`?\s*$/i;
const FENCE = /^\s*```/;

/** Models sometimes wrap a block's code in ``` fences: drop them */
function unfence(lines: string[]): string {
  const copy = [...lines];
  if (copy.length > 0 && FENCE.test(copy[0]!)) copy.shift();
  if (copy.length > 0 && FENCE.test(copy[copy.length - 1]!)) copy.pop();
  return copy.join("\n");
}

export function parseEdits(reply: string): { edits: Edit[]; errors: string[] } {
  const lines = reply.replace(/\r\n/g, "\n").split("\n");
  const edits: Edit[] = [];
  const errors: string[] = [];
  let file: string | null = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const fileMatch = FILE.exec(line);
    if (fileMatch) {
      file = fileMatch[1]!.replace(/^\.?\//, "");
      continue;
    }
    const open = OPEN.exec(line);
    if (!open) continue;
    const kind = open[1]!.toUpperCase();
    if (!file) {
      errors.push(`A ${kind} block has no "FILE: <path>" line before it`);
    }

    const first: string[] = [];
    const second: string[] = [];
    let part = first;
    let closed = false;
    for (i++; i < lines.length; i++) {
      const inner = lines[i]!;
      if ((kind === "FIND" || kind === "SEARCH") && MIDDLE.test(inner) && part === first) {
        part = second;
        continue;
      }
      if (CLOSE.test(inner)) {
        closed = true;
        break;
      }
      part.push(inner);
    }
    if (!closed) {
      errors.push(`The ${kind} block for ${file ?? "?"} is not closed with >>>>>>>`);
      break;
    }
    if (!file) continue;

    if (kind === "FIND" || kind === "SEARCH") {
      if (part !== second) errors.push(`The FIND block for ${file} has no ======= line between the old and the new code`);
      else if (unfence(first).trim() === "") errors.push(`The FIND block for ${file} is empty: copy the lines to change from the file`);
      else edits.push({ file, kind: "replace", find: unfence(first), replace: unfence(second) });
    } else {
      edits.push({ file, kind: kind === "APPEND" ? "append" : "create", text: unfence(first) });
    }
  }

  if (edits.length === 0 && errors.length === 0) errors.push("No edit blocks found (FILE: line, then <<<<<<< FIND ... ======= ... >>>>>>> REPLACE)");
  return { edits, errors };
}

/** Where `find` occurs: exactly, or line by line ignoring indentation and trailing spaces */
function locate(content: string, find: string): { start: number; end: number }[] {
  const exact: { start: number; end: number }[] = [];
  for (let at = content.indexOf(find); at !== -1; at = content.indexOf(find, at + 1)) exact.push({ start: at, end: at + find.length });
  if (exact.length > 0) return exact;

  // Fallback: same lines once spaces at both ends are ignored (models often re-indent)
  const lines = content.split("\n");
  const wanted = find.split("\n").map((l) => l.trim());
  while (wanted.length > 0 && wanted[wanted.length - 1] === "") wanted.pop();
  while (wanted.length > 0 && wanted[0] === "") wanted.shift();
  if (wanted.length === 0) return [];
  const offsets: number[] = [];
  let offset = 0;
  for (const l of lines) {
    offsets.push(offset);
    offset += l.length + 1;
  }
  const found: { start: number; end: number }[] = [];
  for (let i = 0; i + wanted.length <= lines.length; i++) {
    if (wanted.every((w, k) => lines[i + k]!.trim() === w)) {
      const last = i + wanted.length - 1;
      found.push({ start: offsets[i]!, end: offsets[last]! + lines[last]!.length });
    }
  }
  return found;
}

/**
 * Apply the edits to copies of the files (path -> text). Returns the changed
 * files only, and one message per edit that could not be applied.
 */
export function applyEdits(files: ReadonlyMap<string, string>, edits: Edit[]): { changed: Map<string, string>; created: Set<string>; errors: string[] } {
  const changed = new Map<string, string>();
  const created = new Set<string>();
  const errors: string[] = [];
  const current = (path: string) => changed.get(path) ?? files.get(path);

  for (const edit of edits) {
    const content = current(edit.file);
    if (edit.kind === "create") {
      if (content !== undefined) {
        errors.push(`${edit.file} already exists: use FIND/REPLACE or APPEND instead of CREATE`);
        continue;
      }
      changed.set(edit.file, `${edit.text.replace(/\n*$/, "")}\n`);
      created.add(edit.file);
      continue;
    }
    if (content === undefined) {
      errors.push(`${edit.file} is not one of the files you were given`);
      continue;
    }
    if (edit.kind === "append") {
      changed.set(edit.file, `${content.replace(/\n*$/, "")}\n\n${edit.text.replace(/^\n+/, "").replace(/\n*$/, "")}\n`);
      continue;
    }
    const places = locate(content, edit.find);
    if (places.length !== 1) {
      const preview = edit.find.split("\n").find((l) => l.trim()) ?? "";
      errors.push(
        places.length === 0
          ? `In ${edit.file}, this FIND text was not found (copy it exactly from the file): "${preview.trim().slice(0, 80)}"`
          : `In ${edit.file}, this FIND text appears ${places.length} times (include more lines so it is unique): "${preview.trim().slice(0, 80)}"`,
      );
      continue;
    }
    const { start, end } = places[0]!;
    changed.set(edit.file, content.slice(0, start) + edit.replace + content.slice(end));
  }

  // An edit that puts the file back exactly as it was is no change
  for (const [path, text] of changed) if (files.get(path) === text) changed.delete(path);
  return { changed, created, errors };
}
