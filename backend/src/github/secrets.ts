// Encryption for secrets stored in MongoDB (GitHub tokens), so a leaked
// database dump does not leak working tokens. The key (SECRETS_KEY) lives only
// in backend/.env.
//
// AES-256-GCM: a fresh random IV per secret, and the auth tag makes any change
// to the stored text fail to decrypt instead of giving a wrong token.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/** Stored as "v1.<iv>.<tag>.<ciphertext>" (base64url parts). */
export function encryptSecret(plain: string, keyHex: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(keyHex, "hex"), iv);
  const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), data.toString("base64url")].join(".");
}

/** Throws if the text was changed or the key is different. */
export function decryptSecret(stored: string, keyHex: string): string {
  const [version, iv, tag, data] = stored.split(".");
  if (version !== "v1" || !iv || !tag || data === undefined) throw new Error("Unknown secret format");
  const decipher = createDecipheriv("aes-256-gcm", Buffer.from(keyHex, "hex"), Buffer.from(iv, "base64url"));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(data, "base64url")), decipher.final()]).toString("utf8");
}
