import { describe, expect, it } from "vitest";
import { computeFingerprint, normalizeFile, normalizeMessage } from "./fingerprint.js";
import type { EventPayload } from "../ingest/schemas.js";

function event(overrides: Partial<EventPayload> = {}): EventPayload {
  return {
    eventId: "00000000-0000-4000-8000-000000000000",
    timestamp: new Date().toISOString(),
    platform: "node",
    exception: { type: "TypeError", message: "Cannot read properties of undefined (reading 'discount')" },
    stacktrace: [
      { function: "applyCoupon", file: "/app/src/checkout.ts", line: 42, column: 18, inApp: true },
      { function: "handleCheckout", file: "/app/src/routes/orders.ts", line: 17, column: 5, inApp: true },
      { function: "Layer.handle", file: "/app/node_modules/express/lib/router/layer.js", line: 95, column: 5, inApp: false },
    ],
    breadcrumbs: undefined,
    ...overrides,
  };
}

describe("computeFingerprint", () => {
  it("groups the same stack trace into the same issue", () => {
    expect(computeFingerprint(event()).fingerprint).toBe(computeFingerprint(event()).fingerprint);
  });

  it("ignores line and column numbers (code moved, same bug)", () => {
    const shifted = event({
      stacktrace: event().stacktrace.map((f) => ({ ...f, line: (f.line ?? 0) + 7, column: 1 })),
    });
    expect(computeFingerprint(shifted).fingerprint).toBe(computeFingerprint(event()).fingerprint);
  });

  it("ignores the message when there is a stack trace (ids in messages differ)", () => {
    const other = event({ exception: { type: "TypeError", message: "Cannot read 'x' of user 991" } });
    expect(computeFingerprint(other).fingerprint).toBe(computeFingerprint(event()).fingerprint);
  });

  it("ignores where the app is installed (Windows vs Linux path)", () => {
    const windows = event({
      stacktrace: event().stacktrace.map((f) => ({ ...f, file: `C:\\deploy${f.file?.replace(/\//g, "\\")}` })),
    });
    expect(computeFingerprint(windows).fingerprint).toBe(computeFingerprint(event()).fingerprint);
  });

  it("ignores library frames when the app's own frames exist", () => {
    const otherLibrary = event({
      stacktrace: [
        ...event().stacktrace.slice(0, 2),
        { function: "dispatch", file: "/app/node_modules/koa/lib/compose.js", line: 1, inApp: false },
      ],
    });
    expect(computeFingerprint(otherLibrary).fingerprint).toBe(computeFingerprint(event()).fingerprint);
  });

  it("creates a new issue for a different function", () => {
    const different = event({
      stacktrace: [{ function: "applyGiftCard", file: "/app/src/checkout.ts", line: 42, inApp: true }],
    });
    expect(computeFingerprint(different).fingerprint).not.toBe(computeFingerprint(event()).fingerprint);
  });

  it("creates a new issue for a different exception type", () => {
    const different = event({ exception: { type: "RangeError", message: "x" } });
    expect(computeFingerprint(different).fingerprint).not.toBe(computeFingerprint(event()).fingerprint);
  });

  it("falls back to the normalized message when there is no stack trace", () => {
    const a = event({ stacktrace: [], exception: { type: "NotFound", message: "Order 1234 not found" } });
    const b = event({ stacktrace: [], exception: { type: "NotFound", message: "Order 5678 not found" } });
    const c = event({ stacktrace: [], exception: { type: "NotFound", message: "User 1234 not found" } });
    expect(computeFingerprint(a).fingerprint).toBe(computeFingerprint(b).fingerprint);
    expect(computeFingerprint(a).fingerprint).not.toBe(computeFingerprint(c).fingerprint);
  });

  it("builds a readable title and culprit", () => {
    const fp = computeFingerprint(event());
    expect(fp.title).toBe("TypeError: Cannot read properties of undefined (reading 'discount')");
    expect(fp.culprit).toBe("applyCoupon (app/src/checkout.ts)");
  });
});

describe("normalizeFile", () => {
  it.each([
    ["C:\\app\\src\\checkout.ts", "app/src/checkout.ts"],
    ["/home/deploy/app/src/checkout.ts", "app/src/checkout.ts"],
    ["file:///C:/app/src/checkout.ts", "app/src/checkout.ts"],
    ["https://cdn.shop.com/static/js/main.3f9a8c2b.js?v=2", "static/js/main.js"],
    ["/srv/app/node_modules/express/lib/router.js", "node_modules/express/lib/router.js"],
    [undefined, "<unknown>"],
  ])("%s -> %s", (input, expected) => {
    expect(normalizeFile(input)).toBe(expected);
  });
});

describe("normalizeMessage", () => {
  it("replaces ids and numbers", () => {
    expect(normalizeMessage("Order 42 for 6f1c2a9e-1b2c-4d3e-8f4a-0123456789ab failed (507f1f77bcf86cd799439011)")).toBe(
      "Order <n> for <uuid> failed (<hex>)",
    );
  });
});
