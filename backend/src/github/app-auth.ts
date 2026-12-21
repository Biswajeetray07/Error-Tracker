// "Connect with GitHub" (Tracewise GitHub App): the pure parts, testable without
// .env or network. The network calls are in app.ts.
//
// The flow never trusts what comes back in a URL:
//   1. Settings -> GitHub sign-in (OAuth) with a signed "authorize" ticket as `state`
//      (this project + this logged-in user, 15 minutes).
//   2. GitHub sends a one-time `code` back. With it we get the USER's token and ask
//      GitHub which installations of our app that user can access, and their repos.
//      (GitHub's docs: never trust an installation_id from a redirect, it can be faked.)
//   3. Those repos go back to the browser inside a signed "connect" ticket; connecting
//      is only allowed for a repo listed in it. The user's token is not kept.
//   4. The agent then works with 1-hour installation tokens, made on demand.
import { createPrivateKey, type KeyObject } from "node:crypto";
import { SignJWT, jwtVerify } from "jose";

export interface RepoChoice {
  installationId: number;
  /** "owner/name" */
  repo: string;
}

export type TicketPurpose = "github-authorize" | "github-connect";

export interface Ticket {
  purpose: TicketPurpose;
  projectId: string;
  userId: string;
  /** Repos this user may connect ("github-connect" only) */
  choices: RepoChoice[];
}

const TICKET_MINUTES = 15;

/** Sign a ticket with the session secret (HS256). */
export async function signTicket(secret: Uint8Array, ticket: Ticket, now = Date.now()): Promise<string> {
  const iat = Math.floor(now / 1000);
  return new SignJWT({ purpose: ticket.purpose, projectId: ticket.projectId, choices: ticket.choices })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(ticket.userId)
    .setIssuedAt(iat)
    .setExpirationTime(iat + TICKET_MINUTES * 60)
    .sign(secret);
}

/** The ticket, if it is valid AND for this purpose, project and user; otherwise null. */
export async function readTicket(
  secret: Uint8Array,
  token: string,
  expected: { purpose: TicketPurpose; projectId: string; userId: string },
  now = Date.now(),
): Promise<Ticket | null> {
  try {
    const { payload } = await jwtVerify(token, secret, { algorithms: ["HS256"], currentDate: new Date(now) });
    if (payload.purpose !== expected.purpose || payload.projectId !== expected.projectId || payload.sub !== expected.userId) return null;
    const choices = Array.isArray(payload["choices"]) ? (payload["choices"] as RepoChoice[]) : [];
    return { purpose: expected.purpose, projectId: expected.projectId, userId: expected.userId, choices };
  } catch {
    return null; // expired, tampered with, or signed with another secret
  }
}

/** The private key from .env: the PEM file on one line with "\n" escapes (or real line breaks). */
export function readPrivateKey(value: string): KeyObject {
  return createPrivateKey(value.trim().replace(/^"|"$/g, "").replace(/\\n/g, "\n"));
}

/**
 * The app's own JWT (RS256), used only to ask GitHub for installation tokens.
 * GitHub: iat 60 s in the past (clock drift), exp at most 10 minutes ahead, iss = the app's client ID.
 */
export async function appJwt(key: KeyObject, clientId: string, now = Date.now()): Promise<string> {
  const iat = Math.floor(now / 1000) - 60;
  return new SignJWT({}).setProtectedHeader({ alg: "RS256" }).setIssuer(clientId).setIssuedAt(iat).setExpirationTime(iat + 9 * 60).sign(key);
}
