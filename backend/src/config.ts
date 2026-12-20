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
});

const parsed = EnvSchema.safeParse(process.env);

if (!parsed.success) {
  console.error("Invalid environment variables (check backend/.env):");
  console.error(z.prettifyError(parsed.error));
  process.exit(1);
}

export const config = parsed.data;
