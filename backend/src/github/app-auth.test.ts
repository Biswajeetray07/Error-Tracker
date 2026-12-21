import { createPublicKey, generateKeyPairSync } from "node:crypto";
import { decodeJwt, jwtVerify } from "jose";
import { describe, expect, it } from "vitest";
import { appJwt, readPrivateKey, readTicket, signTicket, type Ticket } from "./app-auth.js";

const secret = new TextEncoder().encode("x".repeat(48));
const connect: Ticket = {
  purpose: "github-connect",
  projectId: "p1",
  userId: "u1",
  choices: [{ installationId: 42, repo: "acme/shop" }],
};
const expect1 = { purpose: "github-connect" as const, projectId: "p1", userId: "u1" };

describe("GitHub tickets (signed state)", () => {
  it("round-trips for the same purpose, project and user", async () => {
    const t = await signTicket(secret, connect);
    expect(await readTicket(secret, t, expect1)).toEqual(connect);
  });

  it("is refused for another user, project or purpose", async () => {
    const t = await signTicket(secret, connect);
    expect(await readTicket(secret, t, { ...expect1, userId: "u2" })).toBeNull();
    expect(await readTicket(secret, t, { ...expect1, projectId: "p2" })).toBeNull();
    expect(await readTicket(secret, t, { ...expect1, purpose: "github-authorize" })).toBeNull();
  });

  it("is refused after 15 minutes", async () => {
    const t = await signTicket(secret, connect, Date.now());
    expect(await readTicket(secret, t, expect1, Date.now() + 16 * 60_000)).toBeNull();
  });

  it("is refused when tampered with (e.g. another repo added) or signed with another secret", async () => {
    const t = await signTicket(secret, connect);
    const [h, p, s] = t.split(".");
    const payload = JSON.parse(Buffer.from(p!, "base64url").toString());
    payload.choices.push({ installationId: 7, repo: "victim/private" });
    const forged = `${h}.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.${s}`;
    expect(await readTicket(secret, forged, expect1)).toBeNull();
    const other = await signTicket(new TextEncoder().encode("y".repeat(48)), connect);
    expect(await readTicket(secret, other, expect1)).toBeNull();
  });
});

describe("GitHub App key and JWT", () => {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  // GitHub's .pem is PKCS#1; .env keeps it on one line with \n escapes
  const pem = privateKey.export({ type: "pkcs1", format: "pem" }).toString();
  const oneLine = pem.trim().replace(/\r?\n/g, "\\n");

  it("reads the key from one line with \\n escapes, with or without quotes", () => {
    expect(readPrivateKey(oneLine).asymmetricKeyType).toBe("rsa");
    expect(readPrivateKey(`"${oneLine}"`).asymmetricKeyType).toBe("rsa");
    expect(readPrivateKey(pem).asymmetricKeyType).toBe("rsa");
  });

  it("signs an RS256 JWT GitHub accepts: iss = client ID, iat 60 s back, exp within 10 minutes", async () => {
    const now = Date.now();
    const jwt = await appJwt(readPrivateKey(oneLine), "Iv23liClient", now);
    await jwtVerify(jwt, createPublicKey(privateKey), { algorithms: ["RS256"], currentDate: new Date(now) });
    const claims = decodeJwt(jwt);
    expect(claims.iss).toBe("Iv23liClient");
    expect(claims.iat).toBe(Math.floor(now / 1000) - 60);
    expect(claims.exp! - Math.floor(now / 1000)).toBeLessThanOrEqual(600);
  });
});
