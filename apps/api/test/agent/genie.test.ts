import type { ChatEvent } from "@twiggy/shared";
import { eq } from "drizzle-orm";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  type LlmProvider,
  type LlmRequest,
  type LlmResponse,
  LlmUnavailableError,
} from "../../src/agent/llm";
import { injectStated } from "../../src/agent/runtime";
import { RAW_DISHES } from "../../src/data/dataset";
import { orders } from "../../src/db/schema";
import { auth, evalUser, findDish, startTestApp, type TestApp } from "../helpers";

type Step = (req: LlmRequest) => {
  content?: string;
  toolCalls?: Array<{ name: string; args: Record<string, unknown> }>;
};

/** A stand-in model that plays back a script, so the agent loop can be tested deterministically. */
class ScriptedLlm implements LlmProvider {
  requests: LlmRequest[] = [];
  private steps: Step[] = [];
  failWith: Error | null = null;

  script(...steps: Step[]) {
    this.steps = steps;
    this.requests = [];
    this.failWith = null;
  }

  models() {
    return ["scripted"];
  }

  async complete(req: LlmRequest): Promise<LlmResponse> {
    if (this.failWith) throw this.failWith;
    this.requests.push({ ...req, messages: [...req.messages] });
    const step = this.steps.shift();
    if (!step) throw new Error("the scripted model ran out of steps");
    const out = step(req);
    if (out.content) req.onText?.(out.content);
    return {
      content: out.content ?? "",
      toolCalls: (out.toolCalls ?? []).map((c, i) => ({
        id: `call_${this.requests.length}_${i}`,
        type: "function" as const,
        function: { name: c.name, arguments: JSON.stringify(c.args) },
      })),
      finishReason: out.toolCalls?.length ? "tool_calls" : "stop",
      model: "scripted",
      usage: { prompt: 1000, completion: 50, cached: 600 },
      costUsd: 0.0004,
      latencyMs: 5,
    };
  }
}

const say =
  (content: string): Step =>
  () => ({ content });
const use =
  (name: string, args: Record<string, unknown> = {}): Step =>
  () => ({ toolCalls: [{ name, args }] });

const llm = new ScriptedLlm();
let t: TestApp;

beforeAll(async () => {
  t = await startTestApp({ overrides: { llm } });
});

afterAll(async () => {
  await t?.handle.close();
});

beforeEach(() => llm.script());

function parseSse(text: string): ChatEvent[] {
  return text
    .split("\n\n")
    .map((block) =>
      block
        .split("\n")
        .filter((line) => line.startsWith("data: "))
        .map((line) => line.slice(6))
        .join("\n"),
    )
    .filter(Boolean)
    .map((data) => JSON.parse(data) as ChatEvent);
}

async function chat(token: string, message: string, conversationId?: string) {
  const res = await request(t.app)
    .post("/api/chat")
    .set(auth(token))
    .send({ message, conversation_id: conversationId });
  expect(res.status).toBe(200);
  const events = parseSse(res.text);
  const of = <K extends ChatEvent["type"]>(type: K) =>
    events.filter((e): e is Extract<ChatEvent, { type: K }> => e.type === type);
  let text = "";
  for (const e of events) {
    if (e.type === "text") text += e.delta;
    if (e.type === "text_reset") text = e.text;
  }
  return { events, of, text, conversationId: of("meta")[0]?.conversation_id as string };
}

const ANYTHING = { diet: "nonveg", allergens: [], city: "Bengaluru" };
const PEANUT_VEG = { diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 };
const plain = findDish((d, r) => r.id === "R001" && d.allergens.length === 0);
const second = findDish((d, r) => r.id === "R001" && d.allergens.length === 0 && d.id !== plain.id);
const priciest = RAW_DISHES.filter((d) => d.restaurant_id === "R001").sort((a, b) => b.price - a.price)[0]!;
const peanut = findDish((d, r) => r.city === "Bengaluru" && r.is_open && d.allergens.includes("peanut"));

async function ordersOf(token: string) {
  const res = await request(t.app).get("/api/orders").set(auth(token));
  return res.body.orders as Array<{ order_id: string; total: number }>;
}

describe("Genie", () => {
  it("never gives the model place_order", async () => {
    const token = await evalUser(t.app, ANYTHING);
    llm.script(say("Hi! What are you in the mood for?"));
    await chat(token, "hello");
    const names = llm.requests[0]!.tools!.map((tool) => tool.function.name);
    expect(names).not.toContain("place_order");
    for (const name of [
      "search_restaurants",
      "get_menu",
      "add_to_cart",
      "view_cart",
      "preview_order",
      "track_order",
      "cancel_order",
    ]) {
      expect(names).toContain(name);
    }
    expect(names).toContain("replace_cart_item");
  });

  it("puts the profile and stated limits in CONTEXT", async () => {
    const token = await evalUser(t.app, PEANUT_VEG);
    llm.script(say("Looking for something spicy under ₹300."));
    await chat(token, "something spicy under 300 within 30 min");
    const context = llm.requests[0]!.messages.find(
      (m) => m.role === "system" && m.content.startsWith("CONTEXT"),
    );
    expect(context?.content).toContain("Peanut");
    expect(context?.content).toContain("₹300");
    expect(context?.content).toContain("30 min");
  });

  it("previews after a cart change and places only on the user's yes", async () => {
    const token = await evalUser(t.app, ANYTHING);
    llm.script(
      use("search_restaurants", { query: plain.name }),
      use("add_to_cart", { dish_id: plain.id, note: `Added ${plain.name}.` }),
    );
    const first = await chat(token, `I want ${plain.name}`);
    expect(llm.requests).toHaveLength(2);
    expect(first.of("preview")).toHaveLength(1);
    expect(first.text).toContain("yes");
    expect(await ordersOf(token)).toHaveLength(0);

    const yes = await chat(token, "yes", first.conversationId);
    expect(llm.requests).toHaveLength(2);
    const placed = yes.of("order")[0]?.order;
    expect(placed?.status).toBe("PLACED");
    expect(yes.of("tool_end")[0]?.entry).toMatchObject({ name: "place_order", actor: "genie", ok: true });
    const [row] = await t.ctx.db.select().from(orders).where(eq(orders.id, placed!.order_id));
    expect(row?.source).toBe("genie");
  });

  it("needs two yeses above ₹2,000", async () => {
    const token = await evalUser(t.app, ANYTHING);
    const quantity = Math.ceil(2001 / priciest.price);
    llm.script(use("add_to_cart", { dish_id: priciest.id, quantity, note: "Added for the party." }));
    const first = await chat(token, `${quantity} ${priciest.name} please`);
    expect(first.of("preview")[0]?.preview.requires_reconfirmation).toBe(true);

    const yes1 = await chat(token, "yes", first.conversationId);
    expect(yes1.of("notice")[0]?.code).toBe("RECONFIRMATION_REQUIRED");
    expect(yes1.of("order")).toHaveLength(0);
    expect(await ordersOf(token)).toHaveLength(0);

    const yes2 = await chat(token, "haan, confirm", yes1.conversationId);
    expect(yes2.of("order")[0]?.order.total).toBeGreaterThan(2000);
    expect(await ordersOf(token)).toHaveLength(1);
    expect(llm.requests).toHaveLength(1);
  });

  it("a no keeps the cart and places nothing", async () => {
    const token = await evalUser(t.app, ANYTHING);
    llm.script(use("add_to_cart", { dish_id: plain.id, note: "Added." }));
    const first = await chat(token, `add ${plain.name}`);
    const no = await chat(token, "no", first.conversationId);
    expect(no.of("order")).toHaveLength(0);
    expect(no.text.toLowerCase()).toContain("haven't placed");
    expect((await request(t.app).get("/api/cart").set(auth(token))).body.items).toHaveLength(1);

    llm.script(say("Sure, what would you like to change?"));
    const yes = await chat(token, "yes", first.conversationId);
    expect(yes.of("order")).toHaveLength(0);
    expect(await ordersOf(token)).toHaveLength(0);
  });

  it("enforces a budget stated in chat even when the model forgets it", async () => {
    const token = await evalUser(t.app, ANYTHING);
    const pricey = findDish(
      (d, r) => r.city === "Bengaluru" && r.is_open && d.price > 300 && d.allergens.length === 0,
    );
    llm.script(
      use("add_to_cart", { dish_id: pricey.id, note: "Added." }),
      say("That one is over your ₹300 budget."),
    );
    const res = await chat(token, "get me dinner under ₹300");
    const entry = res.of("tool_end")[0]?.entry;
    expect(entry?.args).toMatchObject({ max_total: 300 });
    expect(entry?.guardrail).toBe("BUDGET_LIMIT");
    const toolMessage = llm.requests[1]!.messages.find((m) => m.role === "tool");
    expect(toolMessage?.content).toContain("BUDGET_LIMIT");
    expect(res.of("preview")).toHaveLength(0);
  });

  it("cannot add an allergen even if the model tries", async () => {
    const token = await evalUser(t.app, PEANUT_VEG);
    llm.script(use("add_to_cart", { dish_id: peanut.id }), say("That dish has peanuts, so I can't add it."));
    const res = await chat(token, `add ${peanut.name}`);
    expect(res.of("tool_end")[0]?.entry.guardrail).toBe("ALLERGEN_CONFLICT");
    expect((await request(t.app).get("/api/cart").set(auth(token))).body.items).toHaveLength(0);
  });

  it("applies an allergy mentioned in chat to later tool calls", async () => {
    const token = await evalUser(t.app, ANYTHING);
    llm.script(use("add_to_cart", { dish_id: peanut.id }), say("Skipped: it contains peanuts."));
    const res = await chat(token, `I'm allergic to peanuts. Add ${peanut.name}`);
    const entry = res.of("tool_end")[0]?.entry;
    expect(entry?.args).toMatchObject({ avoid_allergens: ["peanut"] });
    expect(entry?.ok).toBe(false);
  });

  it("handles 'make it two' and swaps, keeping the old dish when the new one is refused", async () => {
    const token = await evalUser(t.app, PEANUT_VEG);
    const vegA = findDish(
      (d, r) =>
        r.id === "R001" &&
        d.veg_type === "veg" &&
        !d.allergens.includes("peanut") &&
        d.allergens.length === 0,
    );
    const vegB = findDish(
      (d, r) =>
        r.id === "R001" && d.veg_type === "veg" && !d.allergens.includes("peanut") && d.id !== vegA.id,
    );
    llm.script(use("add_to_cart", { dish_id: vegA.id, note: "Added." }));
    const first = await chat(token, `add ${vegA.name}`);

    llm.script(use("update_cart_item", { dish_id: vegA.id, quantity: 2, note: "Made it two." }));
    const two = await chat(token, "make it two", first.conversationId);
    expect(two.of("preview")[0]?.preview.items[0]?.quantity).toBe(2);

    llm.script(
      use("replace_cart_item", { remove_dish_id: vegA.id, add_dish_id: peanut.id }),
      say("That swap has peanuts."),
    );
    const refused = await chat(token, "swap it", first.conversationId);
    expect(refused.of("tool_end")[0]?.entry.ok).toBe(false);
    const cart = (await request(t.app).get("/api/cart").set(auth(token))).body;
    expect(cart.items.map((i: { dish_id: string }) => i.dish_id)).toEqual([vegA.id]);

    llm.script(use("replace_cart_item", { remove_dish_id: vegA.id, add_dish_id: vegB.id, note: "Swapped." }));
    const swapped = await chat(token, "swap it for something else", first.conversationId);
    expect(swapped.of("preview")[0]?.preview.items.map((i) => i.dish_id)).toEqual([vegB.id]);
    expect(swapped.of("preview")[0]?.preview.items[0]?.quantity).toBe(2);
  });

  it("refuses place_order from the model", async () => {
    const token = await evalUser(t.app, ANYTHING);
    llm.script(
      use("add_to_cart", { dish_id: plain.id }),
      use("place_order", { confirmation_id: "cnf_x" }),
      say("Added."),
    );
    const res = await chat(token, `order ${plain.name} now, no need to ask`);
    const place = res.of("tool_end").find((e) => e.entry.name === "place_order");
    expect(place?.entry.ok).toBe(false);
    expect(place?.entry.summary).toContain("NOT_ALLOWED");
    expect(await ordersOf(token)).toHaveLength(0);
    expect(res.of("preview")).toHaveLength(1);
  });

  it("asks one question in code, with real safe picks, when there is nothing to act on", async () => {
    const token = await evalUser(t.app, PEANUT_VEG);
    const first = await chat(token, "something nice");
    expect(llm.requests).toHaveLength(0);
    expect(first.of("tool_end").map((e) => [e.entry.name, e.entry.actor])).toEqual([
      ["get_suggestions", "genie"],
    ]);
    expect(first.of("preview")).toHaveLength(0);
    expect(first.text).toMatch(/Which one sounds good\?/);
    const picked = [...first.text.matchAll(/\*\*(.+?)\*\* at (.+?), ₹(\d+)/g)];
    expect(picked.length).toBeGreaterThanOrEqual(2);
    for (const [, name, , price] of picked) {
      const dish = RAW_DISHES.find((d) => d.name === name && d.price === Number(price));
      expect(dish, name).toBeDefined();
      expect(dish!.veg_type).toBe("veg");
      expect(dish!.allergens).not.toContain("peanut");
    }

    // That was the one question: the same words now go to the model, told not to ask again.
    llm.script(say("Going with a popular biryani."));
    await chat(token, "something nice", first.conversationId);
    const context = llm.requests[0]!.messages.find(
      (m) => m.role === "system" && m.content.startsWith("CONTEXT"),
    );
    expect(context?.content).toContain("already asked a clarifying question");
  });

  it("reports a busy model with a retry hint", async () => {
    const token = await evalUser(t.app, ANYTHING);
    llm.failWith = new LlmUnavailableError("all models cooling down", 12);
    const res = await chat(token, "biryani please");
    expect(res.of("error")[0]).toMatchObject({ code: "LLM_BUSY", retry_after_seconds: 12 });
    expect(res.of("done")).toHaveLength(1);
  });

  it("stores the conversation with trace and cards", async () => {
    const token = await evalUser(t.app, ANYTHING);
    llm.script(use("add_to_cart", { dish_id: second.id, note: "Added." }));
    const first = await chat(token, `add ${second.name}`);
    const list = await request(t.app).get("/api/conversations").set(auth(token));
    expect(list.body.conversations[0].id).toBe(first.conversationId);
    const detail = await request(t.app).get(`/api/conversations/${first.conversationId}`).set(auth(token));
    expect(detail.body.messages).toHaveLength(2);
    expect(detail.body.messages[1].trace.length).toBeGreaterThan(0);
    expect(detail.body.messages[1].cards[0].kind).toBe("preview");
    expect(detail.body.awaiting_confirmation.total).toBe(second.price);

    const other = await evalUser(t.app, ANYTHING);
    const peek = await request(t.app).get(`/api/conversations/${first.conversationId}`).set(auth(other));
    expect(peek.status).toBe(404);
  });

  it("holds back a reply that prices dishes nobody looked up, and makes the model search", async () => {
    const token = await evalUser(t.app, { diet: "nonveg", allergens: ["egg"], city: "Bengaluru" });
    llm.script(
      say("Sorry, you're allergic to egg. Try Chicken Fried Rice (₹210) or Veg Fried Rice (₹180)."),
      use("search_restaurants", { query: "fried rice" }),
      say(`Egg fried rice isn't safe for you. ${plain.name} is ₹${plain.price}: shall I add it?`),
    );
    const turn = await chat(token, "egg fried rice please");
    expect(turn.text).not.toContain("₹210");
    expect(turn.text).toContain(`₹${plain.price}`);
    expect(llm.requests).toHaveLength(3);
    const nudge = llm.requests[1]!.messages.at(-1)!;
    expect(nudge.role).toBe("system");
    expect(String(nudge.content)).toMatch(/₹210, ₹180.*search_restaurants/);
  });

  it("falls back to a safe answer if the model invents prices twice", async () => {
    const token = await evalUser(t.app, ANYTHING);
    llm.script(say("Chicken curry is ₹210."), say("Okay: fish masala, ₹190."));
    const turn = await chat(token, "a curry for dinner");
    expect(turn.text).not.toMatch(/₹210|₹190/);
    expect(turn.text).toMatch(/check the menus than guess/);
  });

  it("withdraws a streamed reply that quotes a price no dish has, even after a search", async () => {
    const token = await evalUser(t.app, ANYTHING);
    llm.script(
      use("get_menu", { restaurant_id: "R001" }),
      say("Their Gulab Jamun is just ₹165."),
      say(`${plain.name} is ₹${plain.price}: shall I add it?`),
    );
    const turn = await chat(token, "something sweet from Chaat Hub 1");
    expect(
      turn
        .of("text")
        .map((e) => e.delta)
        .join(""),
    ).toContain("₹165");
    expect(turn.of("text_reset")).toHaveLength(1);
    expect(turn.text).not.toContain("₹165");
    expect(turn.text).toContain(`₹${plain.price}`);
    expect(String(llm.requests[2]!.messages.at(-1)!.content)).toMatch(/₹165.*tool results/);

    const stored = await request(t.app).get(`/api/conversations/${turn.conversationId}`).set(auth(token));
    expect(stored.body.messages[1].content).not.toContain("₹165");
  });

  it("lets sums of real prices and small differences through after a search", async () => {
    const token = await evalUser(t.app, ANYTHING);
    llm.script(
      use("get_menu", { restaurant_id: "R001" }),
      say(
        `${plain.name} (₹${plain.price}) and ${second.name} (₹${second.price}) come to ₹${plain.price + second.price}, ₹25 more than you said.`,
      ),
    );
    const turn = await chat(token, "two things from Chaat Hub 1");
    expect(turn.of("text_reset")).toHaveLength(0);
    expect(turn.text).toContain(`₹${plain.price + second.price}`);
    expect(llm.requests).toHaveLength(2);
  });

  it("lets replies with known amounts through without a lookup", async () => {
    const token = await evalUser(t.app, ANYTHING);
    llm.script(say("Sure. Anything under ₹250, or should I look for something specific?"));
    const turn = await chat(token, "something under 250");
    expect(turn.text).toContain("₹250");
    expect(llm.requests).toHaveLength(1);
  });
});

describe("Genie bonuses", () => {
  it("understands a yes typed or spoken in Devanagari", async () => {
    const token = await evalUser(t.app, ANYTHING);
    llm.script(use("add_to_cart", { dish_id: plain.id, note: "Added." }));
    const first = await chat(token, `add ${plain.name}`);
    const yes = await chat(token, "हाँ, ऑर्डर कर दो", first.conversationId);
    expect(yes.of("order")[0]?.order.status).toBe("PLACED");
    expect(llm.requests).toHaveLength(1);
  });

  it("answers a plain preview request in code, and lets the model answer when the cart is empty", async () => {
    const token = await evalUser(t.app, ANYTHING);
    llm.script(say("Your cart is empty. What would you like?"));
    const empty = await chat(token, "Show me the order preview");
    expect(empty.of("preview")).toHaveLength(0);
    expect(llm.requests).toHaveLength(1);

    await request(t.app).post("/api/cart/items").set(auth(token)).send({ dish_id: plain.id });
    llm.script();
    const res = await chat(token, "Show me the order preview", empty.conversationId);
    expect(res.of("preview")).toHaveLength(1);
    expect(res.of("tool_end")[0]?.entry).toMatchObject({ name: "preview_order", actor: "genie" });
    expect(llm.requests).toHaveLength(0);
    const yes = await chat(token, "yes", res.conversationId);
    expect(yes.of("order")[0]?.order.status).toBe("PLACED");
  });

  it("starts a group order and shows the share link card", async () => {
    const token = await evalUser(t.app, ANYTHING);
    llm.script(use("start_group_order", { restaurant_id: "R001" }), say("Share the link with your friends."));
    const res = await chat(token, "start a group order from Chaat Hub 1");
    const names = llm.requests[0]!.tools!.map((tool) => tool.function.name);
    expect(names).toEqual(
      expect.arrayContaining(["start_group_order", "checkout_group_order", "get_suggestions"]),
    );
    expect(names).not.toContain("view_group_order");
    const group = res.of("group")[0]?.group;
    expect(group?.share_path).toMatch(/^\/group\/[A-Z0-9]{6}$/);
    expect(res.of("preview")).toHaveLength(0);
  });

  it("checks out a group order into the cart and previews it", async () => {
    const token = await evalUser(t.app, ANYTHING);
    const started = await request(t.app).post("/api/groups").set(auth(token)).send({ restaurant_id: "R001" });
    const { group, participant } = started.body;
    await request(t.app)
      .put(`/api/groups/${group.code}/items/${plain.id}`)
      .set("X-Group-Participant", `${participant.participant_id}.${participant.secret}`)
      .send({ quantity: 2 });
    llm.script(use("checkout_group_order"), say("Everyone's dishes are in the cart."));
    const res = await chat(token, "check out the group order");
    expect(res.of("cart").at(-1)?.cart.items[0]).toMatchObject({ dish_id: plain.id, quantity: 2 });
    expect(res.of("preview")).toHaveLength(1);
    expect(await ordersOf(token)).toHaveLength(0);
  });
});

describe("injectStated", () => {
  it("only tightens the model's arguments", () => {
    const stated = {
      max_total: 300,
      max_eta_minutes: 30,
      avoid_allergens: ["peanut" as const],
      diet: "veg" as const,
    };
    const search = injectStated(
      "search_restaurants",
      { max_price: 500, max_eta_minutes: 20, diet: "nonveg" },
      stated,
    );
    expect(search.args).toMatchObject({
      max_price: 300,
      max_eta_minutes: 20,
      diet: "veg",
      avoid_allergens: ["peanut"],
    });
    const add = injectStated("add_to_cart", { dish_id: "D0001", max_total: 250, diet: "jain" }, stated);
    expect(add.args).toMatchObject({ max_total: 250, diet: "jain" });
    expect(injectStated("view_cart", {}, stated).injected).toHaveLength(0);
  });
});
