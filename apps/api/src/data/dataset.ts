import dishesJson from "../../../../twiggy_genie_v1/dishes.json" with { type: "json" };
import restaurantsJson from "../../../../twiggy_genie_v1/restaurants.json" with { type: "json" };

/** Restaurant record exactly as it appears in the dataset. */
export interface RawRestaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
}

/** Dish record exactly as it appears in the dataset. */
export interface RawDish {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: string;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
}

export const RAW_RESTAURANTS: RawRestaurant[] = restaurantsJson as RawRestaurant[];
export const RAW_DISHES: RawDish[] = dishesJson as RawDish[];

const VARIANT_RE = /\s*\((Regular|Large|Combo|Special)\)\s*$/;

/** "Veg Thali (Coastal) (Large)" → { base: "Veg Thali (Coastal)", variant: "Large" }. */
export function splitDishName(name: string): { base: string; variant: string | null } {
  const m = name.match(VARIANT_RE);
  if (!m || m.index === undefined) return { base: name.trim(), variant: null };
  return { base: name.slice(0, m.index).trim(), variant: m[1] ?? null };
}
