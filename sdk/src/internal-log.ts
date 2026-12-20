// The SDK's own messages. They use the ORIGINAL console methods, saved here
// when the module loads (before init() wraps console), so the SDK never
// captures its own output as app logs and can never loop.

export const originalConsole = {
  log: console.log.bind(console),
  info: console.info.bind(console),
  warn: console.warn.bind(console),
  error: console.error.bind(console),
  debug: console.debug.bind(console),
};

let debugEnabled = false;

export function setDebug(on: boolean) {
  debugEnabled = on;
}

export function debugLog(...args: unknown[]) {
  if (debugEnabled) originalConsole.log("[tracewise]", ...args);
}

export function sdkWarn(...args: unknown[]) {
  originalConsole.warn("[tracewise]", ...args);
}
