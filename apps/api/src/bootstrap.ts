import type { Express } from "express";
import Groq from "groq-sdk";
import { pino } from "pino";
import { groqRouter } from "./agent/llm";
import { type ApiExtension, createApp } from "./app";
import { type Env, loadEnv } from "./config/env";
import type { AppContext } from "./context";
import { connectDb, type DbHandle } from "./db/client";
import { ensureDatabase } from "./db/seed";
import { groqSpeech } from "./services/voice";
import { noWeather, openMeteoWeather } from "./services/weather";

export interface Runtime {
  ctx: AppContext;
  handle: DbHandle;
}

/** Connects the database (migrating and seeding when configured) and wires the providers. */
export async function createRuntime(env: Env, overrides: Partial<AppContext> = {}): Promise<Runtime> {
  const log =
    overrides.log ??
    pino({
      level: env.LOG_LEVEL,
      redact: [
        "req.headers.authorization",
        "headers.authorization",
        "token",
        "*.token",
        "password",
        "*.password",
      ],
    });
  const handle = await connectDb(env.DATABASE_URL);
  await ensureDatabase(handle, { autoMigrate: env.AUTO_MIGRATE, demoPassword: env.DEMO_PASSWORD, log });

  const groq = env.GROQ_API_KEY
    ? new Groq({ apiKey: env.GROQ_API_KEY, maxRetries: 1, timeout: 30_000 })
    : null;
  const ctx: AppContext = {
    db: handle.db,
    dbKind: handle.kind,
    env,
    log,
    now: () => new Date(),
    weather: env.NODE_ENV === "test" ? noWeather : openMeteoWeather(),
    llm: env.GROQ_API_KEY ? groqRouter(env.GROQ_API_KEY, env.groqModels) : null,
    speech: groq
      ? groqSpeech(groq, { stt: env.GROQ_STT_MODEL, tts: env.GROQ_TTS_MODEL, voice: env.GROQ_TTS_VOICE })
      : null,
    ...overrides,
  };
  return { ctx, handle };
}

/** Routers added by later layers (Genie chat, voice, group orders, suggestions). */
export const extensions: ApiExtension[] = [];

let appPromise: Promise<{ app: Express; runtime: Runtime }> | null = null;

/** One app per process (or serverless instance), created on first use. */
export function getApp(): Promise<{ app: Express; runtime: Runtime }> {
  appPromise ??= (async () => {
    const runtime = await createRuntime(loadEnv());
    return { app: createApp(runtime.ctx, extensions), runtime };
  })().catch((error) => {
    appPromise = null; // let the next request retry a failed start (e.g. a database still waking up)
    throw error;
  });
  return appPromise;
}
