import type { Allergen, Diet, MenuDish, RestaurantSummary } from "@twiggy/shared";
import type { AppContext } from "../context";
import { normalizeAllergens, normalizeDiet } from "../domain/normalize";
import { normalizeText, similarity } from "../domain/text";
import { notFound } from "../lib/errors";
import { deliveryPoint } from "./cart";
import {
  type Catalog,
  type CatalogRestaurant,
  loadCatalog,
  normalizeRestaurantId,
  toMenuDish,
  toRestaurantSummary,
  travelFor,
} from "./catalog";
import { type SearchParams, type SearchResult, searchCatalog } from "./search";
import { eaterConstraints, type UserContext } from "./users";

/** Loose per-request safety input as tools receive it: free-text allergens and diet words. */
export interface LooseSafetyInput {
  avoid_allergens?: string[];
  diet?: string;
}

export interface NormalizedSafety {
  diet?: Diet;
  avoid_allergens?: Allergen[];
  avoid_keywords?: string[];
}

/** "peanuts" → peanut, "nuts" → peanut + tree_nut, "fish" → name keyword; diet synonyms → canonical. */
export function normalizeSafetyInput(input: LooseSafetyInput): NormalizedSafety {
  const out: NormalizedSafety = {};
  if (input.avoid_allergens?.length) {
    const n = normalizeAllergens(input.avoid_allergens);
    if (n.allergens.length) out.avoid_allergens = n.allergens;
    if (n.keywords.length) out.avoid_keywords = n.keywords;
  }
  if (input.diet) {
    const d = normalizeDiet(input.diet);
    if (d) {
      out.diet = d.diet;
      if (d.impliedAllergens.length) {
        out.avoid_allergens = [...new Set([...(out.avoid_allergens ?? []), ...d.impliedAllergens])];
      }
    }
  }
  return out;
}

export type SearchInput = Omit<SearchParams, "avoid_allergens" | "avoid_keywords" | "diet"> &
  LooseSafetyInput;

export async function searchRestaurants(
  ctx: AppContext,
  user: UserContext,
  input: SearchInput,
): Promise<SearchResult> {
  const catalog = await loadCatalog(ctx.db);
  const safety = normalizeSafetyInput(input);
  return searchCatalog(
    catalog,
    { point: deliveryPoint(user.profile), constraints: eaterConstraints(user.profile) },
    {
      ...input,
      diet: safety.diet,
      avoid_allergens: safety.avoid_allergens,
      avoid_keywords: safety.avoid_keywords,
    },
  );
}

export interface MenuView {
  restaurant: RestaurantSummary;
  delivery: { distance_km: number; travel_minutes: number; eta_minutes_min: number; eta_minutes_max: number };
  dishes: MenuDish[];
  safe_dish_count: number;
  notes: string[];
}

/** Finds a restaurant by id (R001, r1, 1) or by its exact name. */
export function resolveRestaurant(catalog: Catalog, input: string): CatalogRestaurant {
  const id = normalizeRestaurantId(input);
  const byId = id ? catalog.restaurantById.get(id) : undefined;
  if (byId) return byId;
  const wanted = normalizeText(input);
  const byName = catalog.restaurants.find((r) => r.nameNorm === wanted);
  if (byName) return byName;
  const suggestions = catalog.restaurants
    .map((r) => ({ r, s: similarity(input, r.name) }))
    .sort((a, b) => b.s - a.s)
    .slice(0, 3)
    .map(({ r }) => ({ restaurant_id: r.id, name: r.name, city: r.city }));
  throw notFound(
    "RESTAURANT_NOT_FOUND",
    `No restaurant "${input}". Use an id from search_restaurants, e.g. R001.`,
    {
      did_you_mean: suggestions,
    },
  );
}

export async function getMenu(
  ctx: AppContext,
  user: UserContext,
  input: { restaurant_id: string } & LooseSafetyInput,
): Promise<MenuView> {
  const catalog = await loadCatalog(ctx.db);
  const restaurant = resolveRestaurant(catalog, input.restaurant_id);
  const point = deliveryPoint(user.profile);
  const constraints = eaterConstraints(user.profile, normalizeSafetyInput(input));
  const { km, minutes } = travelFor(restaurant, point);
  const dishes = (catalog.dishesByRestaurant.get(restaurant.id) ?? []).map((d) =>
    toMenuDish(d, minutes, constraints),
  );
  const notes: string[] = [];
  if (!restaurant.isOpen) notes.push(`${restaurant.name} is closed and cannot take orders right now.`);
  if (restaurant.city !== user.profile.city) {
    notes.push(
      `${restaurant.name} is in ${restaurant.city}; the delivery address is in ${user.profile.city}.`,
    );
  }
  const safeCount = dishes.filter((d) => d.safe_for_you).length;
  if (safeCount < dishes.length) {
    notes.push(
      `${dishes.length - safeCount} dishes conflict with the user's diet or allergies (safe_for_you: false). Do not offer them.`,
    );
  }
  const preps = dishes.map((d) => d.prep_minutes);
  return {
    restaurant: toRestaurantSummary(restaurant, point),
    delivery: {
      distance_km: Math.round(km * 10) / 10,
      travel_minutes: minutes,
      eta_minutes_min: Math.min(...preps) + minutes,
      eta_minutes_max: Math.max(...preps) + minutes,
    },
    dishes,
    safe_dish_count: safeCount,
    notes,
  };
}
