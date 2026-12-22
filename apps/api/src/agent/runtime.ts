import { randomUUID } from "node:crypto";
import type {
  CartView,
  ChatEvent,
  ChatUsage,
  GroupOrderView,
  OrderPreview,
  OrderView,
  StoredChatMessage,
  SuggestionsView,
  ToolTraceEntry,
} from "@twiggy/shared";
import { HIGH_VALUE_THRESHOLD } from "@twiggy/shared";
import { and, desc, eq } from "drizzle-orm";
import type { AppContext } from "../context";
import { conversations, messages } from "../db/schema";
import { classifyReply, wantsPreview } from "../domain/confirm";
import { extractConstraints, mergeStated, type StatedConstraints } from "../domain/constraints";
import { stricterDiet } from "../domain/diet";
import { numbersIn, pairSums, unverifiedAmounts } from "../domain/grounding";
import { normalizeDiet } from "../domain/normalize";
import { truncate } from "../domain/text";
import { romanizeHindi } from "../domain/translit";
import { isVagueRequest } from "../domain/vague";
import { notFound } from "../lib/errors";
import { buildCartView } from "../services/cart";
import { type Catalog, loadCatalog, normalizeDishId } from "../services/catalog";
import { preferenceSummary } from "../services/memory";
import { getOrder } from "../services/orders";
import type { UserContext } from "../services/users";
import { compactForModel, GUARDRAIL_CODES, summarize } from "./compact";
import { type LlmMessage, type LlmResponse, LlmUnavailableError } from "./llm";
import { GenieMcpClient, type ToolOutcome } from "./mcpClient";
import { buildContext, SYSTEM_PROMPT, templates } from "./prompts";
import {
  afterOrder,
  detectLang,
  emptyState,
  type GenieState,
  liftsBudget,
  pendingFrom,
  readState,
} from "./state";
import { toLlmTools } from "./tools";
import { consumeChatTurn, recordTokens } from "./usage";

export type Emit = (event: ChatEvent) => void;

/** A tool call as remembered for later turns: the arguments used and the trimmed result. */
export interface ToolLogEntry {
  id: string;
  name: string;
  args: Record<string, unknown>;
  result: string;
}

type Card = StoredChatMessage["cards"][number];
type Actor = "agent" | "genie";

const MAX_LLM_STEPS = 6;
/** Tools whose results carry real dishes and prices: after one of them, replies stream live. */
const LOOKUP_TOOLS = new Set([
  "search_restaurants",
  "get_menu",
  "get_suggestions",
  "get_order_history",
  "view_cart",
  "view_group_order",
  "add_to_cart",
  "update_cart_item",
  "replace_cart_item",
]);
/** A reply that asks the user something, including "let me know which one you'd like". */
const ASKS_USER =
  /\?\s*$|\b(?:let me know|tell me)\b[^.!]*\b(?:which|what|if|whether)\b|\bwhich (?:one|would you)\b/i;
const PRICE_SETS = new WeakMap<Catalog, Set<number>>();

function menuPrices(catalog: Catalog): Set<number> {
  let prices = PRICE_SETS.get(catalog);
  if (!prices) {
    prices = new Set([...catalog.dishById.values()].map((d) => d.price));
    PRICE_SETS.set(catalog, prices);
  }
  return prices;
}
const MAX_TOOL_CALLS = 10;
const HISTORY_MESSAGES = 12;
/** Earlier tool calls are replayed for this many recent assistant messages; older ones keep text only. */
const HISTORY_TOOL_MESSAGES = 2;
const HISTORY_RESULT_CHARS = 900;

const CART_MUTATIONS = new Set([
  "add_to_cart",
  "update_cart_item",
  "replace_cart_item",
  "clear_cart",
  "checkout_group_order",
]);

function num(value: unknown): number | undefined {
  const n = typeof value === "number" ? value : typeof value === "string" ? Number(value) : Number.NaN;
  return Number.isFinite(n) ? n : undefined;
}

/**
 * Adds what the user stated (budget, ETA, allergies, diet) to a tool call's arguments. It only
 * ever tightens what the model asked for, so a limit the user gave is enforced by the server even
 * when the model forgets it.
 */
export function injectStated(
  name: string,
  rawArgs: Record<string, unknown>,
  stated: StatedConstraints,
): { args: Record<string, unknown>; injected: string[] } {
  const args: Record<string, unknown> = { ...rawArgs };
  const injected: string[] = [];

  const avoid = () => {
    const words = [...(stated.avoid_allergens ?? []), ...(stated.avoid_keywords ?? [])];
    if (!words.length) return;
    const current = Array.isArray(args.avoid_allergens) ? args.avoid_allergens.map(String) : [];
    const missing = words.filter((w) => !current.includes(w));
    if (missing.length) {
      args.avoid_allergens = [...current, ...missing];
      injected.push(`avoid ${missing.join(", ")}`);
    }
  };
  const diet = () => {
    const asked = typeof args.diet === "string" ? normalizeDiet(args.diet)?.diet : undefined;
    if (asked) args.diet = asked;
    else delete args.diet;
    if (!stated.diet) return;
    const target = asked ? stricterDiet(asked, stated.diet) : stated.diet;
    if (target !== asked) {
      args.diet = target;
      injected.push(`diet ${target}`);
    }
  };
  const cap = (key: string, limit: number | undefined, label: string) => {
    if (limit === undefined) return;
    const current = num(args[key]);
    if (current === undefined || current > limit) {
      args[key] = limit;
      injected.push(label);
    }
  };

  switch (name) {
    case "search_restaurants":
      avoid();
      diet();
      cap("max_price", stated.max_total, `price ≤ ₹${stated.max_total}`);
      cap("max_eta_minutes", stated.max_eta_minutes, `ETA ≤ ${stated.max_eta_minutes} min`);
      break;
    case "get_menu":
      avoid();
      diet();
      break;
    case "add_to_cart":
    case "replace_cart_item":
    case "preview_order":
      avoid();
      diet();
      cap("max_total", stated.max_total, `total ≤ ₹${stated.max_total}`);
      break;
    case "update_cart_item":
      cap("max_total", stated.max_total, `total ≤ ₹${stated.max_total}`);
      break;
  }
  return { args, injected };
}

function parseArgs(raw: string): Record<string, unknown> {
  try {
    const value = JSON.parse(raw || "{}");
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

function stableKey(name: string, args: Record<string, unknown>): string {
  return `${name}:${JSON.stringify(args, Object.keys(args).sort())}`;
}

function fail(code: string, message: string): ToolOutcome {
  return { ok: false, data: { error: { code, message } } };
}

let lastStamp = 0;
/** Strictly increasing timestamps, so messages written in the same millisecond keep their order. */
function stamp(): Date {
  lastStamp = Math.max(Date.now(), lastStamp + 1);
  return new Date(lastStamp);
}

/** One Genie turn: collects streamed text, tool trace, cards and usage, then persists them. */
class GenieTurn {
  text = "";
  readonly trace: ToolTraceEntry[] = [];
  readonly cards: Card[] = [];
  readonly toolLog: ToolLogEntry[] = [];
  private readonly usage: ChatUsage = {
    llm_calls: 0,
    tool_calls: 0,
    prompt_tokens: 0,
    completion_tokens: 0,
    cached_tokens: 0,
    cost_usd: 0,
    latency_ms: 0,
    models: [],
  };
  private readonly started = Date.now();
  private readonly mcp: GenieMcpClient;
  private allowed = new Set<string>();
  private breakBeforeNext = false;

  constructor(
    private readonly ctx: AppContext,
    private readonly user: UserContext,
    readonly state: GenieState,
    private readonly emit: Emit,
  ) {
    this.mcp = new GenieMcpClient(ctx, user);
  }

  // ---------------------------------------------------------------- output

  say(delta: string) {
    if (!delta) return;
    if (this.breakBeforeNext && this.text.trim()) {
      this.text += "\n\n";
      this.emit({ type: "text", delta: "\n\n" });
    }
    this.breakBeforeNext = false;
    this.text += delta;
    this.emit({ type: "text", delta });
  }

  paragraph(text: string) {
    this.breakBeforeNext = true;
    this.say(text);
  }

  /** Takes back what was said after the first `length` characters, e.g. a draft with a made-up price. */
  retract(length: number) {
    if (this.text.length <= length) return;
    this.text = this.text.slice(0, length);
    this.emit({ type: "text_reset", text: this.text });
  }

  notice(level: "info" | "warning", code: string, message: string) {
    this.cards.push({ kind: "notice", code, message });
    this.emit({ type: "notice", level, code, message });
  }

  showPreview(preview: OrderPreview) {
    this.state.pending = pendingFrom(preview);
    this.cards.push({ kind: "preview", preview });
    this.emit({ type: "preview", preview });
  }

  finalUsage(): ChatUsage {
    return {
      ...this.usage,
      cost_usd: Math.round(this.usage.cost_usd * 1_000_000) / 1_000_000,
      latency_ms: Date.now() - this.started,
    };
  }

  private account(res: LlmResponse) {
    this.usage.llm_calls++;
    this.usage.prompt_tokens += res.usage.prompt;
    this.usage.completion_tokens += res.usage.completion;
    this.usage.cached_tokens += res.usage.cached;
    this.usage.cost_usd += res.costUsd;
    if (!this.usage.models.includes(res.model)) this.usage.models.push(res.model);
  }

  async close() {
    await this.mcp.close();
    const tokens = this.usage.prompt_tokens + this.usage.completion_tokens;
    if (tokens) await recordTokens(this.ctx, this.user.id, tokens).catch(() => {});
  }

  // ---------------------------------------------------------------- tools

  /** Runs one tool through MCP with the user's stated limits injected, and records the trace. */
  async tool(
    name: string,
    rawArgs: Record<string, unknown>,
    actor: Actor,
    callId?: string,
  ): Promise<ToolOutcome> {
    const id = callId ?? `genie_${randomUUID().slice(0, 8)}`;
    const { args, injected } = injectStated(name, rawArgs, this.state.stated);
    const started = Date.now();
    this.emit({ type: "tool_start", id, name, args, actor });

    let outcome: ToolOutcome;
    try {
      if (actor === "agent" && name === "place_order") {
        outcome = fail(
          "NOT_ALLOWED",
          "Orders are placed only when the user says yes to the preview Genie shows. Do not call place_order.",
        );
      } else if (actor === "agent" && !this.allowed.has(name)) {
        outcome = fail("UNKNOWN_TOOL", `There is no tool named ${name}.`);
      } else if (name === "replace_cart_item") {
        outcome = await this.replaceCartItem(args);
      } else {
        outcome = await this.mcp.call(name, args);
      }
    } catch (error) {
      this.ctx.log.warn({ err: error, tool: name }, "genie tool call failed");
      outcome = fail("TOOL_ERROR", "The tool failed unexpectedly. Try again or choose another option.");
    }

    const code = outcome.ok ? null : ((outcome.data?.error?.code as string | undefined) ?? null);
    const entry: ToolTraceEntry = {
      id,
      name,
      args,
      ok: outcome.ok,
      summary: summarize(name, outcome.ok, outcome.data),
      ms: Date.now() - started,
      actor,
      guardrail:
        code && GUARDRAIL_CODES.has(code)
          ? code
          : injected.length
            ? `From your message: ${injected.join("; ")}`
            : null,
    };
    this.trace.push(entry);
    this.usage.tool_calls++;
    this.emit({ type: "tool_end", entry });
    if (name !== "place_order") {
      const result = truncate(
        JSON.stringify(compactForModel(name, outcome.ok, outcome.data)),
        HISTORY_RESULT_CHARS,
      );
      this.toolLog.push({ id, name, args, result });
    }
    return outcome;
  }

  /** Genie's swap helper: remove one dish and add another, restoring the first if the second is refused. */
  private async replaceCartItem(args: Record<string, unknown>): Promise<ToolOutcome> {
    const removeId = normalizeDishId(args.remove_dish_id);
    const addId = normalizeDishId(args.add_dish_id);
    if (!removeId || !addId)
      return fail("VALIDATION_ERROR", "remove_dish_id and add_dish_id must be dish ids like D0001.");
    const cart = await this.mcp.call("view_cart", {});
    const line = ((cart.data?.items ?? []) as CartView["items"]).find((i) => i.dish_id === removeId);
    if (!line) return fail("ITEM_NOT_IN_CART", `${removeId} is not in the cart.`);
    const quantity = num(args.quantity) ?? line.quantity;

    const removed = await this.mcp.call("update_cart_item", { dish_id: removeId, quantity: 0 });
    if (!removed.ok) return removed;
    const added = await this.mcp.call("add_to_cart", {
      dish_id: addId,
      quantity,
      ...(args.max_total !== undefined ? { max_total: args.max_total } : {}),
      ...(args.avoid_allergens !== undefined ? { avoid_allergens: args.avoid_allergens } : {}),
      ...(args.diet !== undefined ? { diet: args.diet } : {}),
    });
    if (!added.ok) {
      await this.mcp.call("add_to_cart", { dish_id: removeId, quantity: line.quantity });
      const error = added.data?.error ?? {};
      return {
        ok: false,
        data: {
          error: { ...error, message: `${error.message ?? "Refused."} ${line.name} is still in the cart.` },
        },
      };
    }
    const newName = added.data?.line?.name ?? addId;
    return {
      ok: true,
      data: { ...added.data, message: `Swapped ${line.name} for ${quantity} × ${newName}.` },
    };
  }

  // ---------------------------------------------------------------- the user's yes / no

  /** The user said yes to the pending preview: code places the order (twice-confirmed above ₹2,000). */
  async confirm() {
    const pending = this.state.pending!;
    const outcome = await this.tool("place_order", { confirmation_id: pending.confirmation_id }, "genie");
    if (outcome.ok) {
      const order = outcome.data as OrderView;
      this.state.pending = null;
      this.state.last_order_id = order.order_id;
      this.state.stated = afterOrder(this.state.stated);
      this.state.clarifications = 0;
      this.cards.push({ kind: "order", order });
      this.emit({ type: "order", order });
      this.emit({ type: "cart", cart: await buildCartView(this.ctx, this.user) });
      this.paragraph(templates.placed(order, this.state.lang));
      return;
    }

    const error = (outcome.data?.error ?? {}) as { code?: string; message?: string };
    if (error.code === "RECONFIRMATION_REQUIRED") {
      pending.reconfirm_prompted = true;
      this.notice("warning", error.code, "Above ₹2,000: a second yes is needed.");
      this.paragraph(templates.reconfirm(pending.total, this.state.lang));
      return;
    }
    if (error.code === "CONFIRMATION_EXPIRED" || error.code === "CART_CHANGED") {
      const fresh = await this.tool("preview_order", {}, "genie");
      if (fresh.ok) {
        const preview = fresh.data as OrderPreview;
        this.showPreview(preview);
        this.paragraph(
          templates.refreshed(error.code === "CONFIRMATION_EXPIRED" ? "expired" : "changed", this.state.lang),
        );
        this.paragraph(templates.previewPrompt(preview, this.state.lang));
        return;
      }
    }
    this.state.pending = null;
    this.paragraph(templates.placeFailed(error.message ?? "unknown error", this.state.lang));
  }

  /**
   * "Show me the preview" or "checkout": code previews the cart without a model call. Returns false
   * when there is nothing to preview (or a stated limit blocks it), so the model can answer instead.
   */
  async previewFromCode(): Promise<boolean> {
    const outcome = await this.tool("preview_order", {}, "genie");
    if (!outcome.ok) return false;
    const preview = outcome.data as OrderPreview;
    this.showPreview(preview);
    this.paragraph(templates.previewPrompt(preview, this.state.lang));
    return true;
  }

  decline() {
    this.state.pending = null;
    this.paragraph(templates.declined(this.state.lang));
  }

  /**
   * "Something nice" names nothing to act on, so code asks the one clarifying question, offering
   * safe picks for the time of day and the weather. Returns false (letting the model answer) if
   * there are too few picks to offer.
   */
  async clarifyFromCode(): Promise<boolean> {
    const outcome = await this.tool("get_suggestions", {}, "genie");
    if (!outcome.ok) return false;
    const view = outcome.data as SuggestionsView;
    const picks = view.suggestions.flatMap((s) => (s.dish ? [s.dish] : [])).slice(0, 3);
    if (picks.length < 2) return false;
    this.paragraph(templates.clarify(view.slot, picks, this.state.lang));
    this.state.clarifications += 1;
    return true;
  }

  // ---------------------------------------------------------------- the model's turn

  async converse(history: LlmMessage[], message: string, signal?: AbortSignal) {
    const { ctx, user, state } = this;
    if (!ctx.llm) {
      this.paragraph(templates.noLlm(state.lang));
      return;
    }
    if (!user.isEval && !(await consumeChatTurn(ctx, user.id, ctx.env.CHAT_DAILY_LIMIT))) {
      this.paragraph(templates.dailyLimit(state.lang));
      this.emit({ type: "error", code: "DAILY_LIMIT", message: templates.dailyLimit(state.lang) });
      return;
    }

    const [listed, cart, prefs, weather, lastOrder] = await Promise.all([
      this.mcp.listTools(),
      buildCartView(ctx, user),
      preferenceSummary(ctx, user).catch(() => null),
      ctx.weather.current(user.profile.city).catch(() => null),
      state.last_order_id
        ? getOrder(ctx, user, state.last_order_id).catch(() => null)
        : Promise.resolve(null),
    ]);
    const tools = toLlmTools(listed);
    this.allowed = new Set(tools.map((t) => t.function.name));
    const prices = menuPrices(await loadCatalog(ctx.db));
    const cheapest = Math.min(...prices);
    // Amounts a reply may mention besides menu prices: totals, limits, the user's numbers, and
    // (added below) every number the tools return this turn.
    const known = [
      cart.total,
      ...cart.items.flatMap((i) => [i.unit_price, i.line_total]),
      lastOrder?.total ?? 0,
      user.profile.defaultBudget ?? 0,
      state.stated.max_total ?? 0,
      HIGH_VALUE_THRESHOLD,
      ...numbersIn(message),
      ...history.flatMap((m) =>
        m.role === "user" && typeof m.content === "string" ? numbersIn(m.content) : [],
      ),
    ];
    const llmMessages: LlmMessage[] = [
      { role: "system", content: SYSTEM_PROMPT },
      ...history,
      {
        role: "system",
        content: buildContext({ user, state, cart, prefs, weather, now: ctx.now(), lastOrder }),
      },
      { role: "user", content: message },
    ];
    // A preview from before is superseded by this exchange; a fresh one is shown if needed.
    state.pending = null;

    let toolCalls = 0;
    let seq = 0;
    let lastMutation = -1;
    let lastPreview = -1;
    let cartChanged = false;
    let preview: OrderPreview | null = null;
    const seen = new Set<string>();
    let lookedUp = false;
    let rechecked = false;
    // Menu prices the tools returned this turn: a reply may add two of them up.
    const resultPrices = new Set<number>();

    for (let step = 0; step < MAX_LLM_STEPS; step++) {
      const lastStep = step === MAX_LLM_STEPS - 1 || toolCalls >= MAX_TOOL_CALLS;
      this.breakBeforeNext = this.text.trim().length > 0;
      const stepStart = this.text.length;
      // Every final reply's ₹ amounts are checked. Until something is looked up this turn the reply
      // is held back, since prices then are likely made up; after a lookup it streams live and is
      // withdrawn if it quotes a price no dish has. Either way the model gets one nudge to fix it.
      const live = lookedUp;
      let draft = "";
      const res = await ctx.llm.complete({
        messages: llmMessages,
        tools,
        toolChoice: lastStep ? "none" : "auto",
        signal,
        onText: (delta) => {
          draft += delta;
          if (live) this.say(delta);
        },
      });
      this.account(res);
      if (!res.toolCalls.length) {
        const invented = live
          ? unverifiedAmounts(draft, prices, [...known, ...pairSums(resultPrices)], cheapest)
          : unverifiedAmounts(draft, prices, known);
        if (invented.length && !rechecked && !lastStep) {
          rechecked = true;
          ctx.log.info({ invented, live }, "reply quoted prices no dish has; asking the model again");
          this.retract(stepStart);
          const amounts = invented.map((n) => `₹${n}`).join(", ");
          llmMessages.push({ role: "assistant", content: draft });
          llmMessages.push({
            role: "system",
            content: live
              ? `Not sent: that reply quoted ${amounts}, which no dish in the tool results costs. Quote only prices and totals the tools returned (call get_menu or search_restaurants again if you need one), then answer again.`
              : `Not sent: that reply mentioned ${amounts}, but nothing was looked up in this turn. Never invent dishes or prices: call search_restaurants (or get_menu) now and answer only from its results.`,
          });
          continue;
        }
        if (!live) this.say(invented.length ? templates.unverified(state.lang) : draft);
        else if (invented.length) ctx.log.warn({ invented }, "reply kept a price no dish has");
        break;
      }
      if (!live) this.say(draft);

      llmMessages.push({ role: "assistant", content: res.content || null, tool_calls: res.toolCalls });
      const notes: string[] = [];
      let previewedThisStep = false;
      let mutated = false;
      let mutationFailed = false;
      let otherTools = false;

      for (const call of res.toolCalls) {
        const name = call.function.name;
        const args = parseArgs(call.function.arguments);
        const note = typeof args.note === "string" ? args.note.trim() : "";
        delete args.note;

        let outcome: ToolOutcome;
        const key = stableKey(name, args);
        if (toolCalls >= MAX_TOOL_CALLS) {
          outcome = fail("TOOL_LIMIT", "Too many tool calls in this turn. Answer with what you have.");
        } else if (seen.has(key) && !CART_MUTATIONS.has(name)) {
          outcome = fail("DUPLICATE_CALL", "You already made this exact call; use its result.");
        } else {
          seen.add(key);
          toolCalls++;
          outcome = await this.tool(name, args, "agent", call.id);
          if (outcome.ok && LOOKUP_TOOLS.has(name)) lookedUp = true;
        }
        const content = JSON.stringify(compactForModel(name, outcome.ok, outcome.data));
        llmMessages.push({ role: "tool", tool_call_id: call.id, content });
        if (outcome.ok) {
          for (const n of numbersIn(content)) {
            known.push(n);
            if (prices.has(n)) resultPrices.add(n);
          }
        }

        seq++;
        if (CART_MUTATIONS.has(name)) {
          mutated = true;
          if (outcome.ok) {
            cartChanged = true;
            lastMutation = seq;
            this.emit({
              type: "cart",
              cart: (name === "clear_cart" ? outcome.data : outcome.data.cart) as CartView,
            });
            if (note) notes.push(note);
          } else {
            mutationFailed = true;
          }
        } else {
          otherTools = true;
        }
        if (name === "start_group_order" && outcome.ok) {
          const group = outcome.data.group as GroupOrderView;
          this.cards.push({ kind: "group", group });
          this.emit({ type: "group", group });
        }
        if (name === "preview_order" && outcome.ok) {
          preview = outcome.data as OrderPreview;
          lastPreview = seq;
          previewedThisStep = true;
        }
      }

      // The model already said what to tell the user, or asked for the preview itself: Genie shows
      // the preview now instead of spending another model call on a reply.
      if (mutated && !mutationFailed && !otherTools && notes.length) {
        if (!this.text.trim()) this.paragraph(notes.join(" "));
        break;
      }
      if (previewedThisStep && !mutationFailed) break;
    }

    if (cartChanged && lastPreview < lastMutation) {
      const fresh = await this.tool("preview_order", {}, "genie");
      preview = fresh.ok ? (fresh.data as OrderPreview) : null;
      const code = fresh.data?.error?.code as string | undefined;
      if (!fresh.ok && code && code !== "CART_EMPTY") this.notice("warning", code, fresh.data.error.message);
    }
    if (preview) {
      this.showPreview(preview);
      this.paragraph(templates.previewPrompt(preview, state.lang));
    }
    if (!this.text.trim()) this.paragraph(templates.stuck(state.lang));

    if (cartChanged) state.clarifications = 0;
    else if (!preview && ASKS_USER.test(this.text.trim())) state.clarifications += 1;
  }
}

// ---------------------------------------------------------------- conversations

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function openConversation(
  ctx: AppContext,
  user: UserContext,
  id: string | null | undefined,
  first: string,
) {
  if (id) {
    const [row] = UUID.test(id)
      ? await ctx.db
          .select()
          .from(conversations)
          .where(and(eq(conversations.id, id), eq(conversations.userId, user.id)))
          .limit(1)
      : [];
    if (!row) throw notFound("CONVERSATION_NOT_FOUND", "No such conversation.");
    return row;
  }
  const [row] = await ctx.db
    .insert(conversations)
    .values({ userId: user.id, title: truncate(first.replace(/\s+/g, " "), 60), state: emptyState() })
    .returning();
  return row!;
}

/** Recent messages as model input; tool calls are replayed only for the latest assistant messages. */
async function loadHistory(ctx: AppContext, conversationId: string): Promise<LlmMessage[]> {
  const rows = await ctx.db
    .select({ role: messages.role, content: messages.content, toolLog: messages.toolLog })
    .from(messages)
    .where(eq(messages.conversationId, conversationId))
    .orderBy(desc(messages.createdAt))
    .limit(HISTORY_MESSAGES);
  rows.reverse();
  const assistantAt = rows.flatMap((r, i) => (r.role === "assistant" ? [i] : []));
  const replay = new Set(assistantAt.slice(-HISTORY_TOOL_MESSAGES));

  const out: LlmMessage[] = [];
  rows.forEach((row, i) => {
    if (row.role === "user") {
      out.push({ role: "user", content: row.content });
      return;
    }
    const log = Array.isArray(row.toolLog) ? (row.toolLog as ToolLogEntry[]) : [];
    if (replay.has(i) && log.length) {
      out.push({
        role: "assistant",
        content: null,
        tool_calls: log.map((l) => ({
          id: l.id,
          type: "function" as const,
          function: { name: l.name, arguments: JSON.stringify(l.args) },
        })),
      });
      for (const l of log) out.push({ role: "tool", tool_call_id: l.id, content: l.result });
    }
    out.push({ role: "assistant", content: row.content || "…" });
  });
  while (out.length && out[0]!.role !== "user") out.shift();
  return out;
}

export interface TurnInput {
  conversationId?: string | null;
  message: string;
  signal?: AbortSignal;
}

/**
 * Runs one chat turn and streams it through `emit`. A yes or no to a pending preview is handled
 * by code alone; anything else goes to the model, whose tool calls run through MCP.
 */
export async function runTurn(
  ctx: AppContext,
  user: UserContext,
  input: TurnInput,
  emit: Emit,
): Promise<{ conversationId: string; messageId: string; text: string }> {
  const message = input.message.trim();
  const conversation = await openConversation(ctx, user, input.conversationId, message);
  const history = await loadHistory(ctx, conversation.id);
  await ctx.db
    .insert(messages)
    .values({ conversationId: conversation.id, role: "user", content: message, createdAt: stamp() });
  const messageId = randomUUID();
  emit({ type: "meta", conversation_id: conversation.id, message_id: messageId });

  const state = readState(conversation.state);
  // The rule-based parts read Latin script; Hindi typed or transcribed in Devanagari is romanized first.
  const ruleText = romanizeHindi(message);
  state.lang = detectLang(ruleText, state.lang);
  state.stated = mergeStated(state.stated, extractConstraints(ruleText));
  if (liftsBudget(ruleText)) delete state.stated.max_total;

  const turn = new GenieTurn(ctx, user, state, emit);
  try {
    const intent = state.pending ? classifyReply(ruleText) : "other";
    if (intent === "yes") await turn.confirm();
    else if (intent === "no") turn.decline();
    else if (state.clarifications === 0 && isVagueRequest(ruleText) && (await turn.clarifyFromCode())) {
      // Asked the one clarifying question in code.
    } else if (!(wantsPreview(ruleText) && (await turn.previewFromCode()))) {
      await turn.converse(history, message, input.signal);
    }
  } catch (error) {
    if (error instanceof LlmUnavailableError) {
      const text = templates.busy(error.retryAfterSeconds, state.lang);
      turn.paragraph(text);
      emit({ type: "error", code: "LLM_BUSY", message: text, retry_after_seconds: error.retryAfterSeconds });
    } else if (input.signal?.aborted) {
      turn.paragraph("(stopped)");
    } else {
      ctx.log.error({ err: error }, "genie turn failed");
      turn.paragraph(templates.stuck(state.lang));
      emit({ type: "error", code: "INTERNAL_ERROR", message: "Something went wrong while answering." });
    }
  } finally {
    await turn.close();
  }

  const usage = turn.finalUsage();
  await ctx.db.insert(messages).values({
    id: messageId,
    conversationId: conversation.id,
    role: "assistant",
    content: turn.text.trim() || "…",
    toolLog: turn.toolLog,
    trace: turn.trace,
    cards: turn.cards,
    usage,
    createdAt: stamp(),
  });
  await ctx.db
    .update(conversations)
    .set({ state: turn.state, updatedAt: new Date() })
    .where(eq(conversations.id, conversation.id));
  emit({ type: "done", usage });
  return { conversationId: conversation.id, messageId, text: turn.text.trim() };
}
