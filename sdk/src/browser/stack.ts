import type { Frame } from "../types.js";

// Browser stack traces come in two formats:
//
//   Chrome / Edge:      at handleClick (http://shop.test/app.js:12:9)
//                       at http://shop.test/app.js:3:1
//   Firefox / Safari:   handleClick@http://shop.test/app.js:12:9
//                       @http://shop.test/app.js:3:1
//
// File = the URL's path only ("/app.js"): no origin, no query (bundlers and
// dev servers add ?v=hash, which would split one bug into many issues).
// Source lines are not attached in the browser (that needs source maps,
// a stretch goal); Node frames carry them.

const CHROME_RE = /^\s*at (?:(.+?) \()?(.+?):(\d+):(\d+)\)?\s*$/;
const GECKO_RE = /^\s*(.*?)@(.+?):(\d+):(\d+)\s*$/;

/** Folder the SDK's own files are served from: their frames are noise */
const SDK_BASE = new URL("../", import.meta.url).href;

export interface BrowserParseOptions {
  /** The page's origin; frames from other origins are not in-app. Default: location.origin */
  origin?: string;
  /** URL prefixes whose frames are dropped. Default: the SDK's own folder. */
  skipPrefixes?: string[];
}

export function parseBrowserStack(stack: string | undefined, options: BrowserParseOptions = {}): Frame[] {
  if (!stack) return [];
  const origin = options.origin ?? globalThis.location?.origin;
  const skip = options.skipPrefixes ?? [SDK_BASE];
  const frames: Frame[] = [];

  for (const line of stack.split("\n")) {
    const m = CHROME_RE.exec(line) ?? GECKO_RE.exec(line);
    if (!m) continue;
    const [, fn, location, lineNo, column] = m;
    if (!location || !lineNo || !column) continue;
    if (skip.some((prefix) => location.startsWith(prefix))) continue;

    const { file, inApp } = describeLocation(location, origin);
    const name = fn ? cleanName(fn) : undefined;
    frames.push({
      ...(name ? { function: name } : {}),
      file,
      line: Number(lineNo),
      column: Number(column),
      inApp,
    });
  }
  return frames;
}

function cleanName(fn: string): string | undefined {
  // "async handleClick" -> "handleClick"; Safari's "global code" is not a function name
  const name = fn.replace(/^async /, "").trim();
  return name === "global code" || name === "" ? undefined : name;
}

function describeLocation(location: string, origin: string | undefined): { file: string; inApp: boolean } {
  let url: URL;
  try {
    url = new URL(location);
  } catch {
    return { file: location, inApp: false }; // "<anonymous>", "[native code]"
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    // chrome-extension://, moz-extension://, blob: ... : not the app's code
    return { file: `${url.protocol}//${url.host}${url.pathname}`, inApp: false };
  }

  const sameOrigin = origin !== undefined && url.origin === origin;
  const path = url.pathname;
  const isDependency = path.includes("/node_modules/") || path.includes("/.vite/deps/");
  return {
    file: sameOrigin ? path : `${url.host}${path}`,
    inApp: sameOrigin && !isDependency,
  };
}
