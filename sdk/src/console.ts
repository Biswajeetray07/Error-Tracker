import { format } from "node:util";
import { recordBreadcrumb } from "./breadcrumbs.js";
import type { LogLevel } from "./types.js";

const METHODS = {
  log: "info",
  info: "info",
  warn: "warn",
  error: "error",
  debug: "debug",
} as const satisfies Record<string, LogLevel>;

type Method = keyof typeof METHODS;

let patched = false;
let inside = false;

/**
 * Wrap console.log/info/warn/error/debug: the line is still printed as usual,
 * and also handed to `onLine` (which sends it to Tracewise as a log) and kept
 * as a breadcrumb.
 */
export function patchConsole(onLine: (level: LogLevel, message: string) => void) {
  if (patched) return;
  patched = true;

  for (const method of Object.keys(METHODS) as Method[]) {
    const level = METHODS[method];
    const original = console[method];

    console[method] = function tracewiseConsole(...args: unknown[]) {
      original.apply(console, args);
      if (inside) return; // something below logged again: do not loop
      inside = true;
      try {
        const message = format(...args);
        recordBreadcrumb({ category: "console", level, message });
        onLine(level, message);
      } catch {
        // never break the app's logging
      } finally {
        inside = false;
      }
    };
  }
}
