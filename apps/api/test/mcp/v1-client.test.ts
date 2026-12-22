/**
 * The same MCP server through the v1 TypeScript SDK client, which many MCP clients still use, MCP
 * Inspector among them. Unlike v2, it checks any structuredContent against the tool's output schema
 * even on error results. This guards two things: every success result matches its published
 * schema, and every guardrail refusal still reaches the agent as a tool error it can read.
 */
import { once } from "node:events";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RAW_DISHES } from "../../src/data/dataset";
import { toolErrorOf } from "../../src/mcp/tools";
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

interface Result {
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
  content: Array<{ type: string; text?: string }>;
}

async function connect(profile: Record<string, unknown>) {
  const client = new Client({ name: "twiggy-v1-test", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${await evalUser(t.app, profile)}` } },
    }),
  );
  // Listing the tools also makes the client cache a validator for each output schema.
  const { tools } = await client.listTools();
  const call = async (name: string, args: Record<string, unknown> = {}) =>
    (await client.callTool({ name, arguments: args })) as Result;
  return { client, tools, call };
}

// biome-ignore lint/suspicious/noExplicitAny: test access to structured tool output
const data = (r: Result) => r.structuredContent as any;
const errorOf = (r: Result) => (r.isError ? toolErrorOf(r.content[0]?.text).error : undefined);

describe("MCP through the v1 TypeScript SDK client", () => {
  it("reads every guardrail refusal as a tool error, not a schema exception", async () => {
    const { client, tools, call } = await connect({
      diet: "veg",
      allergens: ["peanut"],
      city: "Bengaluru",
      budget: 500,
    });
    expect(tools.every((tool) => tool.outputSchema)).toBe(true);
    const peanut = findDish((d, r) => r.city === "Bengaluru" && r.is_open && d.allergens.includes("peanut"));
    const meat = findDish((d, r) => r.city === "Bengaluru" && r.is_open && d.veg_type === "nonveg");
    const closed = findDish((d, r) => !r.is_open && d.veg_type === "veg" && d.allergens.length === 0);
    const plain = findDish((d, r) => r.id === "R001" && d.veg_type === "veg" && d.allergens.length === 0);

    const refusals = [
      await call("add_to_cart", { dish_id: peanut.id }),
      await call("add_to_cart", { dish_id: meat.id }),
      await call("add_to_cart", { dish_id: closed.id }),
      await call("add_to_cart", { dish_id: plain.id, quantity: 3, max_total: plain.price }),
      await call("place_order"),
      await call("checkout_group_order"),
    ];
    expect(refusals.map((r) => errorOf(r)?.code)).toEqual([
      "ALLERGEN_CONFLICT",
      "DIET_CONFLICT",
      "RESTAURANT_CLOSED",
      "BUDGET_LIMIT",
      "CONFIRMATION_REQUIRED",
      "GROUP_NOT_FOUND",
    ]);
    expect(errorOf(refusals[0]!)?.alternatives).not.toHaveLength(0);
    await client.close();
  });

  it("runs every tool, with results that match their output schemas", async () => {
    const { client, call } = await connect({ diet: "nonveg", allergens: [], city: "Bengaluru" });
    const priciest = RAW_DISHES.filter((d) => d.restaurant_id === "R001").sort(
      (a, b) => b.price - a.price,
    )[0]!;
    const quantity = Math.ceil(2001 / priciest.price);
    const succeeded: string[] = [];
    const step = async (name: string, args: Record<string, unknown> = {}) => {
      const result = await call(name, args);
      if (!result.isError && result.structuredContent) succeeded.push(name);
      return result;
    };

    await step("search_restaurants", { query: "biryani", max_price: 400 });
    await step("get_menu", { restaurant_id: "R001" });
    await step("get_profile");
    await step("get_suggestions");
    await step("add_to_cart", { dish_id: priciest.id, quantity });
    await step("update_cart_item", { dish_id: priciest.id, quantity });
    await step("view_cart");
    const preview = data(await step("preview_order"));
    expect(preview.requires_reconfirmation).toBe(true);

    // Above ₹2,000 the first call asks again; the agent must be able to read that.
    const first = await call("place_order", { confirmation_id: preview.confirmation_id });
    expect(errorOf(first)?.code).toBe("RECONFIRMATION_REQUIRED");
    const placed = data(await step("place_order", { confirmation_id: preview.confirmation_id }));
    expect(placed.status).toBe("PLACED");
    const reused = await call("place_order", { confirmation_id: preview.confirmation_id });
    expect(errorOf(reused)?.code).toBe("CONFIRMATION_USED");

    await step("track_order", { order_id: placed.order_id });
    await step("get_order_history");
    await step("cancel_order", { order_id: placed.order_id });
    await step("start_group_order", { restaurant_id: "R001" });
    await step("view_group_order");
    await step("clear_cart");
    expect(succeeded).toEqual([
      "search_restaurants",
      "get_menu",
      "get_profile",
      "get_suggestions",
      "add_to_cart",
      "update_cart_item",
      "view_cart",
      "preview_order",
      "place_order",
      "track_order",
      "get_order_history",
      "cancel_order",
      "start_group_order",
      "view_group_order",
      "clear_cart",
    ]);
    await client.close();
  });
});
