import "dotenv/config";
import { createHmac } from "node:crypto";
import { z } from "zod";

/** An optional setting; an empty value (`KEY=` in .env) counts as not set */
const optionalText = z
  .string()
  .trim()
  .optional()
  .transform((v) => v || undefined);

// Validate environment variables once at startup, so a missing or wrong value
// fails loudly here instead of somewhere deep inside a request.
const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(4000),
  MONGODB_URI: z.string().regex(/^mongodb(\+srv)?:\/\//, "must start with mongodb:// or mongodb+srv://"),
  REDIS_URL: z.string().default("redis://localhost:6379"),
  /** Max ingestion requests per project per second before we answer 429 */
  RATE_LIMIT_PER_SECOND: z.coerce.number().int().positive().default(500),
  /** Max events the worker writes in one MongoDB transaction */
  WORKER_BATCH_SIZE: z.coerce.number().int().positive().default(100),
  /** Max time the worker waits to fill a batch before writing what it has */
  WORKER_BATCH_WAIT_MS: z.coerce.number().int().positive().default(50),
  /** Where the dashboard runs; alerts link to the issue page there */
  DASHBOARD_URL: z.url().default("http://localhost:5173"),
  /** Main secret: signs GitHub tickets, and the login tokens unless the JWT_* secrets below are set.
   *  Long random string; changing it logs everyone out. */
  JWT_SECRET: z.string().min(32, "must be at least 32 characters (see .env.example)"),

  // --- Login (src/auth: sign-up with an emailed code, access + refresh tokens) ---
  /** Optional own secrets; when empty, each is derived from JWT_SECRET (a different key per use) */
  JWT_ACCESS_SECRET: optionalText.pipe(z.string().min(32, "must be at least 32 characters").optional()),
  JWT_REFRESH_SECRET: optionalText.pipe(z.string().min(32, "must be at least 32 characters").optional()),
  OTP_HMAC_SECRET: optionalText.pipe(z.string().min(32, "must be at least 32 characters").optional()),
  /** Access token lifetime (sent with every dashboard request) */
  JWT_ACCESS_EXPIRES_IN: z.string().default("15m"),
  /** Refresh token lifetime = how long a device stays signed in */
  JWT_REFRESH_EXPIRES_IN: z.string().default("7d"),
  /** Per-address and per-email limits on the login routes. "false" only for local experiments. */
  AUTH_RATE_LIMIT_ENABLED: z.enum(["true", "false"]).default("true").transform((v) => v === "true"),
  /** Proxies in front of the API (Docker's nginx = 1), so the client address comes from X-Forwarded-For */
  TRUST_PROXY: z.coerce.number().int().min(0).default(0),

  /** Admin dashboard (/admin): the accounts with these emails, comma-separated. Empty = no admin. */
  ADMIN_EMAILS: z.string().default(""),

  // --- Email (sign-up and password-reset codes), any SMTP server. Gmail: an app password. ---
  MAIL_HOST: z.string().default("smtp.gmail.com"),
  MAIL_PORT: z.coerce.number().int().positive().default(465),
  /** true for port 465 (TLS from the start), false for 587 (STARTTLS) */
  MAIL_SECURE: z.enum(["true", "false"]).default("true").transform((v) => v === "true"),
  MAIL_USER: optionalText,
  MAIL_PASS: optionalText,
  /** Sender address; empty = MAIL_USER */
  MAIL_FROM: optionalText.pipe(z.email("must be an email address").optional()),

  // --- AI root-cause analysis (Phase 11). Optional: without keys it is off. ---
  /** Any OpenAI-compatible chat API. Default: Groq (console.groq.com, free tier). NVIDIA NIM: https://integrate.api.nvidia.com/v1 */
  LLM_BASE_URL: z.url().default("https://api.groq.com/openai/v1"),
  LLM_API_KEY: optionalText,
  /** Exact model id from the provider (Groq: console.groq.com/docs/models) */
  LLM_MODEL: optionalText,
  /** Voyage AI key for embeddings (similar-issue search) */
  VOYAGE_API_KEY: optionalText,
  EMBEDDING_MODEL: z.string().default("voyage-4"),
  /** Print every final AI prompt in the worker terminal (proof that no personal data is sent). Default: on in development */
  AI_LOG_PROMPTS: z.enum(["true", "false"]).optional(),

  // --- AI fix agent (Phase 12) ---
  /** Voyage model for code search: exact id from Voyage's model list (docs.voyageai.com) */
  CODE_EMBEDDING_MODEL: z.string().default("voyage-code-4"),
  /** Model for the fix agent (plan + patch), same provider as LLM_MODEL. Empty = LLM_MODEL. */
  AGENT_MODEL: optionalText,
  /** After a fix is merged: minutes a release with the fix must run without this crash before
   *  "Fix confirmed in production" (and the issue is resolved) */
  FIX_CONFIRM_MINUTES: z.coerce.number().positive().max(10080).default(30),

  // --- "Connect with GitHub" (the Tracewise GitHub App; without it the fix agent is off) ---
  /** The app's URL name: github.com/apps/<slug> */
  GITHUB_APP_SLUG: optionalText,
  /** From the app's settings page ("Client ID") */
  GITHUB_APP_CLIENT_ID: optionalText,
  /** "Generate a new client secret" on the app's settings page */
  GITHUB_APP_CLIENT_SECRET: optionalText,
  /** The app's private key (.pem) on one line with \n escapes (see .env.example) */
  GITHUB_APP_PRIVATE_KEY: optionalText,
});

const parsed = EnvSchema.safeParse(process.env);

if (!parsed.success) {
  console.error("Invalid environment variables (check backend/.env):");
  console.error(z.prettifyError(parsed.error));
  process.exit(1);
}

export const config = parsed.data;

/** A separate key per use, derived from JWT_SECRET when no own secret is set */
function derivedSecret(own: string | undefined, use: string): string {
  return own ?? createHmac("sha256", config.JWT_SECRET).update(`tracewise:${use}`).digest("hex");
}

export const authConfig = {
  accessSecret: derivedSecret(config.JWT_ACCESS_SECRET, "access-token"),
  refreshSecret: derivedSecret(config.JWT_REFRESH_SECRET, "refresh-token"),
  otpSecret: derivedSecret(config.OTP_HMAC_SECRET, "otp"),
  /** Emails can be sent (sign-up and "forgot password" need it) */
  mailEnabled: Boolean(config.MAIL_USER && config.MAIL_PASS),
  mailFrom: config.MAIL_FROM ?? config.MAIL_USER,
};

const adminEmails = new Set(
  config.ADMIN_EMAILS.split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean),
);

/** Admins are set only in .env (ADMIN_EMAILS): nobody can become one from the app */
export function isAdminEmail(email: string): boolean {
  return adminEmails.has(email.trim().toLowerCase());
}

/** The ADMIN_EMAILS list, lowercased */
export const adminEmailList = [...adminEmails];

/** What the AI step can do with the keys in .env */
export const aiConfig = {
  /** Root-cause summaries (needs LLM_API_KEY + LLM_MODEL) */
  summaries: Boolean(config.LLM_API_KEY && config.LLM_MODEL),
  /** Similar-issue search (needs VOYAGE_API_KEY) */
  embeddings: Boolean(config.VOYAGE_API_KEY),
  /** Model the fix agent uses */
  agentModel: config.AGENT_MODEL ?? config.LLM_MODEL,
  logPrompts: config.AI_LOG_PROMPTS ? config.AI_LOG_PROMPTS === "true" : config.NODE_ENV === "development",
};
