import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";

// Local development: load apps/api/.env when present (from src/ or dist/). Hosts inject variables directly.
if (process.env.NODE_ENV !== "test") {
  const candidates = [new URL("../../.env", import.meta.url), new URL("../.env", import.meta.url)].map((u) =>
    fileURLToPath(u),
  );
  const envFile = candidates.find((file) => existsSync(file));
  if (envFile) process.loadEnvFile(envFile);
}

const csv = (value: string) =>
  value
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(4000),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  /** postgres://… for Postgres (Neon), or pglite:<dir> / pglite:memory for the embedded database. */
  DATABASE_URL: z.string().min(1).default("pglite:./.pglite"),
  /**
   * Direct (non-pooled) Postgres URL, used to migrate and seed under a lock. The Neon integration
   * sets it; without it, a Neon "-pooler" host is turned into its direct host.
   */
  DATABASE_URL_UNPOOLED: z.string().optional(),
  /** Public base URL of this API, used in token responses and client configs. */
  PUBLIC_API_URL: z.string().url().optional(),
  /** Public base URL of the web app, used for group-order share links. */
  PUBLIC_WEB_URL: z.string().url().optional(),
  GROQ_API_KEY: z.string().optional(),
  /** Chat models in fallback order. */
  GROQ_MODELS: z.string().default("openai/gpt-oss-120b,qwen/qwen3.8-27b,openai/gpt-oss-20b"),
  GROQ_STT_MODEL: z.string().default("whisper-large-v3-turbo"),
  GROQ_TTS_MODEL: z.string().default("canopylabs/orpheus-v1-english"),
  GROQ_TTS_VOICE: z.string().default("diana"),
  /** Genie chat turns per user per day (protects the free Groq quota). Eval users are exempt. */
  CHAT_DAILY_LIMIT: z.coerce.number().int().positive().default(80),
  /** Shared password of the seeded demo logins. */
  DEMO_PASSWORD: z.string().min(8).default("twiggy-demo-2026"),
  /** Lifetime of tokens issued by POST /api/eval/token. */
  EVAL_TOKEN_TTL_DAYS: z.coerce.number().int().positive().default(30),
  /** Apply migrations and seed an empty database on startup (always on for pglite). */
  AUTO_MIGRATE: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
});

export type Env = z.infer<typeof EnvSchema> & { groqModels: string[] };

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = EnvSchema.safeParse(source);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Invalid environment: ${issues}`);
  }
  return {
    ...parsed.data,
    groqModels: csv(parsed.data.GROQ_MODELS),
  };
}
