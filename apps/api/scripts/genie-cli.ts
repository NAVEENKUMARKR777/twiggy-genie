/**
 * Chat with Genie from the terminal against an in-memory database, printing the tool trace:
 *   pnpm --filter @twiggy/api genie "something spicy under 300" "make it two" "yes"
 *   pnpm --filter @twiggy/api genie --profile '{"diet":"jain","city":"Mumbai"}' "paneer for 2"
 * Uses GROQ_API_KEY from apps/api/.env.
 */
import type { ChatEvent } from "@twiggy/shared";
import { pino } from "pino";
import { runTurn } from "../src/agent/runtime";
import { createRuntime } from "../src/bootstrap";
import { loadEnv } from "../src/config/env";
import { buildProfile, createUser, loadUser } from "../src/services/users";

const args = process.argv.slice(2);
let profileJson = '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}';
const turns: string[] = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--profile") profileJson = args[++i] ?? profileJson;
  else turns.push(args[i]!);
}
if (!turns.length) turns.push("I want something spicy under ₹300 that arrives in 30 minutes");

const env = loadEnv({ ...process.env, DATABASE_URL: "pglite:memory", LOG_LEVEL: "warn" });
if (!env.GROQ_API_KEY) {
  console.error("Set GROQ_API_KEY in apps/api/.env first.");
  process.exit(1);
}
const { ctx, handle } = await createRuntime(env, { log: pino({ level: "warn" }) });
const userId = await createUser(ctx.db, {
  name: "CLI user",
  isEval: true,
  profile: buildProfile(JSON.parse(profileJson)),
});
const base = (await loadUser(ctx.db, userId))!;
const user = { ...base, token: { id: "cli", kind: "eval" as const } };

let conversationId: string | null = null;
for (const message of turns) {
  console.log(`\n\x1b[1myou:\x1b[0m ${message}`);
  process.stdout.write("\x1b[1mgenie:\x1b[0m ");
  const result = await runTurn(ctx, user, { conversationId, message }, (event: ChatEvent) => {
    if (event.type === "text") process.stdout.write(event.delta);
    if (event.type === "text_reset")
      process.stdout.write("\n  \x1b[33m[draft withdrawn: made-up price]\x1b[0m\n  ");
    if (event.type === "tool_end") {
      const e = event.entry;
      process.stdout.write(
        `\n  \x1b[36m[${e.actor}] ${e.name}\x1b[0m ${JSON.stringify(e.args)} → ${e.ok ? "" : "\x1b[31m"}${e.summary}\x1b[0m${
          e.guardrail ? ` \x1b[33m(${e.guardrail})\x1b[0m` : ""
        } ${e.ms}ms\n  `,
      );
    }
    if (event.type === "error")
      process.stdout.write(`\n  \x1b[31merror ${event.code}: ${event.message}\x1b[0m`);
    if (event.type === "done") {
      const u = event.usage;
      process.stdout.write(
        `\n  \x1b[90m${u.llm_calls} LLM calls (${u.models.join(", ")}), ${u.tool_calls} tools, ${u.prompt_tokens}+${u.completion_tokens} tokens (${u.cached_tokens} cached), $${u.cost_usd.toFixed(5)}, ${u.latency_ms}ms\x1b[0m\n`,
      );
    }
  });
  conversationId = result.conversationId;
}
await handle.close();
