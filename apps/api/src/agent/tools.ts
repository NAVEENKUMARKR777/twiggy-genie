import { CUISINES } from "@twiggy/shared";
import type { LlmToolDef } from "./llm";
import type { ListedTool } from "./mcpClient";

/**
 * What the model sees of each MCP tool. The tools are the same ones external assistants use, but
 * Genie shows the model shorter descriptions and only the parameters it needs: the user's limits
 * are injected by code, and a lean tool list keeps every call well inside free-tier token limits.
 */

const NOTE = {
  type: "string",
  description:
    "Set on your last cart change for this request: one short sentence for the user, in their language, saying what you did and why it fits. Genie then shows the order preview.",
};

const AVOID = {
  type: "array",
  items: { type: "string" },
  description: "Extra allergens or ingredients to avoid for this request (the profile's are always applied).",
};

const SPICE = { type: "integer", minimum: 0, maximum: 5 };

const GENIE_TOOLS: Record<string, LlmToolDef["function"]> = {
  search_restaurants: {
    name: "search_restaurants",
    description:
      "Search dishes and restaurants in the user's city. Returns only dishes safe for the user, best first. If nothing fits, read notes, alternatives and did_you_mean.",
    parameters: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Dish, cuisine, style or restaurant name, e.g. 'paneer biryani', 'spicy'.",
        },
        cuisine: { type: "string", enum: [...CUISINES] },
        restaurant_id: { type: "string", description: "Only this restaurant: id (R001) or exact name." },
        veg_only: { type: "boolean" },
        max_price: { type: "number", description: "Max price per dish in ₹." },
        max_eta_minutes: { type: "integer", description: "Latest acceptable delivery time." },
        spice_min: SPICE,
        spice_max: SPICE,
        min_rating: { type: "number", description: "Minimum restaurant rating, 0–5." },
        avoid_allergens: AVOID,
        sort_by: { type: "string", enum: ["relevance", "rating", "eta", "price"] },
      },
    },
  },
  get_menu: {
    name: "get_menu",
    description: "One restaurant's menu: the dishes safe for the user, with prices, spice and ETA.",
    parameters: {
      type: "object",
      properties: { restaurant_id: { type: "string", description: "Id (R001) or exact name." } },
      required: ["restaurant_id"],
    },
  },
  add_to_cart: {
    name: "add_to_cart",
    description:
      "Add a dish to the cart. A refusal says why (allergy, diet, closed, budget) and lists safe alternatives. The cart holds one restaurant: replace_cart true empties a cart from another restaurant, only after the user agreed.",
    parameters: {
      type: "object",
      properties: {
        dish_id: { type: "string", description: "e.g. D0001" },
        quantity: { type: "integer", minimum: 1, maximum: 50 },
        avoid_allergens: AVOID,
        replace_cart: { type: "boolean" },
        note: NOTE,
      },
      required: ["dish_id"],
    },
  },
  update_cart_item: {
    name: "update_cart_item",
    description: "Set the quantity of a dish already in the cart ('make it two'); 0 removes it.",
    parameters: {
      type: "object",
      properties: {
        dish_id: { type: "string" },
        quantity: { type: "integer", minimum: 0, maximum: 50 },
        note: NOTE,
      },
      required: ["dish_id", "quantity"],
    },
  },
  view_cart: {
    name: "view_cart",
    description: "The current cart.",
    parameters: { type: "object", properties: {} },
  },
  clear_cart: {
    name: "clear_cart",
    description: "Empty the cart (only when the user asks to start over).",
    parameters: { type: "object", properties: {} },
  },
  preview_order: {
    name: "preview_order",
    description:
      "Show the user the order preview so they can confirm it. Use when they want to check out and you made no cart change this turn (cart changes show it automatically).",
    parameters: { type: "object", properties: {} },
  },
  track_order: {
    name: "track_order",
    description: "Status and ETA of an order; without order_id, the latest one.",
    parameters: { type: "object", properties: { order_id: { type: "string" } } },
  },
  cancel_order: {
    name: "cancel_order",
    description: "Cancel an order. Only possible before it is out for delivery.",
    parameters: {
      type: "object",
      properties: { order_id: { type: "string" }, reason: { type: "string" } },
      required: ["order_id"],
    },
  },
  get_order_history: {
    name: "get_order_history",
    description: "The user's usual dishes and recent orders, for 'my usual' or 'same as last time'.",
    parameters: { type: "object", properties: {} },
  },
  get_suggestions: {
    name: "get_suggestions",
    description:
      "Safe picks for right now (meal time, weather, the user's usual). Use when they are undecided.",
    parameters: { type: "object", properties: {} },
  },
  start_group_order: {
    name: "start_group_order",
    description:
      "Start a group order from one restaurant; friends add their own dishes through a share link.",
    parameters: {
      type: "object",
      properties: { restaurant_id: { type: "string" } },
      required: ["restaurant_id"],
    },
  },
  checkout_group_order: {
    name: "checkout_group_order",
    description: "Move everyone's dishes from the user's open group order into the cart.",
    parameters: {
      type: "object",
      properties: {
        replace_cart: {
          type: "boolean",
          description: "Only after the user agreed to drop another restaurant's cart.",
        },
      },
    },
  },
};

const REPLACE_CART_ITEM: LlmToolDef["function"] = {
  name: "replace_cart_item",
  description:
    "Swap one cart dish for another in one step ('swap the paneer for something less spicy'). If the new dish is refused, the old one stays.",
  parameters: {
    type: "object",
    properties: {
      remove_dish_id: { type: "string" },
      add_dish_id: { type: "string" },
      quantity: {
        type: "integer",
        minimum: 1,
        maximum: 50,
        description: "Defaults to the removed dish's quantity.",
      },
      note: NOTE,
    },
    required: ["remove_dish_id", "add_dish_id"],
  },
};

/** MCP tools the model never sees: orders are placed by code after the user's yes. */
export const HIDDEN_FROM_MODEL = new Set(["place_order", "get_profile", "view_group_order"]);

/**
 * The model's tool list, in the server's stable order: Genie's lean version of each MCP tool
 * (or the server's own schema for tools without one), plus the swap helper.
 */
export function toLlmTools(listed: ListedTool[]): LlmToolDef[] {
  const defs: LlmToolDef[] = [];
  for (const tool of listed) {
    if (HIDDEN_FROM_MODEL.has(tool.name)) continue;
    const lean = GENIE_TOOLS[tool.name];
    if (lean) {
      defs.push({ type: "function", function: lean });
      continue;
    }
    const { $schema: _schema, ...parameters } = tool.inputSchema;
    defs.push({
      type: "function",
      function: { name: tool.name, description: tool.description ?? "", parameters },
    });
  }
  defs.push({ type: "function", function: REPLACE_CART_ITEM });
  return defs;
}
