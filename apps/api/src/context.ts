import type { Logger } from "pino";
import type { LlmProvider } from "./agent/llm";
import type { Env } from "./config/env";
import type { Db } from "./db/client";
import type { SpeechProvider } from "./services/voice";
import type { WeatherProvider } from "./services/weather";

/** Everything request handlers need, injected so tests can swap the clock, LLM and weather. */
export interface AppContext {
  db: Db;
  dbKind: "pg" | "pglite";
  env: Env;
  log: Logger;
  now: () => Date;
  weather: WeatherProvider;
  /** Null when no Groq key is configured: chat then answers with a setup hint. */
  llm: LlmProvider | null;
  speech: SpeechProvider | null;
}
