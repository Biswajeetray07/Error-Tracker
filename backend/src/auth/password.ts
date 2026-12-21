import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import bcrypt from "bcryptjs";
import { AppError } from "./errors.js";

const SALT_ROUNDS = 10;

/**
 * SEC-05: bcrypt only uses the first 72 bytes of the UTF-8 encoded password and silently
 * ignores the rest. New passwords are limited to this many bytes by the request validators
 * (auth.validator.ts); hashPassword enforces it again as a backstop.
 */
export const BCRYPT_MAX_PASSWORD_BYTES = 72;

/** Thrown by hashPassword instead of creating a truncated hash: a server-side fault (500). */
export class PasswordHashInputError extends AppError {
  constructor() {
    super("Failed to process password", 500);
    this.name = "PasswordHashInputError";
  }
}

/** bcrypt hash of a new password. Never from a password longer than 72 UTF-8 bytes (SEC-05). */
export async function hashPassword(password: string): Promise<string> {
  if (bcrypt.truncates(password)) {
    throw new PasswordHashInputError();
  }
  return bcrypt.hash(password, SALT_ROUNDS);
}

// Accounts made before the auth module have "scrypt$<salt hex>$<hash hex>" hashes. They can
// still be checked (login answers "finish signing up" instead of "wrong password"); every
// password set from now on is bcrypt.
const SCRYPT_KEY_LENGTH = 64;

function scryptAsync(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, SCRYPT_KEY_LENGTH, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

async function compareLegacyScrypt(password: string, stored: string): Promise<boolean> {
  const [, saltHex, hashHex] = stored.split("$");
  if (!saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, "hex");
  const actual = await scryptAsync(password, Buffer.from(saltHex, "hex"));
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

/**
 * Compares a candidate password with a stored hash. Any length is accepted (unchanged by
 * SEC-05), so a password hashed before the limit existed can still sign in.
 */
export async function comparePassword(password: string, hash: string): Promise<boolean> {
  if (hash.startsWith("scrypt$")) return compareLegacyScrypt(password, hash);
  return bcrypt.compare(password, hash);
}

// ─── SEC-06: equal bcrypt work for logins with an unknown email ──────────────

let dummyHashPromise: Promise<string> | null = null;

/**
 * The bcrypt hash used when a login names no account: made once from a random secret that is
 * never stored, with the same cost as real hashes (a malformed one would make bcrypt return at
 * once, without the work). If making it fails, the next call retries. Exported for tests.
 */
export function getDummyPasswordHash(): Promise<string> {
  if (!dummyHashPromise) {
    const pending = bcrypt.hash(randomBytes(32).toString("hex"), SALT_ROUNDS);
    dummyHashPromise = pending;
    pending.catch(() => {
      if (dummyHashPromise === pending) dummyHashPromise = null;
    });
  }
  return dummyHashPromise;
}

/**
 * The same bcrypt comparison a real login does, against the dummy hash, so "unknown email"
 * takes as long as "wrong password" (SEC-06). Always resolves false.
 */
export async function comparePasswordForMissingUser(password: string): Promise<false> {
  const dummyHash = await getDummyPasswordHash();
  await bcrypt.compare(password, dummyHash);
  return false;
}
