import { describe, expect, it } from "vitest";
import { isValidBranch, normalizeRootDir, parseRepo } from "./connection.js";

describe("parseRepo", () => {
  it("accepts owner/name and GitHub URLs", () => {
    expect(parseRepo("octo/demo-shop")).toBe("octo/demo-shop");
    expect(parseRepo(" https://github.com/octo/demo-shop.git ")).toBe("octo/demo-shop");
    expect(parseRepo("https://github.com/octo/demo.shop/")).toBe("octo/demo.shop");
  });

  it("rejects anything else", () => {
    expect(parseRepo("demo-shop")).toBeNull();
    expect(parseRepo("octo/demo/extra")).toBeNull();
    expect(parseRepo("https://gitlab.com/octo/demo")).toBeNull();
    expect(parseRepo("octo/demo shop")).toBeNull();
  });
});

describe("normalizeRootDir", () => {
  it("maps the repo root to an empty string", () => {
    expect(normalizeRootDir("/")).toBe("");
    expect(normalizeRootDir("")).toBe("");
    expect(normalizeRootDir("./")).toBe("");
  });

  it("cleans up sub folders", () => {
    expect(normalizeRootDir("demo-app/")).toBe("demo-app");
    expect(normalizeRootDir("/apps\\shop/")).toBe("apps/shop");
  });

  it("rejects paths that leave the repo", () => {
    expect(normalizeRootDir("../secrets")).toBeNull();
    expect(normalizeRootDir("apps/../../x")).toBeNull();
    expect(normalizeRootDir("C:/Users")).toBeNull();
  });
});

describe("isValidBranch", () => {
  it("accepts normal branch names", () => {
    expect(isValidBranch("main")).toBe(true);
    expect(isValidBranch("release/2026.12")).toBe(true);
  });

  it("rejects invalid ones", () => {
    expect(isValidBranch("")).toBe(false);
    expect(isValidBranch("a..b")).toBe(false);
    expect(isValidBranch("/main")).toBe(false);
    expect(isValidBranch("main.lock")).toBe(false);
    expect(isValidBranch("has space")).toBe(false);
  });
});
