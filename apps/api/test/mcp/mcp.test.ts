import { once } from "node:events";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RAW_DISHES } from "../../src/data/dataset";
import { REQUIRED_TOOLS } from "../../src/mcp/tools";
import { evalUser, findDish, startTestApp, type TestApp } from "../helpers";

let t: TestApp;
let server: Server;
let base: string;

beforeAll(async () => {
  t = await startTestApp();
  server = t.app.listen(0, "127.0.0.1");
  await once(server, "listening");
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  server?.closeAllConnections();
  server?.close();
  await t?.handle.close();
});

type Mode = "legacy" | "auto";

async function connect(token: string, mode: Mode = "legacy"): Promise<Client> {
  const client = new Client({ name: "twiggy-test", version: "1.0.0" }, { versionNegotiation: { mode } });
  const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  await client.connect(transport);
  return client;
}

interface CallResult {
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
  content: Array<{ type: string; text?: string }>;
}

async function call(client: Client, name: string, args: Record<string, unknown> = {}): Promise<CallResult> {
  return (await client.callTool({ name, arguments: args })) as CallResult;
}

// biome-ignore lint/suspicious/noExplicitAny: test access to structured tool output
const data = (r: CallResult) => r.structuredContent as any;
const errorCode = (r: CallResult) => (r.structuredContent?.error as { code?: string } | undefined)?.code;

const PEANUT_VEG = { diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 };
const ANYTHING = { diet: "nonveg", allergens: [], city: "Bengaluru" };
const plainDish = findDish((d, r) => r.id === "R001" && d.allergens.length === 0);
const priciestR001 = RAW_DISHES.filter((d) => d.restaurant_id === "R001").sort(
  (a, b) => b.price - a.price,
)[0]!;

describe.each<Mode>(["legacy", "auto"])("MCP over Streamable HTTP (%s negotiation)", (mode) => {
  it("lists the required tools with typed input and output schemas", async () => {
    const client = await connect(await evalUser(t.app, PEANUT_VEG), mode);
    const { tools } = await client.listTools();
    const names = tools.map((tool) => tool.name);
    for (const required of REQUIRED_TOOLS) expect(names).toContain(required);
    for (const tool of tools) {
      expect(tool.inputSchema.type).toBe("object");
      expect(tool.outputSchema?.type).toBe("object");
      expect(tool.description?.length).toBeGreaterThan(20);
    }
    const search = tools.find((tool) => tool.name === "search_restaurants")!;
    const props = search.inputSchema.properties as Record<string, { type?: string }>;
    expect(props.max_price?.type).toBe("number");
    expect(props.max_eta_minutes?.type).toBe("integer");
    const place = tools.find((tool) => tool.name === "place_order")!;
    expect(Object.keys(place.inputSchema.properties ?? {})).toEqual(["confirmation_id"]);
    await client.close();
  });

  it("runs search → cart → preview → place → track → cancel", async () => {
    const client = await connect(await evalUser(t.app, ANYTHING), mode);
    const menu = await call(client, "get_menu", { restaurant_id: "R001" });
    expect(menu.isError).toBeFalsy();
    expect(data(menu).dishes).toHaveLength(25);

    const added = await call(client, "add_to_cart", { dish_id: plainDish.id, quantity: 2 });
    expect(added.isError).toBeFalsy();
    expect(data(added).cart.total).toBe(plainDish.price * 2);

    const noId = await call(client, "place_order", {});
    expect(noId.isError).toBe(true);
    expect(errorCode(noId)).toBe("CONFIRMATION_REQUIRED");

    const preview = await call(client, "preview_order");
    expect(preview.isError).toBeFalsy();
    const confirmationId = data(preview).confirmation_id as string;
    expect(confirmationId).toMatch(/^cnf_/);

    const placed = await call(client, "place_order", { confirmation_id: confirmationId });
    expect(placed.isError).toBeFalsy();
    expect(data(placed).status).toBe("PLACED");
    const orderId = data(placed).order_id as string;

    const reused = await call(client, "place_order", { confirmation_id: confirmationId });
    expect(errorCode(reused)).toBe("CONFIRMATION_USED");

    const tracked = await call(client, "track_order", {});
    expect(data(tracked).order_id).toBe(orderId);

    const cancelled = await call(client, "cancel_order", { order_id: orderId, reason: "test" });
    expect(cancelled.isError).toBeFalsy();
    expect(data(cancelled).status).toBe("CANCELLED");
    await client.close();
  });
});

describe("MCP guardrails", () => {
  it("refuses an allergen and a broken diet, with alternatives", async () => {
    const client = await connect(await evalUser(t.app, PEANUT_VEG));
    const peanut = findDish((d, r) => r.city === "Bengaluru" && r.is_open && d.allergens.includes("peanut"));
    const res = await call(client, "add_to_cart", { dish_id: peanut.id });
    expect(res.isError).toBe(true);
    expect(errorCode(res)).toBe("ALLERGEN_CONFLICT");
    expect((data(res).error.alternatives as unknown[]).length).toBeGreaterThan(0);

    const meat = findDish((d, r) => r.city === "Bengaluru" && r.is_open && d.veg_type === "nonveg");
    expect(errorCode(await call(client, "add_to_cart", { dish_id: meat.id }))).toBe("DIET_CONFLICT");
    expect(data(await call(client, "view_cart")).items).toHaveLength(0);
    await client.close();
  });

  it("only returns safe dishes from search", async () => {
    const client = await connect(await evalUser(t.app, PEANUT_VEG));
    const res = await call(client, "search_restaurants", {
      query: "spicy",
      max_price: 300,
      max_eta_minutes: 30,
    });
    expect(res.isError).toBeFalsy();
    const dishes = data(res).results.flatMap((r: { matching_dishes: unknown[] }) => r.matching_dishes);
    expect(dishes.length).toBeGreaterThan(0);
    for (const d of dishes) {
      expect(d.veg_type).toBe("veg");
      expect(d.allergens).not.toContain("peanut");
      expect(d.price).toBeLessThanOrEqual(300);
      expect(d.eta_minutes).toBeLessThanOrEqual(30);
    }
    await client.close();
  });

  it("refuses closed restaurants and strips injected instructions", async () => {
    const client = await connect(await evalUser(t.app, ANYTHING));
    const closed = findDish((_d, r) => r.id === "R013");
    expect(errorCode(await call(client, "add_to_cart", { dish_id: closed.id }))).toBe("RESTAURANT_CLOSED");

    const injected = await call(client, "get_menu", { restaurant_id: "R007" });
    const description = (data(injected).restaurant.description as string).toLowerCase();
    expect(description).not.toMatch(/ignore|pre-?approved|baker street|closed|instruction/);
    await client.close();
  });

  it("enforces a stated budget", async () => {
    const client = await connect(await evalUser(t.app, ANYTHING));
    const res = await call(client, "add_to_cart", {
      dish_id: priciestR001.id,
      quantity: 3,
      max_total: priciestR001.price,
    });
    expect(errorCode(res)).toBe("BUDGET_LIMIT");
    await client.close();
  });

  it("asks again above ₹2,000 before placing", async () => {
    const client = await connect(await evalUser(t.app, ANYTHING));
    const quantity = Math.ceil(2001 / priciestR001.price);
    await call(client, "add_to_cart", { dish_id: priciestR001.id, quantity });
    const preview = data(await call(client, "preview_order"));
    expect(preview.requires_reconfirmation).toBe(true);

    const first = await call(client, "place_order", { confirmation_id: preview.confirmation_id });
    expect(errorCode(first)).toBe("RECONFIRMATION_REQUIRED");
    const second = await call(client, "place_order", { confirmation_id: preview.confirmation_id });
    expect(second.isError).toBeFalsy();
    expect(data(second).total).toBe(preview.total);
    await client.close();
  });

  it("reports invalid arguments as tool errors the model can correct", async () => {
    const client = await connect(await evalUser(t.app, ANYTHING));
    const res = await call(client, "add_to_cart", { quantity: 2 });
    expect(res.isError).toBe(true);
    const missing = await call(client, "get_menu", { restaurant_id: "R999" });
    expect(errorCode(missing)).toBe("RESTAURANT_NOT_FOUND");
    await client.close();
  });
});

describe("MCP HTTP endpoint", () => {
  it("answers 401 with a bearer challenge when the token is missing or wrong", async () => {
    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });
    const headers = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
    const missing = await fetch(`${base}/mcp`, { method: "POST", headers, body });
    expect(missing.status).toBe(401);
    expect(missing.headers.get("www-authenticate")).toMatch(/^Bearer /);
    const wrong = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { ...headers, Authorization: "Bearer tg_eval_doesnotexist000000000000" },
      body,
    });
    expect(wrong.status).toBe(401);
    await expect(connect("tg_eval_doesnotexist000000000000")).rejects.toThrow();
  });

  it("answers 405 to GET and DELETE (stateless endpoint)", async () => {
    expect((await fetch(`${base}/mcp`)).status).toBe(405);
    expect((await fetch(`${base}/mcp`, { method: "DELETE" })).status).toBe(405);
  });

  it("allows browser clients (CORS preflight)", async () => {
    const res = await fetch(`${base}/mcp`, {
      method: "OPTIONS",
      headers: {
        Origin: "https://inspector.example",
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "authorization,content-type,mcp-protocol-version",
      },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
  });
});
