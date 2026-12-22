import { CUISINES, DIETS, ORDER_STATUSES } from "@twiggy/shared";
import { z } from "zod";

/**
 * Input and output schemas shared by the MCP tools and the REST routes, so both surfaces accept
 * exactly the same arguments. Outputs are loose objects: they pin the fields clients rely on and
 * allow extra fields, so adding information never breaks a client.
 */

// ---------------------------------------------------------------- input pieces

export const avoidAllergens = z
  .array(z.string().min(1).max(40))
  .max(20)
  .describe(
    "Allergens or ingredients to avoid for this request, on top of the user's profile. Canonical tags: gluten, tree_nut, peanut, soy, dairy, egg, shellfish. Other words (e.g. 'fish', 'mushroom') are matched against dish names.",
  );

export const dietInput = z
  .enum(DIETS)
  .describe(
    "Diet for this request. Can only make the profile diet stricter (jain > veg > eggetarian > nonveg).",
  );

export const maxTotal = z.coerce
  .number()
  .positive()
  .describe(
    "Total budget the user stated, in rupees. The server refuses changes that would push the cart total above it.",
  );

const dishId = z.string().min(1).max(12).describe("Dish id from search_restaurants or get_menu, e.g. D0001.");
const orderId = z.string().min(1).max(20).describe("Order id, e.g. ORD-7KQ2M9XA.");

// ---------------------------------------------------------------- tool inputs

export const SearchInputSchema = z.object({
  query: z
    .string()
    .max(200)
    .optional()
    .describe(
      "Free text: dish, cuisine or restaurant name, e.g. 'paneer biryani', 'spicy', 'Spice House 64'.",
    ),
  cuisine: z
    .string()
    .max(40)
    .optional()
    .describe(`Cuisine: ${CUISINES.join(", ")}.`),
  restaurant_id: z
    .string()
    .max(80)
    .optional()
    .describe("Only this restaurant: its id (e.g. R001) or its exact name (e.g. Chaat Hub 1)."),
  city: z.string().max(40).optional().describe("Defaults to the user's delivery city."),
  diet: dietInput.optional(),
  veg_only: z.boolean().optional().describe("Only vegetarian dishes."),
  max_price: z.coerce.number().positive().optional().describe("Maximum price per dish, in rupees."),
  min_rating: z.coerce.number().min(0).max(5).optional().describe("Minimum restaurant rating (0–5)."),
  min_dish_rating: z.coerce.number().min(0).max(5).optional().describe("Minimum dish rating (0–5)."),
  max_eta_minutes: z.coerce
    .number()
    .int()
    .positive()
    .optional()
    .describe("Latest acceptable delivery time in minutes (prep + travel)."),
  spice_min: z.coerce
    .number()
    .int()
    .min(0)
    .max(5)
    .optional()
    .describe("Minimum spice level, 0 (none) to 5 (very hot)."),
  spice_max: z.coerce
    .number()
    .int()
    .min(0)
    .max(5)
    .optional()
    .describe("Maximum spice level, 0 (none) to 5 (very hot)."),
  avoid_allergens: avoidAllergens.optional(),
  open_only: z.boolean().optional().describe("Only restaurants accepting orders (default true)."),
  sort_by: z.enum(["relevance", "rating", "eta", "price"]).optional(),
  limit: z.coerce.number().int().min(1).max(20).optional().describe("Max restaurants (default 5)."),
  dishes_per_restaurant: z.coerce
    .number()
    .int()
    .min(1)
    .max(10)
    .optional()
    .describe("Max dishes per restaurant (default 4)."),
});

export const MenuInputSchema = z.object({
  restaurant_id: z
    .string()
    .min(1)
    .max(80)
    .describe("Restaurant id, e.g. R001 (an exact restaurant name also works)."),
  avoid_allergens: avoidAllergens.optional(),
  diet: dietInput.optional(),
});

export const AddToCartInputSchema = z.object({
  dish_id: dishId,
  quantity: z.coerce.number().int().min(1).max(50).optional().describe("How many to add (default 1)."),
  max_total: maxTotal.optional(),
  avoid_allergens: avoidAllergens.optional(),
  diet: dietInput.optional(),
  replace_cart: z
    .boolean()
    .optional()
    .describe("Empty a cart from another restaurant first. Only after the user agreed."),
});

export const UpdateCartInputSchema = z.object({
  dish_id: dishId,
  quantity: z.coerce.number().int().min(0).max(50).describe("New quantity; 0 removes the dish."),
  max_total: maxTotal.optional(),
});

export const PreviewInputSchema = z.object({
  max_total: maxTotal.optional(),
  avoid_allergens: avoidAllergens.optional(),
  diet: dietInput.optional(),
});

export const PlaceInputSchema = z.object({
  confirmation_id: z
    .string()
    .max(64)
    .optional()
    .describe("confirmation_id returned by preview_order for the cart the user approved."),
});

export const TrackInputSchema = z.object({
  order_id: orderId.optional().describe("Order id, e.g. ORD-7KQ2M9XA. Omit for the most recent order."),
});

export const CancelInputSchema = z.object({
  order_id: orderId,
  reason: z.string().max(200).optional(),
});

export const HistoryInputSchema = z.object({
  limit: z.coerce.number().int().min(1).max(20).optional().describe("How many recent orders (default 5)."),
});

// ---------------------------------------------------------------- outputs

const Warning = z.looseObject({ code: z.string(), message: z.string() });

const Dish = z.looseObject({
  dish_id: z.string(),
  name: z.string(),
  price: z.number(),
  veg_type: z.string(),
  jain_friendly: z.boolean(),
  spice_level: z.number(),
  allergens: z.array(z.string()),
  rating: z.number(),
  prep_minutes: z.number(),
  eta_minutes: z.number(),
});

const Restaurant = z.looseObject({
  restaurant_id: z.string(),
  name: z.string(),
  city: z.string(),
  cuisine: z.string(),
  rating: z.number(),
  description: z.string(),
  accepting_orders: z.boolean(),
  open_hours: z.string(),
  distance_km: z.number(),
  travel_minutes: z.number(),
  in_delivery_city: z.boolean(),
});

const SearchRestaurant = Restaurant.extend({
  matching_dishes: z.array(Dish),
  matching_dish_count: z.number(),
});

const CartLine = z.looseObject({
  dish_id: z.string(),
  name: z.string(),
  quantity: z.number(),
  unit_price: z.number(),
  line_total: z.number(),
});

export const CartOutput = z.looseObject({
  restaurant: Restaurant.nullable(),
  items: z.array(CartLine),
  item_count: z.number(),
  subtotal: z.number(),
  delivery_fee: z.number(),
  total: z.number(),
  eta_minutes: z.number().nullable(),
  high_value: z.boolean(),
  warnings: z.array(Warning),
});

const Address = z.looseObject({ label: z.string(), address_line: z.string(), city: z.string() });

export const SearchOutput = z.looseObject({
  city: z.string(),
  enforced: z.looseObject({ diet: z.string(), avoid_allergens: z.array(z.string()) }),
  results: z.array(SearchRestaurant),
  total_restaurants: z.number(),
  total_dishes: z.number(),
  excluded_for_safety: z.number(),
  did_you_mean: z.array(z.looseObject({ restaurant_id: z.string(), name: z.string(), city: z.string() })),
  alternatives: z.array(SearchRestaurant),
  notes: z.array(z.string()),
});

export const MenuOutput = z.looseObject({
  restaurant: Restaurant,
  delivery: z.looseObject({ travel_minutes: z.number() }),
  dishes: z.array(Dish.extend({ safe_for_you: z.boolean(), conflicts: z.array(z.string()) })),
  safe_dish_count: z.number(),
  notes: z.array(z.string()),
});

export const CartMutationOutput = z.looseObject({
  message: z.string(),
  line: CartLine.nullable(),
  cart: CartOutput,
});

export const PreviewOutput = z.looseObject({
  confirmation_id: z.string(),
  expires_at: z.string(),
  restaurant: Restaurant,
  items: z.array(CartLine),
  total: z.number(),
  eta_minutes: z.number(),
  deliver_to: Address,
  warnings: z.array(Warning),
  requires_reconfirmation: z.boolean(),
  next_step: z.string(),
});

export const OrderOutput = z.looseObject({
  order_id: z.string(),
  status: z.enum(ORDER_STATUSES),
  status_label: z.string(),
  restaurant: z.looseObject({ restaurant_id: z.string(), name: z.string() }),
  items: z.array(CartLine),
  total: z.number(),
  placed_at: z.string(),
  eta_minutes: z.number(),
  eta_remaining_minutes: z.number().nullable(),
  can_cancel: z.boolean(),
  deliver_to: Address,
  timeline: z.array(z.looseObject({ status: z.string(), at: z.string().nullable(), reached: z.boolean() })),
});

export const ProfileOutput = z.looseObject({
  diet: z.string(),
  allergens: z.array(z.string()),
  city: z.string(),
  address_line: z.string(),
  default_budget: z.number().nullable(),
});

export const HistoryOutput = z.looseObject({
  preferences: z.looseObject({
    order_count: z.number(),
    usual_items: z.array(z.looseObject({ dish_id: z.string() })),
  }),
  orders: z.array(OrderOutput),
});

// ---------------------------------------------------------------- group orders and suggestions

export const GroupStartInputSchema = z.object({
  restaurant_id: z
    .string()
    .min(1)
    .max(80)
    .describe(
      "Restaurant for the group order (id like R001, or its exact name). It must be accepting orders.",
    ),
});

export const GroupRefInputSchema = z.object({
  code: z
    .string()
    .max(12)
    .optional()
    .describe("Group code from start_group_order. Defaults to the user's latest open group order."),
});

export const GroupCheckoutInputSchema = GroupRefInputSchema.extend({
  replace_cart: z
    .boolean()
    .optional()
    .describe("Set true only after the user agreed to replace a cart holding another restaurant's items."),
});

export const GroupOutput = z.looseObject({
  code: z.string(),
  status: z.string(),
  restaurant: Restaurant,
  participants: z.array(
    z.looseObject({ participant_id: z.string(), name: z.string(), is_host: z.boolean() }),
  ),
  items: z.array(CartLine),
  total: z.number(),
  share_path: z.string(),
  share_url: z.string().nullable(),
});

export const GroupStartOutput = z.looseObject({ group: GroupOutput, next_steps: z.string() });

export const GroupViewOutput = z.looseObject({ group: GroupOutput.nullable() });

export const GroupCheckoutOutput = z.looseObject({
  cart: CartOutput,
  replaced_cart: z.boolean(),
  message: z.string(),
});

export const SuggestionsOutput = z.looseObject({
  slot: z.string(),
  weather: z.looseObject({ summary: z.string() }).nullable(),
  suggestions: z.array(z.looseObject({ title: z.string(), reason: z.string(), prompt: z.string() })),
});
