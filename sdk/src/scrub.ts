// Removes personal data (PII) and secrets. ONE module, used in three places:
//   1. the SDKs, before anything leaves the app (Node + browser),
//   2. the backend worker, before anything is stored (in case an old or
//      third-party SDK sent it unscrubbed),
//   3. the AI step (Phase 11), before anything goes into a prompt.
//
// Shared by the Node and browser builds: no imports, nothing Node-only.
//
// What it does:
// - Object keys that name a secret (password, token, cookie, card, ...):
//   the whole value becomes "[REDACTED:<key type>]", at any depth.
// - Text anywhere: emails, phone numbers, credit cards (Luhn-checked), JWTs,
//   "Bearer ..." tokens, IPv4 addresses and `password = "..."`-style
//   assignments are replaced by "[REDACTED:<type>]". The rest of the text stays,
//   so messages and source lines are still readable.
// - User: only the id is kept (no email, name, IP address).

export const redacted = (type: string) => `[REDACTED:${type}]`;

// --- Keys --------------------------------------------------------------------------

/** A key containing one of these (lowercase, without - and _) is a secret: "x-api-key", "accessToken", "set-cookie" */
const SECRET_KEY_PARTS = [
  "password",
  "passwd",
  "secret",
  "token",
  "apikey",
  "accesskey",
  "privatekey",
  "authorization",
  "cookie",
  "session",
  "creditcard",
  "cardnumber",
] as const;

/** Short names only match exactly ("ssn", not "classname") */
const SECRET_KEYS_EXACT = new Set(["ssn", "cvv", "cvc", "card", "pwd", "pin", "auth"]);

/** Which kind of secret a key names, or undefined if it is a normal key */
export function secretKeyType(key: string): string | undefined {
  const k = key.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (SECRET_KEYS_EXACT.has(k)) return k;
  return SECRET_KEY_PARTS.find((part) => k.includes(part));
}

// --- Text ----------------------------------------------------------------------------

/** Names whose value in `name = "value"` / `name=value` text is a secret */
const SECRET_NAME = String.raw`[\w-]*?(?:password|passwd|secret|token|api[_-]?key)`;

type Rule = { type: string; pattern: RegExp; replace?: (match: string, ...groups: string[]) => string };

/** Luhn checksum: real card numbers pass it, most random digit runs don't. */
export function passesLuhn(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

const OCTET = String.raw`(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)`;

// Order matters: the more specific patterns run first.
const TEXT_RULES: Rule[] = [
  // password: "hunter2"   "apiKey": "abc"   const token = 'abc'   (keeps the name, hides the value)
  {
    type: "secret",
    pattern: new RegExp(String.raw`\b(${SECRET_NAME})(["']?\s*[:=]\s*)(["'\`])(?:(?!\3)[^\n]){1,500}\3`, "gi"),
    replace: (_m, name, sep, quote) => `${name}${sep}${quote}${redacted("secret")}${quote}`,
  },
  // token=abc123 (query strings, log lines). "token===x" in code is left alone.
  {
    type: "secret",
    pattern: new RegExp(String.raw`\b(${SECRET_NAME})=(?!=)[^\s&"'\`,;)]+`, "gi"),
    replace: (_m, name) => `${name}=${redacted("secret")}`,
  },
  // Authorization: Bearer abc...
  {
    type: "token",
    pattern: /\b(Bearer)\s+[\w.~+/-]{8,}=*/gi,
    replace: (_m, word) => `${word} ${redacted("token")}`,
  },
  // JWT: three base64url parts, the first one starts with {" -> "eyJ"
  { type: "jwt", pattern: /\beyJ[\w-]{5,}\.[\w-]{5,}\.[\w-]*/g },
  // (?<!...) = only start where a name starts, so a long text without "@" stays fast
  { type: "email", pattern: /(?<![\w.%+-])[\w.%+-]+@[a-z\d-]+(?:\.[a-z\d-]+)*\.[a-z]{2,}/gi },
  // 13-19 digits, optionally in groups split by single spaces/dashes, starting
  // like a real card (2-6), and passing the Luhn check
  {
    type: "card",
    pattern: /(?<![\d-])[2-6]\d{2,3}(?:[ -]?\d){9,15}(?![\d-])/g,
    replace: (m) => {
      const digits = m.replace(/\D/g, "");
      return digits.length >= 13 && digits.length <= 19 && passesLuhn(digits) ? redacted("card") : m;
    },
  },
  // Phones: international "+44 20 7946 0958", or "(555) 123-4567" / "555-123-4567".
  // Plain digit runs (ids, Unix timestamps) are NOT treated as phones.
  { type: "phone", pattern: /(?<![\w+])\+\d(?:[ .()-]{0,2}\d){7,14}(?!\d)/g },
  { type: "phone", pattern: /(?<![\w.-])(?:\(\d{3}\)\s?|\d{3}[ .-])\d{3}[ .-]\d{4}(?![\w-]|\.\d)/g },
  { type: "ip", pattern: new RegExp(String.raw`(?<![\w.])(?:${OCTET}\.){3}${OCTET}(?![\w]|\.\d)`, "g") },
];

/** Replace PII and secrets inside a piece of text. */
export function scrubText(text: string): string {
  let out = text;
  for (const rule of TEXT_RULES) {
    rule.pattern.lastIndex = 0;
    out = rule.replace
      ? out.replace(rule.pattern, rule.replace as (substring: string, ...args: string[]) => string)
      : out.replace(rule.pattern, redacted(rule.type));
  }
  return out;
}

// --- Any value -------------------------------------------------------------------------

const MAX_DEPTH = 10;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) return false;
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

/**
 * Scrub any JSON-like value: strings through scrubText, objects by key and
 * value, arrays item by item. Returns a copy; the input is not changed.
 */
export function scrubValue(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return scrubText(value);
  if (depth >= MAX_DEPTH) return "[TRUNCATED]"; // also stops on circular objects
  if (Array.isArray(value)) return value.map((v) => scrubValue(v, depth + 1));
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [key, v] of Object.entries(value)) {
      const secret = secretKeyType(key);
      out[key] = secret !== undefined && v !== null && v !== undefined && v !== "" ? redacted(secret) : scrubValue(v, depth + 1);
    }
    return out;
  }
  return value; // numbers, booleans, null, Dates...
}

export function scrubRecord<T extends Record<string, unknown>>(record: T): T {
  return scrubValue(record) as T;
}

/** Keep only the user's id (no email, name, IP address). */
export function scrubUser(user: Record<string, unknown> | undefined): { id: string } | undefined {
  const id = user?.["id"];
  if (typeof id === "string" && id) return { id: scrubText(id) };
  if (typeof id === "number") return { id: String(id) };
  return undefined;
}

// --- Events and log lines ---------------------------------------------------------------

/** The parts of an event that can hold personal data (matches the SDK and backend payloads) */
export interface ScrubbableEvent {
  exception: { type: string; message: string };
  stacktrace?: { context?: string[] | undefined }[] | undefined;
  user?: Record<string, unknown> | undefined;
  tags?: Record<string, string> | undefined;
  breadcrumbs?: { message?: string | undefined; data?: Record<string, unknown> | undefined }[] | undefined;
}

/** A copy of the event with PII removed from message, source lines, breadcrumbs, user and tags. */
export function scrubEvent<T extends ScrubbableEvent>(event: T): T {
  const out: ScrubbableEvent = {
    ...event,
    exception: { ...event.exception, message: scrubText(event.exception.message) },
  };

  if (event.stacktrace) {
    out.stacktrace = event.stacktrace.map((frame) =>
      frame.context ? { ...frame, context: frame.context.map(scrubText) } : frame,
    );
  }
  if (event.breadcrumbs) {
    out.breadcrumbs = event.breadcrumbs.map((crumb) => ({
      ...crumb,
      ...(crumb.message !== undefined ? { message: scrubText(crumb.message) } : {}),
      ...(crumb.data !== undefined ? { data: scrubRecord(crumb.data) } : {}),
    }));
  }
  if (event.tags) {
    const tags: Record<string, string> = {};
    for (const [key, value] of Object.entries(event.tags)) {
      const secret = secretKeyType(key);
      tags[key] = secret ? redacted(secret) : scrubText(value);
    }
    out.tags = tags;
  }
  if (event.user !== undefined) {
    const user = scrubUser(event.user);
    if (user) out.user = user;
    else delete out.user;
  }
  return out as unknown as T;
}

export interface ScrubbableLog {
  message: string;
  attributes?: Record<string, unknown> | undefined;
}

/** A copy of the log line with PII removed from its message and attributes. */
export function scrubLog<T extends ScrubbableLog>(log: T): T {
  return {
    ...log,
    message: scrubText(log.message),
    ...(log.attributes !== undefined ? { attributes: scrubRecord(log.attributes) } : {}),
  };
}
