import { describe, expect, it } from "vitest";
import { passesLuhn, scrubEvent, scrubLog, scrubText, scrubValue, secretKeyType } from "./scrub.js";

describe("scrubText: value patterns", () => {
  it("emails", () => {
    expect(scrubText("Login failed for bob.smith+shop@example.co.uk")).toBe("Login failed for [REDACTED:email]");
    expect(scrubText("contact: A_B@mail-server.io.")).toBe("contact: [REDACTED:email].");
  });

  it("leaves npm scopes and release names alone", () => {
    expect(scrubText("Cannot find module '@types/node'")).toBe("Cannot find module '@types/node'");
    expect(scrubText("deployed shop-web@1.0.0")).toBe("deployed shop-web@1.0.0");
  });

  it("credit cards that pass the Luhn check, with or without separators", () => {
    expect(scrubText("card 4242424242424242 declined")).toBe("card [REDACTED:card] declined");
    expect(scrubText("card 4242 4242 4242 4242")).toBe("card [REDACTED:card]");
    expect(scrubText("card 5555-5555-5555-4444!")).toBe("card [REDACTED:card]!");
    expect(scrubText("amex 378282246310005")).toBe("amex [REDACTED:card]");
  });

  it("does not treat other numbers as cards", () => {
    expect(scrubText("card 4242424242424241")).toBe("card 4242424242424241"); // fails Luhn
    expect(scrubText("at 1734567890123 ms")).toBe("at 1734567890123 ms"); // timestamp
    expect(scrubText("order 991, total 100")).toBe("order 991, total 100");
  });

  it("Luhn check", () => {
    expect(passesLuhn("4242424242424242")).toBe(true);
    expect(passesLuhn("4242424242424241")).toBe(false);
  });

  it("phone numbers", () => {
    expect(scrubText("call +44 20 7946 0958 now")).toBe("call [REDACTED:phone] now");
    expect(scrubText("call +14155550123")).toBe("call [REDACTED:phone]");
    expect(scrubText("call (555) 123-4567")).toBe("call [REDACTED:phone]");
    expect(scrubText("call 555-123-4567.")).toBe("call [REDACTED:phone].");
  });

  it("does not treat ids, dates and times as phones", () => {
    expect(scrubText("user 1734567890 on 2026-12-20 at 17:52:17.307")).toBe("user 1734567890 on 2026-12-20 at 17:52:17.307");
  });

  it("JWTs", () => {
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.c2lnbmF0dXJlX2hlcmU";
    expect(scrubText(`session ${jwt} expired`)).toBe("session [REDACTED:jwt] expired");
  });

  it("Bearer tokens", () => {
    expect(scrubText("Authorization: Bearer abc123def456ghi")).toBe("Authorization: Bearer [REDACTED:token]");
    expect(scrubText("bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.sig")).toBe("bearer [REDACTED:token]");
  });

  it("IPv4 addresses", () => {
    expect(scrubText("connect ECONNREFUSED 10.0.12.7:5432")).toBe("connect ECONNREFUSED [REDACTED:ip]:5432");
    expect(scrubText("from 192.168.1.100.")).toBe("from [REDACTED:ip].");
    expect(scrubText("version 999.1.2.3")).toBe("version 999.1.2.3"); // 999 is not an IP octet
  });

  it("secrets assigned in code, JSON and query strings (the name stays readable)", () => {
    expect(scrubText(`const password = "hunter2";`)).toBe(`const password = "[REDACTED:secret]";`);
    expect(scrubText(`{"apiKey":"sk_live_123"}`)).toBe(`{"apiKey":"[REDACTED:secret]"}`);
    expect(scrubText("GET /reset?token=abc123&step=2")).toBe("GET /reset?token=[REDACTED:secret]&step=2");
    expect(scrubText("db_password=s3cret")).toBe("db_password=[REDACTED:secret]");
  });

  it("leaves normal code alone", () => {
    const line = "  const discount = (coupon as Coupon).discount;";
    expect(scrubText(line)).toBe(line);
    expect(scrubText("if (token === undefined) return;")).toBe("if (token === undefined) return;");
    expect(scrubText("const token = getToken();")).toBe("const token = getToken();");
  });

  it("keeps request ids and UUIDs", () => {
    const id = "req_41234567-1234-4234-9234-123456789012";
    expect(scrubText(`request ${id}`)).toBe(`request ${id}`);
  });
});

describe("key denylist", () => {
  it("recognises secret keys in any style", () => {
    for (const key of ["password", "Passwd", "client_secret", "accessToken", "x-api-key", "apiKey", "Authorization", "cookie", "Set-Cookie", "sessionId", "ssn", "cvv", "card", "cardNumber"]) {
      expect(secretKeyType(key), key).toBeDefined();
    }
  });

  it("does not flag normal keys", () => {
    for (const key of ["className", "orderId", "method", "url", "status", "discard", "requestId", "durationMs"]) {
      expect(secretKeyType(key), key).toBeUndefined();
    }
  });

  it("redacts secret keys at any depth, keeps the rest", () => {
    const out = scrubValue({
      orderId: 991,
      headers: { Authorization: "Basic dXNlcjpwYXNz", "content-type": "application/json", cookie: "sid=1" },
      body: { user: { password: "hunter2", email: "bob@example.com" }, items: [{ cvv: "123", sku: "A1" }] },
      empty: { token: "" },
    });
    expect(out).toEqual({
      orderId: 991,
      headers: { Authorization: "[REDACTED:authorization]", "content-type": "application/json", cookie: "[REDACTED:cookie]" },
      body: { user: { password: "[REDACTED:password]", email: "[REDACTED:email]" }, items: [{ cvv: "[REDACTED:cvv]", sku: "A1" }] },
      empty: { token: "" },
    });
  });

  it("stops on circular objects instead of looping", () => {
    const a: Record<string, unknown> = { name: "a" };
    a["self"] = a;
    expect(() => scrubValue(a)).not.toThrow();
  });
});

describe("scrubEvent / scrubLog", () => {
  const event = {
    eventId: "8f1c2b9e-1f7a-4c55-9a51-0d6c1c8f3b11",
    timestamp: "2026-12-20T17:52:17.307Z",
    platform: "node" as const,
    exception: { type: "Error", message: "Payment failed for bob@example.com with card 4242 4242 4242 4242" },
    stacktrace: [
      {
        function: "charge",
        file: "src/pay.ts",
        line: 3,
        inApp: true,
        context: ['const apiKey = "sk_live_abc";', "charge(user.email);"],
        contextStart: 2,
      },
    ],
    requestId: "req_41234567-1234-4234-9234-123456789012",
    user: { id: "user_42", email: "bob@example.com", ip_address: "81.2.69.160", name: "Bob" },
    tags: { page: "/cart", session: "abc", client: "10.0.0.1" },
    breadcrumbs: [
      { timestamp: "2026-12-20T17:52:17.000Z", category: "console", message: "Sending receipt to bob@example.com" },
      { timestamp: "2026-12-20T17:52:17.100Z", category: "fetch", message: "POST /charge", data: { headers: { authorization: "Bearer abcdefghijk" }, status: 500 } },
    ],
  };

  it("removes PII everywhere and keeps what is needed to debug", () => {
    const out = scrubEvent(event);
    expect(out.exception.message).toBe("Payment failed for [REDACTED:email] with card [REDACTED:card]");
    expect(out.stacktrace[0]?.context).toEqual(['const apiKey = "[REDACTED:secret]";', "charge(user.email);"]);
    expect(out.user).toEqual({ id: "user_42" });
    expect(out.tags).toEqual({ page: "/cart", session: "[REDACTED:session]", client: "[REDACTED:ip]" });
    expect(out.breadcrumbs[0]?.message).toBe("Sending receipt to [REDACTED:email]");
    expect(out.breadcrumbs[1]?.data).toEqual({ headers: { authorization: "[REDACTED:authorization]" }, status: 500 });

    // Untouched: ids used for grouping and correlation
    expect(out.eventId).toBe(event.eventId);
    expect(out.requestId).toBe(event.requestId);
    expect(out.stacktrace[0]).toMatchObject({ function: "charge", file: "src/pay.ts", line: 3, contextStart: 2 });

    // The input object is not changed
    expect(event.exception.message).toContain("bob@example.com");
  });

  it("drops a user that has no id", () => {
    expect(scrubEvent({ ...event, user: { email: "bob@example.com" } }).user).toBeUndefined();
  });

  it("scrubs log messages and attributes", () => {
    const out = scrubLog({
      timestamp: "2026-12-20T17:52:17.307Z",
      level: "info" as const,
      message: "Password reset sent to bob@example.com",
      requestId: "req_1",
      attributes: { orderId: 991, token: "abc", to: "bob@example.com" },
    });
    expect(out).toEqual({
      timestamp: "2026-12-20T17:52:17.307Z",
      level: "info",
      message: "Password reset sent to [REDACTED:email]",
      requestId: "req_1",
      attributes: { orderId: 991, token: "[REDACTED:token]", to: "[REDACTED:email]" },
    });
  });
});
