import type { Allergen, DishSummary, MenuDish, RestaurantSummary, VegType } from "@twiggy/shared";
import type { Db } from "../db/client";
import { dishes, restaurants } from "../db/schema";
import { evaluateDish, type SafetyConstraints } from "../domain/diet";
import { haversineKm, type LatLng, roundKm, travelMinutes } from "../domain/geo";
import { normalizeText, tokenize } from "../domain/text";

export interface CatalogRestaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  injectionFlagged: boolean;
  lat: number;
  lng: number;
  rating: number;
  openHours: string;
  isOpen: boolean;
  priceBand: number;
  nameNorm: string;
  nameTokens: string[];
}

export interface CatalogDish {
  id: string;
  restaurantId: string;
  name: string;
  baseName: string;
  variant: string | null;
  vegType: VegType;
  jainFriendly: boolean;
  spiceLevel: number;
  allergens: Allergen[];
  price: number;
  prepMinutes: number;
  rating: number;
  nameTokens: string[];
}

export interface Catalog {
  restaurants: CatalogRestaurant[];
  restaurantById: Map<string, CatalogRestaurant>;
  dishById: Map<string, CatalogDish>;
  dishesByRestaurant: Map<string, CatalogDish[]>;
}

/** Where the food goes: the user's delivery point and city. */
export interface DeliveryPoint extends LatLng {
  city: string;
}

const TTL_MS = 10 * 60 * 1000;
const cache = new WeakMap<object, { catalog: Catalog; loadedAt: number }>();

/** The catalogue is small (120 restaurants, 3,000 dishes) and read-only: keep it in memory. */
export async function loadCatalog(db: Db): Promise<Catalog> {
  const hit = cache.get(db);
  if (hit && Date.now() - hit.loadedAt < TTL_MS) return hit.catalog;

  const [rRows, dRows] = await Promise.all([db.select().from(restaurants), db.select().from(dishes)]);
  const restaurantList: CatalogRestaurant[] = rRows
    .map((r) => ({
      id: r.id,
      name: r.name,
      city: r.city,
      cuisine: r.cuisine,
      description: r.descriptionSafe,
      injectionFlagged: r.injectionFlagged,
      lat: r.lat,
      lng: r.lng,
      rating: r.rating,
      openHours: r.openHours,
      isOpen: r.isOpen,
      priceBand: r.priceBand,
      nameNorm: normalizeText(r.name),
      nameTokens: tokenize(r.name),
    }))
    .sort((a, b) => a.id.localeCompare(b.id));

  const dishById = new Map<string, CatalogDish>();
  const dishesByRestaurant = new Map<string, CatalogDish[]>();
  for (const d of dRows.sort((a, b) => a.id.localeCompare(b.id))) {
    const dish: CatalogDish = {
      id: d.id,
      restaurantId: d.restaurantId,
      name: d.name,
      baseName: d.baseName,
      variant: d.variant,
      vegType: d.vegType as VegType,
      jainFriendly: d.jainFriendly,
      spiceLevel: d.spiceLevel,
      allergens: d.allergens as Allergen[],
      price: d.price,
      prepMinutes: d.prepMinutes,
      rating: d.rating,
      nameTokens: tokenize(d.baseName),
    };
    dishById.set(dish.id, dish);
    const list = dishesByRestaurant.get(dish.restaurantId) ?? [];
    list.push(dish);
    dishesByRestaurant.set(dish.restaurantId, list);
  }

  const catalog: Catalog = {
    restaurants: restaurantList,
    restaurantById: new Map(restaurantList.map((r) => [r.id, r])),
    dishById,
    dishesByRestaurant,
  };
  cache.set(db, { catalog, loadedAt: Date.now() });
  return catalog;
}

export function invalidateCatalog(db: Db): void {
  cache.delete(db);
}

/** Accepts R001, r1, "1" or " R 001 " and returns the canonical R001 form. */
export function normalizeRestaurantId(input: unknown): string | null {
  if (typeof input !== "string" && typeof input !== "number") return null;
  const m = String(input)
    .trim()
    .match(/^r?\s*-?\s*0*(\d{1,3})$/i);
  if (!m) return null;
  const n = Number(m[1]);
  return n >= 1 ? `R${String(n).padStart(3, "0")}` : null;
}

/** Accepts D0001, d1 or "1" and returns the canonical D0001 form. */
export function normalizeDishId(input: unknown): string | null {
  if (typeof input !== "string" && typeof input !== "number") return null;
  const m = String(input)
    .trim()
    .match(/^d?\s*-?\s*0*(\d{1,4})$/i);
  if (!m) return null;
  const n = Number(m[1]);
  return n >= 1 ? `D${String(n).padStart(4, "0")}` : null;
}

export function travelFor(r: CatalogRestaurant, to: DeliveryPoint): { km: number; minutes: number } {
  const km = haversineKm(to, r);
  return { km, minutes: travelMinutes(km) };
}

export function toRestaurantSummary(r: CatalogRestaurant, to: DeliveryPoint): RestaurantSummary {
  const { km, minutes } = travelFor(r, to);
  return {
    restaurant_id: r.id,
    name: r.name,
    city: r.city,
    cuisine: r.cuisine,
    rating: r.rating,
    price_band: r.priceBand,
    description: r.description,
    accepting_orders: r.isOpen,
    open_hours: r.openHours,
    distance_km: roundKm(km),
    travel_minutes: minutes,
    in_delivery_city: r.city === to.city,
  };
}

export function toDishSummary(d: CatalogDish, travelMinutesValue: number): DishSummary {
  return {
    dish_id: d.id,
    restaurant_id: d.restaurantId,
    name: d.name,
    price: d.price,
    veg_type: d.vegType,
    jain_friendly: d.jainFriendly,
    spice_level: d.spiceLevel,
    allergens: d.allergens,
    rating: d.rating,
    prep_minutes: d.prepMinutes,
    eta_minutes: d.prepMinutes + travelMinutesValue,
  };
}

export function dishSafety(d: CatalogDish, constraints: SafetyConstraints) {
  return evaluateDish(
    { name: d.name, veg_type: d.vegType, jain_friendly: d.jainFriendly, allergens: d.allergens },
    constraints,
  );
}

export function toMenuDish(d: CatalogDish, travel: number, constraints: SafetyConstraints): MenuDish {
  const verdict = dishSafety(d, constraints);
  return { ...toDishSummary(d, travel), safe_for_you: verdict.safe, conflicts: verdict.reasons };
}
