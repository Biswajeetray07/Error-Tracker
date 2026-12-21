import "dotenv/config";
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
  /** Signs login sessions. Long random string; changing it logs everyone out. */
  JWT_SECRET: z.string().min(32, "must be at least 32 characters (see .env.example)"),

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
  /** Encrypts stored secrets (GitHub tokens): 64 hex characters (32 random bytes).
   *  Without it, connecting a GitHub repo is off. Changing it makes stored tokens unreadable. */
  SECRETS_KEY: optionalText.pipe(z.string().regex(/^[0-9a-f]{64}$/i, "must be 64 hex characters (see .env.example)").optional()),
  /** After a fix is merged: minutes a release with the fix must run without this crash before
   *  "Fix confirmed in production" (and the issue is resolved) */
  FIX_CONFIRM_MINUTES: z.coerce.number().positive().max(10080).default(30),
});

const parsed = EnvSchema.safeParse(process.env);

if (!parsed.success) {
  console.error("Invalid environment variables (check backend/.env):");
  console.error(z.prettifyError(parsed.error));
  process.exit(1);
}

export const config = parsed.data;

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
