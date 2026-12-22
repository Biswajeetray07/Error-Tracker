import { describe, expect, it } from "vitest";
import { keyKind } from "./keys.js";

describe("keyKind", () => {
  it("recognises the two kinds of project key", () => {
    expect(keyKind(`tw_pub_${"a".repeat(48)}`)).toBe("browser");
    expect(keyKind(`tw_srv_${"a".repeat(48)}`)).toBe("server");
  });
  it("treats keys from before Phase 16 (tw_ + 48 hex) as server keys", () => {
    expect(keyKind(`tw_${"0f".repeat(24)}`)).toBe("server");
  });
  it("leaves other keys to the API", () => {
    expect(keyKind("tw_test_123")).toBeNull();
    expect(keyKind("anything")).toBeNull();
  });
});
