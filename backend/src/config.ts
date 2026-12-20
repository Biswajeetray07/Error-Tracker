import "dotenv/config";
import { z } from "zod";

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
});

const parsed = EnvSchema.safeParse(process.env);

if (!parsed.success) {
  console.error("Invalid environment variables (check backend/.env):");
  console.error(z.prettifyError(parsed.error));
  process.exit(1);
}

export const config = parsed.data;
