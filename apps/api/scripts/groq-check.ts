/**
 * Checks the Groq setup: the key works, the configured models are served, and each chat model
 * returns a tool call with the request parameters Genie uses. Costs one tiny request per model.
 *
 *   pnpm groq:check            # all configured chat models
 *   pnpm groq:check --list     # only list models, no completions
 */
import Groq from "groq-sdk";
import { groqRouter } from "../src/agent/llm";
import { loadEnv } from "../src/config/env";

const env = loadEnv();
if (!env.GROQ_API_KEY) {
  console.error("GROQ_API_KEY is not set (apps/api/.env).");
  process.exit(1);
}

const groq = new Groq({ apiKey: env.GROQ_API_KEY });
const list = await groq.models.list();
const served = new Set(list.data.map((m) => m.id));
console.log("Configured models:");
for (const id of [...env.groqModels, env.GROQ_STT_MODEL, env.GROQ_TTS_MODEL]) {
  console.log(`  ${served.has(id) ? "ok     " : "MISSING"} ${id}`);
}

if (!process.argv.includes("--list")) {
  console.log("\nTool-call check:");
  for (const model of env.groqModels.filter((m) => served.has(m))) {
    const router = groqRouter(env.GROQ_API_KEY, [model]);
    try {
      const res = await router.complete({
        messages: [
          { role: "system", content: "You are a food ordering assistant. Use tools to look things up." },
          { role: "user", content: "Find me a spicy veg dish in Pune under 300 rupees." },
        ],
        tools: [
          {
            type: "function",
            function: {
              name: "search_restaurants",
              description: "Search restaurants and dishes.",
              parameters: {
                type: "object",
                properties: {
                  query: { type: "string" },
                  city: { type: "string" },
                  max_price: { type: "number" },
                  spice_min: { type: "integer" },
                },
                additionalProperties: false,
              },
            },
          },
        ],
        maxTokens: 300,
      });
      const calls = res.toolCalls.map((c) => `${c.function.name}(${c.function.arguments})`).join(", ");
      console.log(
        `  ok      ${model}: ${calls || `text: ${res.content.slice(0, 80)}`} | tokens in ${res.usage.prompt} (cached ${res.usage.cached}) out ${res.usage.completion} | ${res.latencyMs} ms`,
      );
    } catch (error) {
      console.log(`  FAILED  ${model}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}
