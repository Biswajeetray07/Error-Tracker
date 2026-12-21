import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { isValidBranch, looksLikeGitHubToken, normalizeRootDir, parseRepo } from "./connection.js";
import { decryptSecret, encryptSecret } from "./secrets.js";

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

describe("looksLikeGitHubToken", () => {
  it("accepts fine-grained and classic tokens", () => {
    expect(looksLikeGitHubToken(`github_pat_${"a1".repeat(20)}`)).toBe(true);
    expect(looksLikeGitHubToken(`ghp_${"B2".repeat(18)}`)).toBe(true);
  });

  it("rejects other keys", () => {
    expect(looksLikeGitHubToken("gsk_abcdefghijklmnopqrstuvwxyz")).toBe(false);
    expect(looksLikeGitHubToken("github_pat_short")).toBe(false);
  });
});

describe("secret encryption", () => {
  const key = randomBytes(32).toString("hex");
  const token = `github_pat_${"x".repeat(60)}`;

  it("decrypts what it encrypted, and never stores the plain text", () => {
    const stored = encryptSecret(token, key);
    expect(stored).not.toContain(token);
    expect(decryptSecret(stored, key)).toBe(token);
  });

  it("uses a new random IV each time", () => {
    expect(encryptSecret(token, key)).not.toBe(encryptSecret(token, key));
  });

  it("fails with a different key", () => {
    const stored = encryptSecret(token, key);
    expect(() => decryptSecret(stored, randomBytes(32).toString("hex"))).toThrow();
  });

  it("fails if the stored text was changed", () => {
    const [v, iv, tag, data] = encryptSecret(token, key).split(".");
    const flipped = `${data![0] === "A" ? "B" : "A"}${data!.slice(1)}`;
    expect(() => decryptSecret([v, iv, tag, flipped].join("."), key)).toThrow();
  });
});
