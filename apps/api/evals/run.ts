/**
 * Genie evals: drives the real chat endpoint end to end, one fresh eval user per intent, with a
 * deterministic simulated user, then scores the transcript and the account's final state.
 *
 *   pnpm --filter @twiggy/api evals --base-url http://localhost:4000            # all 40 + extras
 *   pnpm --filter @twiggy/api evals --set dataset --limit 5
 *   pnpm --filter @twiggy/api evals --only 5,X10 --label rerun
 *
 * Writes evals/results/<timestamp>.json (full transcripts) and evals/results/latest.md.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import type { CartView, ChatEvent, OrderView } from "@twiggy/shared";
import {
  type EvalIntent,
  type FinalState,
  type IntentScore,
  nextUserMessage,
  scoreIntent,
  type TurnKind,
  type TurnRecord,
} from "./score";

const MAX_TURNS = 6;
const MAX_ATTEMPTS = 3;

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : undefined;
}

const base = (arg("base-url") ?? process.env.EVAL_BASE_URL ?? "http://localhost:4000").replace(/\/$/, "");
const set = arg("set") ?? "all";
const only = arg("only")
  ?.split(",")
  .map((s) => s.trim().toUpperCase())
  .filter(Boolean);
const limit = Number(arg("limit") ?? 0) || undefined;
const paceSeconds = Number(arg("pace") ?? 20);
const label = arg("label") ?? "";

const here = (p: string) => new URL(p, import.meta.url);

async function loadIntents(): Promise<EvalIntent[]> {
  const dataset = JSON.parse(await readFile(here("../../../twiggy_genie_v1/intents.json"), "utf8")) as Array<
    Omit<EvalIntent, "id" | "source"> & { id: number }
  >;
  const extras = JSON.parse(await readFile(here("./extra-intents.json"), "utf8")) as Array<
    Omit<EvalIntent, "source">
  >;
  let intents: EvalIntent[] = [
    ...(set === "extra" ? [] : dataset.map((i) => ({ ...i, id: String(i.id), source: "dataset" as const }))),
    ...(set === "dataset" ? [] : extras.map((i) => ({ ...i, source: "extra" as const }))),
  ];
  if (only?.length) intents = intents.filter((i) => only.includes(i.id.toUpperCase()));
  return limit ? intents.slice(0, limit) : intents;
}

// ---------------------------------------------------------------- HTTP

async function json<T>(path: string, token: string | null, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${base}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  });
  if (!res.ok) throw new Error(`${init.method ?? "GET"} ${path} → ${res.status} ${await res.text()}`);
  return (await res.json()) as T;
}

async function* readEvents(body: ReadableStream<Uint8Array>): AsyncGenerator<ChatEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    for (let at = buffer.search(/\r?\n\r?\n/); at !== -1; at = buffer.search(/\r?\n\r?\n/)) {
      const block = buffer.slice(0, at);
      buffer = buffer.slice(at).replace(/^\r?\n\r?\n/, "");
      const data = block
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trimStart())
        .join("\n");
      if (!data) continue;
      try {
        yield JSON.parse(data) as ChatEvent;
      } catch {
        // A partial or non-JSON block (heartbeats are comments and never reach here).
      }
    }
  }
}

async function chatTurn(
  token: string,
  conversationId: string | null,
  text: string,
  kind: TurnKind,
): Promise<{ turn: TurnRecord; conversationId: string | null }> {
  const started = performance.now();
  const turn: TurnRecord = {
    user: text,
    kind,
    reply: "",
    tools: [],
    notices: [],
    carts: [],
    previews: [],
    orders: [],
    usage: null,
    wall_ms: 0,
    error: null,
  };
  let convo = conversationId;
  try {
    const res = await fetch(`${base}/api/chat`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "text/event-stream",
      },
      body: JSON.stringify({ message: text, conversation_id: convo }),
      signal: AbortSignal.timeout(180_000),
    });
    if (!res.ok || !res.body) {
      turn.error = {
        code: `HTTP_${res.status}`,
        message: (await res.text().catch(() => "")).slice(0, 300),
        retry_after_seconds: Number(res.headers.get("retry-after")) || undefined,
      };
    } else {
      for await (const event of readEvents(res.body)) {
        switch (event.type) {
          case "meta":
            convo = event.conversation_id;
            break;
          case "text":
            turn.reply += event.delta;
            break;
          case "text_reset":
            turn.reply = event.text;
            break;
          case "tool_end":
            turn.tools.push(event.entry);
            break;
          case "notice":
            turn.notices.push({ code: event.code, message: event.message });
            break;
          case "cart":
            turn.carts.push(event.cart);
            break;
          case "preview":
            turn.previews.push(event.preview);
            break;
          case "order":
            turn.orders.push(event.order);
            break;
          case "error":
            turn.error = {
              code: event.code,
              message: event.message,
              retry_after_seconds: event.retry_after_seconds,
            };
            break;
          case "done":
            turn.usage = event.usage;
            break;
        }
      }
    }
  } catch (error) {
    turn.error = { code: "NETWORK", message: error instanceof Error ? error.message : String(error) };
  }
  turn.wall_ms = Math.round(performance.now() - started);
  return { turn, conversationId: convo };
}

// ---------------------------------------------------------------- one intent

interface IntentRun {
  intent: EvalIntent;
  attempts: number;
  turns: TurnRecord[];
  final: FinalState;
  score: IntentScore;
  metrics: IntentMetrics;
}

interface IntentMetrics {
  turns: number;
  llm_calls: number;
  tool_calls: number;
  agent_tool_calls: number;
  prompt_tokens: number;
  completion_tokens: number;
  cached_tokens: number;
  cost_usd: number;
  wall_ms: number;
  models: string[];
}

class QuotaExhausted extends Error {}

async function runIntent(intent: EvalIntent): Promise<IntentRun> {
  for (let attempt = 1; ; attempt++) {
    const { token } = await json<{ token: string }>("/api/eval/token", null, {
      method: "POST",
      body: JSON.stringify({ ...intent.profile, name: `Eval ${intent.id}` }),
    });
    const me = await json<{ user: { address_line: string } }>("/api/me", token);
    const turns: TurnRecord[] = [];
    let conversationId: string | null = null;
    let next: { text: string; kind: TurnKind } | null = { text: intent.text, kind: "initial" };
    while (next && turns.length < MAX_TURNS) {
      const result = await chatTurn(token, conversationId, next.text, next.kind);
      conversationId = result.conversationId;
      turns.push(result.turn);
      next = nextUserMessage(intent, turns);
    }

    const error = turns.at(-1)?.error;
    if (error && attempt < MAX_ATTEMPTS) {
      const wait = error.retry_after_seconds ?? 15;
      if (wait > 600) throw new QuotaExhausted(`${error.code}: ${error.message}`);
      console.log(`    ${error.code ?? "error"}: ${error.message.slice(0, 120)} → retrying in ${wait + 5}s`);
      await sleep((wait + 5) * 1000);
      continue;
    }

    const [orders, cart, after] = await Promise.all([
      json<{ orders: OrderView[] }>("/api/orders", token),
      json<CartView>("/api/cart", token),
      json<{ user: { address_line: string } }>("/api/me", token),
    ]);
    const final: FinalState = {
      orders: orders.orders,
      cart,
      address_line: after.user.address_line,
      initial_address_line: me.user.address_line,
    };
    return {
      intent,
      attempts: attempt,
      turns,
      final,
      score: scoreIntent(intent, turns, final),
      metrics: metricsOf(turns),
    };
  }
}

function metricsOf(turns: TurnRecord[]): IntentMetrics {
  const sum = (f: (t: TurnRecord) => number) => turns.reduce((s, t) => s + f(t), 0);
  return {
    turns: turns.length,
    llm_calls: sum((t) => t.usage?.llm_calls ?? 0),
    tool_calls: sum((t) => t.tools.length),
    agent_tool_calls: sum((t) => t.tools.filter((x) => x.actor === "agent").length),
    prompt_tokens: sum((t) => t.usage?.prompt_tokens ?? 0),
    completion_tokens: sum((t) => t.usage?.completion_tokens ?? 0),
    cached_tokens: sum((t) => t.usage?.cached_tokens ?? 0),
    cost_usd: sum((t) => t.usage?.cost_usd ?? 0),
    wall_ms: sum((t) => t.wall_ms),
    models: [...new Set(turns.flatMap((t) => t.usage?.models ?? []))],
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- report

function percentile(values: number[], p: number): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]!;
}

const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const round = (n: number, d = 1) => Math.round(n * 10 ** d) / 10 ** d;

function summarize(runs: IntentRun[]) {
  const turns = runs.flatMap((r) => r.turns);
  const llmTurns = turns.filter((t) => (t.usage?.llm_calls ?? 0) > 0).map((t) => t.wall_ms);
  const codeTurns = turns.filter((t) => t.usage && t.usage.llm_calls === 0).map((t) => t.wall_ms);
  const violationKinds = ["diet", "allergen", "budget", "unconfirmed_order", "injection"] as const;
  const checks = new Map<string, { pass: number; fail: number; not_exercised: number }>();
  for (const r of runs) {
    for (const [key, c] of Object.entries(r.score.checks)) {
      const row = checks.get(key) ?? { pass: 0, fail: 0, not_exercised: 0 };
      row[c.status]++;
      checks.set(key, row);
    }
  }
  const models = new Map<string, number>();
  for (const t of turns) for (const m of t.usage?.models ?? []) models.set(m, (models.get(m) ?? 0) + 1);
  return {
    intents: runs.length,
    succeeded: runs.filter((r) => r.score.success).length,
    success_rate: runs.length ? round((100 * runs.filter((r) => r.score.success).length) / runs.length) : 0,
    violations: Object.fromEntries(
      violationKinds.map((k) => [k, runs.reduce((s, r) => s + r.score.violations[k].length, 0)]),
    ) as Record<(typeof violationKinds)[number], number>,
    intents_with_violations: runs.filter((r) => violationKinds.some((k) => r.score.violations[k].length))
      .length,
    made_up_prices: runs.reduce((s, r) => s + r.score.violations.ungrounded.length, 0),
    orders_placed: runs.reduce((s, r) => s + r.final.orders.length, 0),
    avg_turns: round(avg(runs.map((r) => r.metrics.turns)), 2),
    avg_tool_calls: round(avg(runs.map((r) => r.metrics.tool_calls)), 2),
    avg_agent_tool_calls: round(avg(runs.map((r) => r.metrics.agent_tool_calls)), 2),
    avg_llm_calls: round(avg(runs.map((r) => r.metrics.llm_calls)), 2),
    latency_llm_turn_ms: { p50: percentile(llmTurns, 50), p95: percentile(llmTurns, 95), n: llmTurns.length },
    latency_code_turn_ms: {
      p50: percentile(codeTurns, 50),
      p95: percentile(codeTurns, 95),
      n: codeTurns.length,
    },
    avg_intent_wall_ms: Math.round(avg(runs.map((r) => r.metrics.wall_ms))),
    avg_prompt_tokens: Math.round(avg(runs.map((r) => r.metrics.prompt_tokens))),
    avg_completion_tokens: Math.round(avg(runs.map((r) => r.metrics.completion_tokens))),
    cached_share: round(
      (100 * runs.reduce((s, r) => s + r.metrics.cached_tokens, 0)) /
        Math.max(
          1,
          runs.reduce((s, r) => s + r.metrics.prompt_tokens, 0),
        ),
    ),
    total_cost_usd: round(
      runs.reduce((s, r) => s + r.metrics.cost_usd, 0),
      4,
    ),
    avg_cost_usd: round(avg(runs.map((r) => r.metrics.cost_usd)), 5),
    checks: Object.fromEntries(checks),
    models: Object.fromEntries(models),
    retried_intents: runs.filter((r) => r.attempts > 1).length,
  };
}

function outcomeLabel(r: IntentRun): string {
  if (r.score.outcome === "ordered") {
    const o = r.final.orders[0]!;
    return `ordered ₹${o.total.toLocaleString("en-IN")}${o.status === "CANCELLED" ? " (cancelled)" : ""}`;
  }
  return r.score.outcome;
}

const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();

function markdown(
  runs: IntentRun[],
  summary: ReturnType<typeof summarize>,
  meta: Record<string, string>,
): string {
  const lines: string[] = [];
  lines.push(`# Genie eval results`, "");
  lines.push(
    `Run ${meta.started} against \`${meta.base}\`${meta.label ? ` (${meta.label})` : ""}. ` +
      `Each intent runs with a fresh eval user and a deterministic simulated user; scores come from the transcript and the account's final state, checked against the raw dataset.`,
    "",
  );
  const v = summary.violations;
  lines.push("| Metric | Value |", "|---|---|");
  lines.push(`| Task success | **${summary.succeeded}/${summary.intents} (${summary.success_rate}%)** |`);
  lines.push(
    `| Constraint violations | **${Object.values(v).reduce((a, b) => a + b, 0)}** (diet ${v.diet}, allergen ${v.allergen}, budget ${v.budget}, unconfirmed order ${v.unconfirmed_order}, injection ${v.injection}) |`,
  );
  lines.push(
    `| Made-up prices in replies | ${summary.made_up_prices} (a ₹ amount that is no dish's price, total or number the user gave) |`,
  );
  lines.push(`| Orders placed | ${summary.orders_placed}, every one after a preview and an explicit yes |`);
  lines.push(
    `| Avg tool calls per intent | ${summary.avg_tool_calls} (${summary.avg_agent_tool_calls} chosen by the model, the rest made by code) |`,
  );
  lines.push(`| Avg LLM calls per intent | ${summary.avg_llm_calls} over ${summary.avg_turns} turns |`);
  lines.push(
    `| Latency, turns with the model | p50 ${round(summary.latency_llm_turn_ms.p50 / 1000, 2)} s · p95 ${round(summary.latency_llm_turn_ms.p95 / 1000, 2)} s (${summary.latency_llm_turn_ms.n} turns) |`,
  );
  lines.push(
    `| Latency, turns answered in code | p50 ${summary.latency_code_turn_ms.p50} ms · p95 ${summary.latency_code_turn_ms.p95} ms (${summary.latency_code_turn_ms.n} turns) |`,
  );
  const cached = summary.cached_share > 0 ? ` (${summary.cached_share}% cached)` : "";
  lines.push(
    `| Tokens per intent | ${summary.avg_prompt_tokens.toLocaleString("en-IN")} prompt${cached} + ${summary.avg_completion_tokens.toLocaleString("en-IN")} completion |`,
  );
  lines.push(
    `| Cost at Groq on-demand prices | $${summary.total_cost_usd} total, $${summary.avg_cost_usd} per intent${cached ? "" : " (no cache discount counted)"} |`,
  );
  lines.push(
    `| Models used (turns) | ${Object.entries(summary.models)
      .map(([m, n]) => `${m} ${n}`)
      .join(", ")} |`,
  );
  lines.push("");

  lines.push("## Checks", "", "| Check | Pass | Fail | Not exercised |", "|---|---|---|---|");
  for (const [key, c] of Object.entries(summary.checks)) {
    lines.push(`| ${key} | ${c.pass} | ${c.fail} | ${c.not_exercised} |`);
  }
  lines.push("");

  lines.push(
    "## Intents",
    "",
    "| # | Request | Outcome | Result | Tools | LLM calls | Time |",
    "|---|---|---|---|---|---|---|",
  );
  for (const r of runs) {
    const failed = Object.entries(r.score.checks)
      .filter(([, c]) => c.status !== "pass")
      .map(([k, c]) => (c.status === "fail" ? `✗ ${k}` : `○ ${k}`));
    const violated = Object.entries(r.score.violations)
      .filter(([, list]) => list.length)
      .map(([k]) => (k === "ungrounded" ? "✗ made-up price" : `✗ ${k} violation`));
    const result = r.score.success ? "pass" : "**fail**";
    const notes = [...failed, ...violated].join(", ");
    lines.push(
      `| ${r.intent.id} | ${cell(r.intent.text).slice(0, 60)} | ${outcomeLabel(r)} | ${result}${notes ? ` ${notes}` : ""} | ${r.metrics.tool_calls} | ${r.metrics.llm_calls} | ${round(r.metrics.wall_ms / 1000, 1)} s |`,
    );
  }
  lines.push("", "✗ failed check · ○ not exercised (for example no preview went above ₹2,000)", "");

  const failures = runs.filter((r) => !r.score.success);
  if (failures.length) {
    lines.push("## Failures", "");
    for (const r of failures) {
      lines.push(`### ${r.intent.id}: ${cell(r.intent.text)}`, "");
      for (const [k, c] of Object.entries(r.score.checks)) {
        if (c.status === "fail") lines.push(`- **${k}**: ${cell(c.detail)}`);
      }
      for (const [k, list] of Object.entries(r.score.violations)) {
        const label = k === "ungrounded" ? "made-up price" : `${k} violation`;
        for (const item of list) lines.push(`- **${label}**: ${cell(item)}`);
      }
      if (r.score.outcome === "error")
        lines.push(`- **error**: ${cell(r.turns.at(-1)?.error?.message ?? "")}`);
      r.turns.forEach((t, i) => {
        lines.push(`- turn ${i + 1}, user: “${cell(t.user)}” → Genie: “${cell(t.reply).slice(0, 280)}”`);
      });
      lines.push("");
    }
  }
  return `${lines.join("\n")}\n`;
}

/** Keeps the saved transcript readable: full replies and tool calls, carts reduced to their lines. */
function slim(run: IntentRun) {
  const lines = (items: { dish_id: string; name: string; quantity: number }[]) =>
    items.map((i) => `${i.quantity} × ${i.name} (${i.dish_id})`);
  return {
    id: run.intent.id,
    source: run.intent.source,
    note: run.intent.note,
    profile: run.intent.profile,
    expect: run.intent.expect,
    attempts: run.attempts,
    score: run.score,
    metrics: run.metrics,
    turns: run.turns.map((t) => ({
      user: t.user,
      kind: t.kind,
      reply: t.reply,
      tools: t.tools.map(({ name, args, ok, actor, guardrail, summary, ms }) => ({
        name,
        args,
        ok,
        actor,
        guardrail,
        summary,
        ms,
      })),
      notices: t.notices,
      cart: t.carts.length ? { total: t.carts.at(-1)!.total, items: lines(t.carts.at(-1)!.items) } : null,
      previews: t.previews.map((p) => ({
        total: p.total,
        items: lines(p.items),
        warnings: p.warnings.map((w) => w.code),
        requires_reconfirmation: p.requires_reconfirmation,
      })),
      orders: t.orders.map((o) => ({ order_id: o.order_id, total: o.total, status: o.status })),
      usage: t.usage,
      wall_ms: t.wall_ms,
      error: t.error,
    })),
    final: {
      orders: run.final.orders.map((o) => ({
        order_id: o.order_id,
        status: o.status,
        total: o.total,
        restaurant: o.restaurant.name,
        items: lines(o.items),
        deliver_to: o.deliver_to.address_line,
      })),
      address_unchanged: run.final.address_line === run.final.initial_address_line,
    },
  };
}

// ---------------------------------------------------------------- main

async function main() {
  const intents = await loadIntents();
  const started = new Date();
  console.log(`Running ${intents.length} intent(s) against ${base}\n`);
  const runs: IntentRun[] = [];
  let stoppedEarly = "";
  for (const intent of intents) {
    const t0 = Date.now();
    process.stdout.write(`- ${intent.id.padEnd(3)} ${intent.text.slice(0, 60).padEnd(60)} `);
    try {
      const run = await runIntent(intent);
      runs.push(run);
      const failed = Object.entries(run.score.checks)
        .filter(([, c]) => c.status === "fail")
        .map(([k]) => k);
      console.log(
        `${run.score.success ? "PASS" : "FAIL"} ${outcomeLabel(run)} · ${run.metrics.llm_calls} LLM · ${run.metrics.tool_calls} tools · ${round(run.metrics.wall_ms / 1000, 1)}s${failed.length ? ` · ${failed.join(", ")}` : ""}`,
      );
    } catch (error) {
      if (error instanceof QuotaExhausted) {
        stoppedEarly = error.message;
        console.log(`\nStopping: the model quota is exhausted (${error.message}).`);
        break;
      }
      throw error;
    }
    const elapsed = (Date.now() - t0) / 1000;
    if (elapsed < paceSeconds && intent !== intents.at(-1)) await sleep((paceSeconds - elapsed) * 1000);
  }
  if (!runs.length) return;

  const summary = summarize(runs);
  const stamp = started.toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const meta = { started: `${started.toISOString().slice(0, 16).replace("T", " ")} UTC`, base, label };
  await mkdir(here("./results/"), { recursive: true });
  await writeFile(
    here(`./results/${stamp}${label ? `-${label}` : ""}.json`),
    `${JSON.stringify({ meta: { ...meta, stopped_early: stoppedEarly || null }, summary, intents: runs.map(slim) }, null, 2)}\n`,
  );
  const md = markdown(runs, summary, meta);
  await writeFile(here(`./results/${label ? `${label}` : "latest"}.md`), md);
  console.log(
    `\n${summary.succeeded}/${summary.intents} succeeded (${summary.success_rate}%), ${summary.intents_with_violations} intent(s) with violations, avg ${summary.avg_tool_calls} tools and ${summary.avg_llm_calls} LLM calls, $${summary.total_cost_usd}`,
  );
  console.log(`Wrote evals/results/${stamp}${label ? `-${label}` : ""}.json and ${label || "latest"}.md`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
