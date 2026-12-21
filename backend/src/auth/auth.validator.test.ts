import { describe, it, expect } from "vitest";
import type { z } from "zod";
import {
  registerSchema,
  resetPasswordSchema,
  changePasswordSchema,
  loginSchema,
  verifyEmailSchema,
  resendVerificationSchema,
  PASSWORD_TOO_LONG_MESSAGE,
} from "./auth.validator.js";

// SEC-05: every password being SET is limited to 72 UTF-8 bytes; passwords being VERIFIED
// (login, current password) are not, so accounts with older long passwords keep working.

const EMOJI = "\u{1F600}"; // 4 UTF-8 bytes
const CJK = "漢"; // 3 UTF-8 bytes
const TWO_BYTE = "é"; // 2 UTF-8 bytes

const ACCEPTED: Array<[string, string]> = [
  ["72 ASCII bytes", "a".repeat(72)],
  ["18 emoji (72 bytes)", EMOJI.repeat(18)],
  ["24 CJK characters (72 bytes)", CJK.repeat(24)],
];

const REJECTED_TOO_LONG: Array<[string, string]> = [
  ["73 ASCII bytes", "a".repeat(73)],
  ["19 emoji (76 bytes)", EMOJI.repeat(19)],
  ["25 CJK characters (75 bytes)", CJK.repeat(25)],
  ["71 ASCII bytes + one 2-byte character (73 bytes)", "a".repeat(71) + TWO_BYTE],
];

const LONG_EXISTING_PASSWORD = "L".repeat(150); // 150 bytes

/** The three password-setting fields, each with a function building a full valid payload. */
const NEW_PASSWORD_FIELDS: Array<{
  name: string;
  schema: z.ZodType;
  field: string;
  minMessage: string;
  build: (password: string) => Record<string, string>;
}> = [
  {
    name: "registerSchema.password",
    schema: registerSchema,
    field: "password",
    minMessage: "Password must be at least 8 characters long",
    build: (password) => ({ email: "user@example.com", password }),
  },
  {
    name: "resetPasswordSchema.newPassword",
    schema: resetPasswordSchema,
    field: "newPassword",
    minMessage: "Password must be at least 8 characters long",
    build: (newPassword) => ({ email: "user@example.com", otp: "123456", newPassword }),
  },
  {
    name: "changePasswordSchema.newPassword",
    schema: changePasswordSchema,
    field: "newPassword",
    minMessage: "New password must be at least 8 characters long",
    build: (newPassword) => ({ currentPassword: "current-password", newPassword }),
  },
];

function messagesFor(result: { success: boolean; error?: z.ZodError }, field: string): string[] {
  return (result.error?.issues ?? [])
    .filter((issue) => issue.path[0] === field)
    .map((issue) => issue.message);
}

describe.each(NEW_PASSWORD_FIELDS)("$name (SEC-05 72-byte limit)", ({ schema, field, minMessage, build }) => {
  it("fixtures have the intended UTF-8 byte lengths", () => {
    for (const [, password] of ACCEPTED) {
      expect(Buffer.byteLength(password, "utf8")).toBe(72);
    }
    expect(REJECTED_TOO_LONG.map(([, p]) => Buffer.byteLength(p, "utf8"))).toEqual([73, 76, 75, 73]);
  });

  it.each(ACCEPTED)("accepts %s", (_label, password) => {
    const result = schema.safeParse(build(password));

    expect(result.success).toBe(true);
  });

  it.each(REJECTED_TOO_LONG)("rejects %s with the byte-limit message", (_label, password) => {
    const result = schema.safeParse(build(password));

    expect(result.success).toBe(false);
    expect(messagesFor(result, field)).toEqual([PASSWORD_TOO_LONG_MESSAGE]);
  });

  it("still rejects a password below the minimum length with the existing message", () => {
    const result = schema.safeParse(build("short7!"));

    expect(result.success).toBe(false);
    expect(messagesFor(result, field)).toEqual([minMessage]);
  });
});

describe("password VERIFICATION fields are not limited (legacy long passwords keep working)", () => {
  it("loginSchema.password accepts a 150-byte password", () => {
    const result = loginSchema.safeParse({
      email: "user@example.com",
      password: LONG_EXISTING_PASSWORD,
    });

    expect(result.success).toBe(true);
  });

  it("changePasswordSchema.currentPassword accepts a 150-byte password", () => {
    const result = changePasswordSchema.safeParse({
      currentPassword: LONG_EXISTING_PASSWORD,
      newPassword: "new-password-ok",
    });

    expect(result.success).toBe(true);
  });
});

describe("registration token (verify, resend-verification)", () => {
  // 32 random bytes as base64url without padding: always 43 characters of [A-Za-z0-9_-]
  const VALID_TOKEN = "Ab3_-".repeat(8) + "xyz";

  it("the fixture is 43 characters", () => {
    expect(VALID_TOKEN).toHaveLength(43);
  });

  it("accepts a well-formed token, unchanged", () => {
    const verify = verifyEmailSchema.safeParse({ registrationToken: VALID_TOKEN, otp: "123456" });
    const resend = resendVerificationSchema.safeParse({ registrationToken: VALID_TOKEN });

    expect(verify.success && verify.data.registrationToken).toBe(VALID_TOKEN);
    expect(resend.success && resend.data.registrationToken).toBe(VALID_TOKEN);
  });

  it.each([
    ["missing", undefined],
    ["42 characters", VALID_TOKEN.slice(1)],
    ["44 characters", VALID_TOKEN + "a"],
    ["standard base64 characters", "+/".repeat(21) + "a"],
    ["padding", VALID_TOKEN.slice(1) + "="],
    ["surrounding spaces", ` ${VALID_TOKEN.slice(2)} `],
  ])("rejects a token with %s", (_label, registrationToken) => {
    const verify = verifyEmailSchema.safeParse({ registrationToken, otp: "123456" });
    const resend = resendVerificationSchema.safeParse({ registrationToken });

    expect(messagesFor(verify, "registrationToken")).toHaveLength(1);
    expect(messagesFor(resend, "registrationToken")).toHaveLength(1);
  });

  it("verify no longer takes an email: the token alone identifies the sign-up", () => {
    const result = verifyEmailSchema.safeParse({ email: "user@example.com", otp: "123456" });

    expect(result.success).toBe(false);
    expect(messagesFor(result, "registrationToken")).toHaveLength(1);
  });
});
