import { describe, expect, it } from "vitest";
import { parseBrowserStack } from "./stack.js";

const origin = "http://shop.test";
const options = { origin, skipPrefixes: ["http://shop.test/tracewise/"] };

describe("parseBrowserStack", () => {
  it("reads Chrome / Edge stacks", () => {
    const stack = [
      "TypeError: Cannot read properties of null (reading 'items')",
      "    at showCart (http://shop.test/app.js?v=3f2a:12:9)",
      "    at async HTMLButtonElement.<anonymous> (http://shop.test/app.js:30:5)",
      "    at http://shop.test/tracewise/browser/index.js:80:3",
      "    at http://cdn.other.test/lib/analytics.js:1:500",
      "    at http://shop.test/node_modules/.vite/deps/react.js:9:1",
    ].join("\n");

    expect(parseBrowserStack(stack, options)).toEqual([
      { function: "showCart", file: "/app.js", line: 12, column: 9, inApp: true },
      { function: "HTMLButtonElement.<anonymous>", file: "/app.js", line: 30, column: 5, inApp: true },
      { file: "cdn.other.test/lib/analytics.js", line: 1, column: 500, inApp: false },
      { file: "/node_modules/.vite/deps/react.js", line: 9, column: 1, inApp: false },
    ]);
  });

  it("reads Firefox / Safari stacks", () => {
    const stack = [
      "showCart@http://shop.test/app.js:12:9",
      "@http://shop.test/app.js:3:1",
      "global code@http://shop.test/app.js:40:2",
      "[native code]",
      "listener@moz-extension://abc123/content.js:5:5",
    ].join("\n");

    expect(parseBrowserStack(stack, options)).toEqual([
      { function: "showCart", file: "/app.js", line: 12, column: 9, inApp: true },
      { file: "/app.js", line: 3, column: 1, inApp: true },
      { file: "/app.js", line: 40, column: 2, inApp: true },
      { function: "listener", file: "moz-extension://abc123/content.js", line: 5, column: 5, inApp: false },
    ]);
  });

  it("drops query strings, so ?v=hash does not split one bug into many issues", () => {
    const frames = parseBrowserStack("    at f (http://shop.test/app.js?token=secret#x:1:1)", options);
    expect(frames[0]?.file).toBe("/app.js");
  });

  it("returns nothing for an empty stack", () => {
    expect(parseBrowserStack(undefined, options)).toEqual([]);
  });
});
