import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { parseStack } from "./stack.js";

// A fake app folder with one real source file, so source lines can be read
const root = mkdtempSync(path.join(tmpdir(), "tw-stack-"));
const couponFile = path.join(root, "src", "checkout", "coupon.ts");
const sourceLines = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`);
mkdirSync(path.dirname(couponFile), { recursive: true });
writeFileSync(couponFile, sourceLines.join("\n"));

afterAll(() => rmSync(root, { recursive: true, force: true }));

const url = (file: string) => pathToFileURL(file).href;
/** Stands in for the SDK's own folder, whose frames must be dropped */
const sdkDir = path.join(root, "fake-sdk");

const stack = [
  "TypeError: Cannot read properties of undefined (reading 'discount')",
  `    at applyCoupon (${url(couponFile)}:10:30)`,
  `    at async charge (${couponFile}:2:5)`,
  "    at async Promise.all (index 0)",
  `    at ${path.join(root, "src", "server.ts")}:7:1`,
  `    at Layer.handle (${path.join(root, "node_modules", "express", "lib", "router", "layer.js")}:95:5)`,
  `    at wrap (${path.join(sdkDir, "express.js")}:1:1)`,
  "    at process.processTicksAndRejections (node:internal/process/task_queues:105:5)",
].join("\n");

describe("parseStack", () => {
  const frames = parseStack(stack, { root, skipDirs: [sdkDir] });

  it("keeps real frames only, innermost first, and drops the SDK's own", () => {
    expect(frames.map((f) => f.function ?? "(anonymous)")).toEqual([
      "applyCoupon",
      "charge",
      "(anonymous)",
      "Layer.handle",
      "process.processTicksAndRejections",
    ]);
  });

  it("sends paths relative to the app folder (file:// URLs and plain paths)", () => {
    expect(frames[0]).toMatchObject({ file: "src/checkout/coupon.ts", line: 10, column: 30, inApp: true });
    expect(frames[1]).toMatchObject({ file: "src/checkout/coupon.ts", line: 2, inApp: true });
    expect(frames[2]).toMatchObject({ file: "src/server.ts", inApp: true });
  });

  it("never sends the full path (it contains the user name)", () => {
    for (const f of frames) expect(f.file).not.toContain(root);
  });

  it("marks node_modules and Node internals as not in-app", () => {
    expect(frames[3]).toMatchObject({ file: "node_modules/express/lib/router/layer.js", inApp: false });
    expect(frames[4]).toMatchObject({ file: "node:internal/process/task_queues", inApp: false });
    expect(frames[3]!.context).toBeUndefined();
  });

  it("attaches 5 source lines before and after the crashing line", () => {
    expect(frames[0]!.contextStart).toBe(5);
    expect(frames[0]!.context).toEqual(sourceLines.slice(4, 15)); // lines 5..15
    expect(frames[0]!.context![10 - 5]).toBe("line 10");
  });

  it("clips the context at the top of the file", () => {
    expect(frames[1]!.contextStart).toBe(1);
    expect(frames[1]!.context).toEqual(sourceLines.slice(0, 7)); // lines 1..7
  });

  it("skips context for files it cannot read", () => {
    expect(frames[2]!.context).toBeUndefined(); // src/server.ts does not exist
  });

  it("returns no frames for an empty stack", () => {
    expect(parseStack(undefined, { root })).toEqual([]);
  });
});
