import { formatRupees, truncate } from "../domain/text";

/**
 * Tool results are trimmed before the model sees them: only the fields it needs to choose and
 * explain, and never restaurant descriptions. That keeps prompts inside free-tier token limits and
 * leaves third-party text out of the model's input entirely. Unsafe dishes are dropped too, so
 * the model cannot offer them.
 */

// biome-ignore lint/suspicious/noExplicitAny: tool results are loosely typed JSON
type Json = any;

/** Error codes that mean a guardrail refused something. */
export const GUARDRAIL_CODES = new Set([
  "ALLERGEN_CONFLICT",
  "DIET_CONFLICT",
  "AVOID_CONFLICT",
  "BUDGET_LIMIT",
  "RESTAURANT_CLOSED",
  "CONFIRMATION_REQUIRED",
  "RECONFIRMATION_REQUIRED",
  "CART_RESTAURANT_CONFLICT",
]);

function dish(d: Json) {
  return {
    dish_id: d.dish_id,
    name: d.name,
    price: d.price,
    veg: d.veg_type,
    ...(d.jain_friendly ? { jain: true } : {}),
    spice: d.spice_level,
    allergens: d.allergens,
    rating: d.rating,
    eta_min: d.eta_minutes,
    ...(d.match && d.match !== "exact" ? { match: d.match } : {}),
  };
}

function restaurant(r: Json) {
  return {
    restaurant_id: r.restaurant_id,
    name: r.name,
    cuisine: r.cuisine,
    rating: r.rating,
    accepting_orders: r.accepting_orders,
    ...(r.in_delivery_city === false ? { other_city: r.city } : {}),
    dishes: (r.matching_dishes ?? []).slice(0, 4).map(dish),
    ...(r.matching_dish_count > 4 ? { more_dishes: r.matching_dish_count - 4 } : {}),
  };
}

function cart(c: Json) {
  if (!c?.items?.length) return { empty: true };
  return {
    restaurant: c.restaurant?.name,
    restaurant_id: c.restaurant?.restaurant_id,
    items: c.items.map((i: Json) => ({
      dish_id: i.dish_id,
      name: i.name,
      qty: i.quantity,
      price: i.unit_price,
      spice: i.spice_level,
    })),
    total: c.total,
    eta_min: c.eta_minutes,
    ...(c.warnings?.length ? { warnings: c.warnings.map((w: Json) => w.code) } : {}),
  };
}

function order(o: Json) {
  return {
    order_id: o.order_id,
    status: o.status,
    restaurant: o.restaurant?.name,
    items: (o.items ?? []).map((i: Json) => `${i.quantity} × ${i.name}`).join(", "),
    total: o.total,
    eta_remaining_min: o.eta_remaining_minutes,
    can_cancel: o.can_cancel,
  };
}

function alternative(a: Json) {
  return {
    dish_id: a.dish_id,
    name: a.name,
    price: a.price,
    spice: a.spice_level,
    restaurant: a.restaurant_name,
    restaurant_id: a.restaurant_id,
    eta_min: a.eta_minutes,
  };
}

/** What the model sees for one tool result. */
export function compactForModel(name: string, ok: boolean, data: Json): unknown {
  if (!ok) {
    const e = data?.error ?? {};
    return {
      error: e.code ?? "ERROR",
      message: e.message ?? "The tool failed.",
      ...(Array.isArray(e.alternatives) && e.alternatives.length
        ? { safe_alternatives: e.alternatives.slice(0, 3).map(alternative) }
        : {}),
      ...(e.did_you_mean ? { did_you_mean: e.did_you_mean } : {}),
      ...(e.remaining_budget !== undefined ? { remaining_budget: e.remaining_budget } : {}),
      ...(e.cart_restaurant ? { cart_restaurant: e.cart_restaurant } : {}),
    };
  }
  switch (name) {
    case "search_restaurants":
      return {
        city: data.city,
        results: (data.results ?? []).slice(0, 5).map(restaurant),
        ...(data.alternatives?.length ? { alternatives: data.alternatives.slice(0, 3).map(restaurant) } : {}),
        ...(data.did_you_mean?.length
          ? {
              did_you_mean: data.did_you_mean.map(
                (d: Json) =>
                  `${d.name} (${d.restaurant_id}, ${d.city}${d.accepting_orders === false ? ", closed" : ""})`,
              ),
            }
          : {}),
        ...(data.excluded_for_safety ? { hidden_unsafe_dishes: data.excluded_for_safety } : {}),
        ...(data.notes?.length ? { notes: data.notes } : {}),
      };
    case "get_menu": {
      const safe = (data.dishes ?? []).filter((d: Json) => d.safe_for_you);
      return {
        restaurant: {
          restaurant_id: data.restaurant?.restaurant_id,
          name: data.restaurant?.name,
          cuisine: data.restaurant?.cuisine,
          rating: data.restaurant?.rating,
          accepting_orders: data.restaurant?.accepting_orders,
        },
        safe_dishes: safe.map(dish),
        hidden_unsafe_dishes: (data.dishes?.length ?? 0) - safe.length,
        ...(data.notes?.length ? { notes: data.notes } : {}),
      };
    }
    case "add_to_cart":
    case "update_cart_item":
    case "replace_cart_item":
      return { done: data.message, cart: cart(data.cart) };
    case "view_cart":
    case "clear_cart":
      return cart(data);
    case "preview_order":
      return {
        preview_shown_to_user: true,
        total: data.total,
        eta_min: data.eta_minutes,
        items: (data.items ?? []).map((i: Json) => `${i.quantity} × ${i.name}`).join(", "),
        deliver_to: data.deliver_to?.address_line,
        needs_two_confirmations: data.requires_reconfirmation,
        ...(data.warnings?.length ? { warnings: data.warnings.map((w: Json) => w.message) } : {}),
      };
    case "track_order":
    case "cancel_order":
      return order(data);
    case "get_order_history":
      return {
        usuals: (data.preferences?.usual_items ?? []).map((u: Json) => ({
          dish_id: u.dish_id,
          name: u.name,
          restaurant: u.restaurant_name,
          restaurant_id: u.restaurant_id,
          times_ordered: u.times_ordered,
          accepting_orders: u.accepting_orders,
        })),
        favourite_cuisines: data.preferences?.favourite_cuisines,
        typical_spend: data.preferences?.typical_spend,
        recent_orders: (data.orders ?? []).slice(0, 3).map(order),
      };
    case "get_suggestions":
      return {
        slot: data.slot,
        weather: data.weather?.summary ?? null,
        picks: (data.suggestions ?? []).map((s: Json) =>
          s.dish
            ? {
                why: s.title,
                dish_id: s.dish.dish_id,
                name: s.dish.name,
                restaurant: s.dish.restaurant_name,
                restaurant_id: s.dish.restaurant_id,
                price: s.dish.price,
                eta_min: s.dish.eta_minutes,
              }
            : { why: s.title, ask: s.prompt },
        ),
      };
    case "start_group_order":
      return {
        code: data.group?.code,
        share_link: data.group?.share_url ?? data.group?.share_path,
        restaurant: data.group?.restaurant?.name,
        shown_to_user: true,
        open_for: "3 hours",
      };
    case "checkout_group_order":
      return { done: data.message, cart: cart(data.cart) };
    default:
      return data;
  }
}

/** One line for the visible tool trace. */
export function summarize(name: string, ok: boolean, data: Json): string {
  if (!ok) {
    const e = data?.error ?? {};
    return truncate(`${e.code ?? "ERROR"}: ${e.message ?? "failed"}`, 160);
  }
  switch (name) {
    case "search_restaurants": {
      const n = data.results?.length ?? 0;
      if (n === 0) return truncate(`No matches. ${data.notes?.[0] ?? ""}`.trim(), 160);
      const dishes = data.results.reduce((s: number, r: Json) => s + (r.matching_dishes?.length ?? 0), 0);
      return `${n} restaurant${n === 1 ? "" : "s"}, ${dishes} matching dish${dishes === 1 ? "" : "es"}${
        data.excluded_for_safety ? ` (${data.excluded_for_safety} hidden as unsafe)` : ""
      }`;
    }
    case "get_menu": {
      const safe = (data.dishes ?? []).filter((d: Json) => d.safe_for_you).length;
      return `${data.restaurant?.name}: ${safe} of ${data.dishes?.length ?? 0} dishes safe for you`;
    }
    case "add_to_cart":
    case "update_cart_item":
    case "replace_cart_item":
      return truncate(String(data.message ?? "Cart updated"), 160);
    case "view_cart":
    case "clear_cart":
      return data.items?.length ? `${data.item_count} item(s), ${formatRupees(data.total)}` : "Cart is empty";
    case "preview_order":
      return `Preview ${formatRupees(data.total)}, ETA ${data.eta_minutes} min${data.requires_reconfirmation ? ", needs two confirmations" : ""}`;
    case "place_order":
      return `Order ${data.order_id} placed, ${formatRupees(data.total)}`;
    case "track_order":
      return `${data.order_id}: ${data.status_label}`;
    case "cancel_order":
      return `${data.order_id} cancelled`;
    case "get_order_history":
      return `${data.preferences?.order_count ?? 0} past orders, ${data.preferences?.usual_items?.length ?? 0} usual dishes`;
    case "get_suggestions":
      return `${data.suggestions?.length ?? 0} picks for ${String(data.slot ?? "now").toLowerCase()}`;
    case "start_group_order":
      return `Group ${data.group?.code} open at ${data.group?.restaurant?.name}`;
    case "checkout_group_order":
      return truncate(String(data.message ?? "Group order moved to the cart"), 160);
    default:
      return "Done";
  }
}
