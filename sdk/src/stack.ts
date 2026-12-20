import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Frame } from "./types.js";

// Turns a V8 stack trace (err.stack) into frames:
//
//   TypeError: Cannot read properties of undefined (reading 'discount')
//       at applyCoupon (file:///C:/shop/src/checkout/coupon.ts:14:30)
//       at async Promise.all (index 0)          <- no file: skipped
//       at node:internal/process/task_queues:105:5
//
// Privacy: file paths are sent RELATIVE to the app folder
// ("src/checkout/coupon.ts"), never the full path, which would contain the
// developer's or server's user name.

/** The SDK's own folder (dist/ when installed, src/ in tests). Its frames are noise. */
export const SDK_DIR = path.dirname(fileURLToPath(import.meta.url));

const FRAME_RE = /^\s*at (?:(.+?) \()?(.+?):(\d+):(\d+)\)?\s*$/;
/** 5 lines before + the line + 5 after = 11, the backend's maximum */
const CONTEXT_LINES = 5;
/** Only the first few in-app frames get source lines, to keep events small */
const MAX_FRAMES_WITH_CONTEXT = 10;
const MAX_SOURCE_BYTES = 1024 * 1024;
const MAX_LINE_LENGTH = 300;

export interface ParseOptions {
  /** App folder: paths are made relative to it */
  root: string;
  /** Frames from these folders are dropped. Default: the SDK's own folder. */
  skipDirs?: string[];
  /** Attach source lines to in-app frames. Default: true */
  withContext?: boolean;
}

export function parseStack(stack: string | undefined, options: ParseOptions): Frame[] {
  if (!stack) return [];
  const root = path.resolve(options.root);
  const skipDirs = (options.skipDirs ?? [SDK_DIR]).map((d) => comparable(path.resolve(d)) + path.sep);

  const frames: Frame[] = [];
  let withContext = 0;

  for (const rawLine of stack.split("\n")) {
    const m = FRAME_RE.exec(rawLine);
    if (!m) continue;
    const [, fn, location, line, column] = m;
    if (!location || !line || !column) continue;

    const file = toPath(location);
    const isNode = file.startsWith("node:");
    const isAbsolute = !isNode && path.isAbsolute(file);

    if (isAbsolute && skipDirs.some((dir) => comparable(file).startsWith(dir))) continue;

    const inNodeModules = file.includes(`${path.sep}node_modules${path.sep}`) || file.includes("/node_modules/");
    const inApp = isAbsolute && !inNodeModules;

    const frame: Frame = {
      ...(fn ? { function: cleanFunctionName(fn) } : {}),
      file: displayPath(file, root, isAbsolute, inNodeModules),
      line: Number(line),
      column: Number(column),
      inApp,
    };

    if (inApp && options.withContext !== false && withContext < MAX_FRAMES_WITH_CONTEXT) {
      const ctx = sourceContext(file, frame.line!);
      if (ctx) {
        frame.context = ctx.lines;
        frame.contextStart = ctx.start;
        withContext++;
      }
    }

    frames.push(frame);
  }

  return frames;
}

function toPath(location: string): string {
  if (location.startsWith("file://")) {
    try {
      return fileURLToPath(location);
    } catch {
      return location;
    }
  }
  return location;
}

/** Windows paths are case-insensitive (C:\ vs c:\) */
function comparable(p: string): string {
  return process.platform === "win32" ? p.toLowerCase() : p;
}

function cleanFunctionName(fn: string): string {
  return fn.replace(/^async /, "");
}

function displayPath(file: string, root: string, isAbsolute: boolean, inNodeModules: boolean): string {
  if (!isAbsolute) return file; // node:internal/..., <anonymous>, native

  const forward = file.split(path.sep).join("/");
  if (inNodeModules) {
    // Keep only "node_modules/express/lib/router.js"
    return forward.slice(forward.lastIndexOf("node_modules/"));
  }

  const relative = path.relative(root, file);
  // Different drive on Windows: relative() returns an absolute path. Send only the file name.
  if (path.isAbsolute(relative)) return path.basename(file);
  return relative.split(path.sep).join("/");
}

// --- Source lines ------------------------------------------------------------

const MAX_CACHED_FILES = 200;
/** file -> its lines, or null if it could not be read */
const sourceCache = new Map<string, string[] | null>();

function readLines(file: string): string[] | null {
  if (sourceCache.has(file)) return sourceCache.get(file) ?? null;

  let lines: string[] | null = null;
  try {
    if (statSync(file).size <= MAX_SOURCE_BYTES) {
      lines = readFileSync(file, "utf8").split(/\r?\n/);
    }
  } catch {
    lines = null; // deleted, no permission, compiled-only deploy...
  }

  if (sourceCache.size >= MAX_CACHED_FILES) {
    const oldest = sourceCache.keys().next().value;
    if (oldest !== undefined) sourceCache.delete(oldest);
  }
  sourceCache.set(file, lines);
  return lines;
}

/** Lines around `line` (1-based), plus the line number of the first one. */
export function sourceContext(file: string, line: number): { lines: string[]; start: number } | null {
  const lines = readLines(file);
  if (!lines || line < 1 || line > lines.length) return null;

  const start = Math.max(1, line - CONTEXT_LINES);
  const end = Math.min(lines.length, line + CONTEXT_LINES);
  return {
    lines: lines.slice(start - 1, end).map((l) => (l.length > MAX_LINE_LENGTH ? `${l.slice(0, MAX_LINE_LENGTH)}…` : l)),
    start,
  };
}
