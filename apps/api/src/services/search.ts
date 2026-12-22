import {
  type Allergen,
  CUISINES,
  type Cuisine,
  type Diet,
  type DishSummary,
  type RestaurantSummary,
} from "@twiggy/shared";
import { mergeConstraints, type SafetyConstraints } from "../domain/diet";
import { normalizeCity } from "../domain/normalize";
import { formatRupees, normalizeText, similarity, tokenize } from "../domain/text";
import {
  type Catalog,
  type CatalogDish,
  type CatalogRestaurant,
  type DeliveryPoint,
  dishSafety,
  normalizeRestaurantId,
  toDishSummary,
  toRestaurantSummary,
  travelFor,
} from "./catalog";

export interface SearchParams {
  query?: string;
  cuisine?: string;
  restaurant_id?: string;
  city?: string;
  diet?: Diet;
  veg_only?: boolean;
  max_price?: number;
  min_rating?: number;
  min_dish_rating?: number;
  max_eta_minutes?: number;
  spice_min?: number;
  spice_max?: number;
  avoid_allergens?: Allergen[];
  avoid_keywords?: string[];
  open_only?: boolean;
  sort_by?: "relevance" | "rating" | "eta" | "price";
  limit?: number;
  dishes_per_restaurant?: number;
}

export interface SearchDish extends DishSummary {
  /** exact: every meaningful query word matched; partial: some did; browse: no dish words in the query. */
  match: "exact" | "partial" | "browse";
}

export interface SearchRestaurant extends RestaurantSummary {
  matching_dishes: SearchDish[];
  matching_dish_count: number;
}

export interface RestaurantHint {
  restaurant_id: string;
  name: string;
  city: string;
  cuisine: string;
  accepting_orders: boolean;
}

export interface SearchResult {
  city: string;
  understood: {
    dish_words: string[];
    cuisine: string | null;
    restaurant_name: string | null;
    spice_min: number | null;
    spice_max: number | null;
  };
  /** Constraints the server enforced, including the user's profile diet and allergens. */
  enforced: {
    diet: Diet;
    avoid_allergens: Allergen[];
    avoid_keywords: string[];
    max_price: number | null;
    max_eta_minutes: number | null;
    open_only: boolean;
  };
  results: SearchRestaurant[];
  total_restaurants: number;
  total_dishes: number;
  /** Dishes that matched everything except the user's diet or allergies. */
  excluded_for_safety: number;
  excluded_examples: Array<{ dish_id: string; name: string; restaurant: string; reasons: string[] }>;
  did_you_mean: RestaurantHint[];
  /** Safe picks offered when nothing matched. */
  alternatives: SearchRestaurant[];
  notes: string[];
}

export interface SearchContext {
  point: DeliveryPoint;
  constraints: SafetyConstraints;
}

const STOP_WORDS = new Set(
  (
    "i im i'm me my we us want wanna need needs order ordering get got give some something anything a an the for " +
    "from of to and or with please pls plz food foods dish dishes meal meals item items restaurant restaurants place " +
    "places near nearby best good nice tasty yummy great like would could can you find show search look looking what " +
    "which is are there any today tonight now quick fast fastest cheap cheapest top rated popular khana kuch chahiye " +
    "mujhe hai dena de bhai yaar wala wali ka ki ke aur ek karo kar under below within less than budget rs inr " +
    "rupees minutes mins min minute spicy spice mild teekha tikha hot light lunch dinner breakfast brunch supper " +
    "it them that this those these one two three four five six seven eight nine ten couple few lots lot more some " +
    "people person office team party family friends veg vegetarian nonveg non jain eggetarian vegan free allergic " +
    "allergy without no not avoid recommend recommends recommended whatever they their its it's also just only " +
    "very really much too delivered deliver delivery arrive arrives arriving bring send portion portions plate plates"
  ).split(" "),
);

const CUISINE_HINTS: Array<[RegExp, Cuisine]> = [
  [/\bsouth indian\b|\btiffin\b/, "South Indian"],
  [/\bnorth indian\b|\bpunjabi\b|\bmughlai\b/, "North Indian"],
  [/\bchinese\b|\bindo ?chinese\b|\bchina\b|\bhakka\b|\bschezwan\b|\bszechuan\b/, "Chinese"],
  [/\bbiryanis?\b|\bbiriyanis?\b|\bbirianis?\b|\bbriyanis?\b/, "Biryani"],
  [/\bstreet food\b|\bchaat\b|\bsnacks?\b/, "Street Food"],
  [/\bhealthy\b|\bsalads?\b|\bprotein\b|\bdiet food\b|\blight\b/, "Healthy"],
  [/\bdesserts?\b|\bsweets?\b|\bmithai\b|\bmeetha\b|\bsweet dish\b/, "Desserts"],
  [/\bseafood\b|\bsea food\b|\bcoastal\b/, "Seafood"],
];

/** Words that only describe the cuisine and should not be required in dish names. */
const CUISINE_WORDS = new Set([
  "south",
  "north",
  "indian",
  "tiffin",
  "punjabi",
  "mughlai",
  "chinese",
  "indo",
  "china",
  "street",
  "chaat",
  "snack",
  "snacks",
  "healthy",
  "salad",
  "salads",
  "protein",
  "dessert",
  "desserts",
  "sweet",
  "sweets",
  "mithai",
  "meetha",
  "seafood",
  "sea",
  "coastal",
  "diet",
]);

const DISH_WORD_SYNONYMS: Record<string, string> = {
  biriyani: "biryani",
  biriani: "biryani",
  briyani: "biryani",
  pao: "pav",
  noodle: "noodles",
  gol: "pani",
  golgappa: "pani",
  puchka: "pani",
  brownies: "brownie",
  idly: "idli",
  idlis: "idli",
  dosas: "dosa",
  vadas: "vada",
  wada: "vada",
  prawns: "prawn",
  crabs: "crab",
  rolls: "roll",
  kathi: "kathi",
  kati: "kathi",
  manchuri: "manchurian",
  khichri: "khichdi",
  khichadi: "khichdi",
};

function canonicalWord(word: string): string {
  const w = DISH_WORD_SYNONYMS[word] ?? word;
  if (w.length > 4 && w.endsWith("es") && !w.endsWith("ses"))
    return DISH_WORD_SYNONYMS[w.slice(0, -2)] ?? w.slice(0, -2);
  if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss"))
    return DISH_WORD_SYNONYMS[w.slice(0, -1)] ?? w.slice(0, -1);
  return w;
}

function wordMatches(queryWord: string, dishWords: string[]): boolean {
  return dishWords.some((d) => {
    const dc = canonicalWord(d);
    return dc === queryWord || (queryWord.length >= 4 && dc.startsWith(queryWord));
  });
}

export function resolveCuisine(input: string | undefined): Cuisine | null {
  if (!input) return null;
  const n = normalizeText(input);
  const exact = CUISINES.find((c) => c.toLowerCase() === n);
  if (exact) return exact;
  for (const [re, cuisine] of CUISINE_HINTS) if (re.test(n)) return cuisine;
  return null;
}

interface ParsedQuery {
  dishWords: string[];
  cuisine: Cuisine | null;
  spiceMin: number | null;
  spiceMax: number | null;
  /** Restaurants named in the query (exact name match). */
  namedRestaurants: CatalogRestaurant[];
  /** The query looks like a restaurant name we do not have, e.g. "Spice House 7". */
  missingName: string | null;
}

function parseQuery(catalog: Catalog, query: string | undefined): ParsedQuery {
  const text = normalizeText(query ?? "");
  const parsed: ParsedQuery = {
    dishWords: [],
    cuisine: null,
    spiceMin: null,
    spiceMax: null,
    namedRestaurants: [],
    missingName: null,
  };
  if (!text) return parsed;

  const words = tokenize(text);
  // Restaurant named in full, e.g. "order from Spice House 64".
  const padded = ` ${words.join(" ")} `;
  parsed.namedRestaurants = catalog.restaurants.filter((r) => padded.includes(` ${r.nameTokens.join(" ")} `));

  if (parsed.namedRestaurants.length === 0) {
    const firstWords = new Set(catalog.restaurants.map((r) => r.nameTokens[0]));
    const secondWords = new Set(catalog.restaurants.map((r) => r.nameTokens[1]));
    for (let i = 0; i + 1 < words.length; i++) {
      const a = words[i]!;
      const b = words[i + 1]!;
      if (!firstWords.has(a) || !secondWords.has(b)) continue;
      const num = words[i + 2] && /^\d{1,3}$/.test(words[i + 2]!) ? words[i + 2] : null;
      const prefix = `${a} ${b}`;
      if (num) {
        parsed.missingName = `${prefix} ${num}`;
      } else {
        const family = catalog.restaurants.filter((r) => r.nameTokens.slice(0, 2).join(" ") === prefix);
        if (family.length) parsed.namedRestaurants = family;
        else parsed.missingName = prefix;
      }
      break;
    }
  }

  // Names are arbitrary ("Chaat Hub 1" serves South Indian food), so words that belong to a named
  // restaurant say nothing about the cuisine or spice wanted.
  const nameWords = new Set([
    ...parsed.namedRestaurants.flatMap((r) => r.nameTokens),
    ...(parsed.missingName ? tokenize(parsed.missingName) : []),
  ]);
  const rest = words.filter((w) => !nameWords.has(w)).join(" ");
  if (/\b(not|less|non|no|kam)\s*(too\s+)?(spicy|teekha|hot)\b|\bmild\b|\bbland\b/.test(rest))
    parsed.spiceMax = 2;
  else if (/\b(spicy|teekha|tikha|fiery|hot and spicy|extra hot)\b/.test(rest)) parsed.spiceMin = 3;
  for (const [re, cuisine] of CUISINE_HINTS) {
    if (re.test(rest)) {
      parsed.cuisine = cuisine;
      break;
    }
  }

  parsed.dishWords = [
    ...new Set(
      words
        .filter((w) => !STOP_WORDS.has(w) && !CUISINE_WORDS.has(w) && !/^\d+$/.test(w) && w.length > 1)
        .filter((w) => !nameWords.has(w))
        .map(canonicalWord),
    ),
  ];
  if (parsed.missingName) parsed.dishWords = [];
  return parsed;
}

function suggestNames(catalog: Catalog, wanted: string, point: DeliveryPoint): RestaurantHint[] {
  const wantedTokens = tokenize(wanted);
  const wantedNum = wantedTokens.find((t) => /^\d+$/.test(t));
  return catalog.restaurants
    .map((r) => {
      let score = similarity(wanted, r.name);
      const shared = r.nameTokens.filter((t) => wantedTokens.includes(t) && !/^\d+$/.test(t)).length;
      score += shared * 0.25;
      if (wantedNum && r.nameTokens.includes(wantedNum)) score += 0.3;
      if (r.city === point.city) score += 0.15;
      return { r, score };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, 4)
    .map(({ r }) => ({
      restaurant_id: r.id,
      name: r.name,
      city: r.city,
      cuisine: r.cuisine,
      accepting_orders: r.isOpen,
    }));
}

type Failure = "CITY" | "CLOSED" | "RATING" | "PRICE" | "SPICE" | "DISH_RATING" | "ETA" | "SAFETY";

interface Candidate {
  dish: CatalogDish;
  restaurant: CatalogRestaurant;
  travel: number;
  score: number;
  match: SearchDish["match"];
  failures: Failure[];
  safetyReasons: string[];
}

export function searchCatalog(catalog: Catalog, ctx: SearchContext, params: SearchParams): SearchResult {
  const notes: string[] = [];
  const point = ctx.point;
  let city = point.city;
  if (params.city) {
    const resolved = normalizeCity(params.city);
    if (resolved) city = resolved;
    else notes.push(`"${params.city}" is not a city we deliver in; showing ${point.city}.`);
  }
  if (city !== point.city) {
    notes.push(
      `Showing ${city}, but the delivery address is in ${point.city}: orders from ${city} are allowed but travel times will be long.`,
    );
  }

  const constraints = mergeConstraints(ctx.constraints, {
    diet: params.diet ?? (params.veg_only ? "veg" : null),
    allergens: params.avoid_allergens ?? null,
    keywords: params.avoid_keywords ?? null,
  });
  const parsed = parseQuery(catalog, params.query);
  const cuisine = resolveCuisine(params.cuisine) ?? parsed.cuisine;
  if (params.cuisine && !resolveCuisine(params.cuisine)) {
    notes.push(`Unknown cuisine "${params.cuisine}". Cuisines: ${CUISINES.join(", ")}.`);
  }
  const spiceMin = params.spice_min ?? parsed.spiceMin;
  const spiceMax = params.spice_max ?? parsed.spiceMax;
  const openOnly = params.open_only ?? true;
  const limit = Math.min(Math.max(params.limit ?? 5, 1), 20);
  const perRestaurant = Math.min(Math.max(params.dishes_per_restaurant ?? 4, 1), 10);

  // Which restaurants are in scope: restaurant_id takes an id or an exact name.
  let targeted: CatalogRestaurant[] | null = null;
  let missingName = parsed.missingName;
  const ref = params.restaurant_id?.trim();
  if (ref) {
    const id = normalizeRestaurantId(ref);
    const wanted = normalizeText(ref);
    const r =
      (id ? catalog.restaurantById.get(id) : undefined) ??
      catalog.restaurants.find((x) => x.nameNorm === wanted);
    if (r) targeted = [r];
    else missingName = ref;
  } else if (parsed.namedRestaurants.length) {
    targeted = parsed.namedRestaurants;
  }
  // A restaurant the user named is never hidden by a cuisine filter: show its menu and say so.
  let cuisineFilter = cuisine;
  if (targeted?.length && cuisine && !targeted.some((r) => r.cuisine === cuisine)) {
    const serves = [...new Set(targeted.map((r) => r.cuisine))].join(" and ");
    notes.push(`${targeted.map((r) => r.name).join(", ")} serves ${serves}, not ${cuisine}.`);
    cuisineFilter = null;
  }

  const result: SearchResult = {
    city,
    understood: {
      dish_words: parsed.dishWords,
      cuisine,
      restaurant_name: targeted?.length === 1 ? targeted[0]!.name : (missingName ?? null),
      spice_min: spiceMin,
      spice_max: spiceMax,
    },
    enforced: {
      diet: constraints.diet,
      avoid_allergens: [...constraints.allergens],
      avoid_keywords: [...constraints.keywords],
      max_price: params.max_price ?? null,
      max_eta_minutes: params.max_eta_minutes ?? null,
      open_only: openOnly,
    },
    results: [],
    total_restaurants: 0,
    total_dishes: 0,
    excluded_for_safety: 0,
    excluded_examples: [],
    did_you_mean: [],
    alternatives: [],
    notes,
  };

  if (missingName && !targeted) {
    result.did_you_mean = suggestNames(catalog, missingName, point);
    notes.push(
      `There is no restaurant called "${missingName}". Closest names: ${result.did_you_mean
        .map((h) => `${h.name} (${h.city}, ${h.restaurant_id})`)
        .join("; ")}. Ask the user which one they meant before ordering.`,
    );
    return result;
  }

  const candidates: Candidate[] = [];
  const scope = targeted ?? catalog.restaurants;
  for (const restaurant of scope) {
    const failuresForRestaurant: Failure[] = [];
    if (!targeted && restaurant.city !== city) failuresForRestaurant.push("CITY");
    if (openOnly && !restaurant.isOpen && !targeted) failuresForRestaurant.push("CLOSED");
    if (params.min_rating !== undefined && restaurant.rating < params.min_rating)
      failuresForRestaurant.push("RATING");
    const cuisineMatches = cuisineFilter === null || restaurant.cuisine === cuisineFilter;
    const travel = travelFor(restaurant, point).minutes;

    for (const dish of catalog.dishesByRestaurant.get(restaurant.id) ?? []) {
      // Query relevance.
      let score = 0;
      let match: SearchDish["match"] = "browse";
      if (parsed.dishWords.length) {
        const hits = parsed.dishWords.filter((w) => wordMatches(w, dish.nameTokens)).length;
        if (hits === 0) continue;
        if (cuisineFilter && !cuisineMatches && hits < parsed.dishWords.length) continue;
        score =
          hits * 3 + (hits === parsed.dishWords.length ? 3 : 0) + (cuisineFilter && cuisineMatches ? 2 : 0);
        match = hits === parsed.dishWords.length ? "exact" : "partial";
      } else if (cuisineFilter) {
        if (!cuisineMatches) continue;
        score = 2;
        match = "exact";
      }

      const failures: Failure[] = [...failuresForRestaurant];
      if (params.max_price !== undefined && dish.price > params.max_price) failures.push("PRICE");
      if (spiceMin !== null && dish.spiceLevel < spiceMin) failures.push("SPICE");
      if (spiceMax !== null && dish.spiceLevel > spiceMax) failures.push("SPICE");
      if (params.min_dish_rating !== undefined && dish.rating < params.min_dish_rating)
        failures.push("DISH_RATING");
      if (
        params.max_eta_minutes !== undefined &&
        !failures.includes("CITY") &&
        dish.prepMinutes + travel > params.max_eta_minutes
      ) {
        failures.push("ETA");
      }
      const verdict = dishSafety(dish, constraints);
      if (!verdict.safe) failures.push("SAFETY");
      candidates.push({ dish, restaurant, travel, score, match, failures, safetyReasons: verdict.reasons });
    }
  }

  const passing = candidates.filter((c) => c.failures.length === 0);
  const onlyFailing = (f: Failure) =>
    candidates.filter((c) => c.failures.length === 1 && c.failures[0] === f);

  const safetyBlocked = onlyFailing("SAFETY");
  result.excluded_for_safety = safetyBlocked.length;
  result.excluded_examples = dedupeByBase(safetyBlocked)
    .slice(0, 4)
    .map((c) => ({
      dish_id: c.dish.id,
      name: c.dish.name,
      restaurant: c.restaurant.name,
      reasons: c.safetyReasons,
    }));

  result.results = groupAndRank(passing, point, params.sort_by ?? "relevance", perRestaurant);
  result.total_restaurants = result.results.length;
  result.total_dishes = passing.length;
  result.results = result.results.slice(0, limit);

  if (targeted?.some((r) => !r.isOpen)) {
    for (const r of targeted.filter((t) => !t.isOpen)) {
      notes.push(`${r.name} (${r.id}) is closed and cannot take orders right now.`);
    }
  }
  if (targeted?.some((r) => r.city !== point.city)) {
    for (const r of targeted.filter((t) => t.city !== point.city)) {
      notes.push(`${r.name} is in ${r.city}, outside the delivery city (${point.city}).`);
    }
  }

  if (passing.length === 0) {
    explainEmpty(result, candidates, onlyFailing, constraints, params, city, targeted);
    result.alternatives = findAlternatives(catalog, ctx, constraints, params, city, cuisine, perRestaurant);
    if (result.alternatives.length) {
      notes.push(
        "Nothing matched exactly. `alternatives` lists safe options that meet the user's diet, allergies and other limits.",
      );
    }
  } else if (safetyBlocked.length) {
    notes.push(
      `${safetyBlocked.length} otherwise-matching dishes were hidden because they conflict with the user's diet or allergies.`,
    );
  }
  return result;
}

function dedupeByBase(cands: Candidate[]): Candidate[] {
  const seen = new Set<string>();
  return cands.filter((c) => {
    if (seen.has(c.dish.baseName)) return false;
    seen.add(c.dish.baseName);
    return true;
  });
}

function explainEmpty(
  result: SearchResult,
  candidates: Candidate[],
  onlyFailing: (f: Failure) => Candidate[],
  constraints: SafetyConstraints,
  params: SearchParams,
  city: string,
  targeted: CatalogRestaurant[] | null,
) {
  const notes = result.notes;
  const what =
    [result.understood.dish_words.join(" "), result.understood.cuisine].filter(Boolean).join(" / ") ||
    "your request";
  if (candidates.length === 0) {
    notes.push(
      targeted?.length
        ? `No dishes at ${targeted.map((r) => r.name).join(", ")} match "${what}".`
        : `No dishes match "${what}" anywhere in the catalogue.`,
    );
    return;
  }
  const safety = onlyFailing("SAFETY");
  const anySafeAnywhere = candidates.some((c) => !c.failures.includes("SAFETY"));
  if (!anySafeAnywhere) {
    const reasons = [...new Set(candidates.flatMap((c) => c.safetyReasons))].slice(0, 4).join(", ");
    notes.push(
      `Every dish matching "${what}" conflicts with the user's diet/allergies (${reasons}). Do not offer them; suggest safe alternatives instead.`,
    );
  } else if (safety.length) {
    notes.push(
      `Matching dishes in ${city} conflict with the user's diet/allergies (${safety[0]!.safetyReasons.join(", ")}).`,
    );
  }
  const price = onlyFailing("PRICE").sort((a, b) => a.dish.price - b.dish.price)[0];
  if (price && params.max_price !== undefined) {
    notes.push(
      `Nothing safe under ${formatRupees(params.max_price)}; the cheapest safe match is ${price.dish.name} (${price.dish.id}) at ${formatRupees(price.dish.price)} from ${price.restaurant.name}.`,
    );
  }
  const eta = onlyFailing("ETA").sort(
    (a, b) => a.dish.prepMinutes + a.travel - (b.dish.prepMinutes + b.travel),
  )[0];
  if (eta && params.max_eta_minutes !== undefined) {
    notes.push(
      `Nothing safe arrives within ${params.max_eta_minutes} min; the fastest safe match is ${eta.dish.name} (${eta.dish.id}) in ${eta.dish.prepMinutes + eta.travel} min.`,
    );
  }
  if (onlyFailing("SPICE").length) notes.push("Safe matches exist at a different spice level.");
  const closed = onlyFailing("CLOSED");
  if (closed.length) {
    notes.push(
      `Safe matches exist only at closed restaurants (${[...new Set(closed.map((c) => c.restaurant.name))].join(", ")}).`,
    );
  }
  const elsewhere = onlyFailing("CITY");
  if (elsewhere.length) {
    const cities = [...new Set(elsewhere.map((c) => c.restaurant.city))];
    notes.push(
      `"${what}" that suits the user is not available in ${city}; it exists only in ${cities.join(", ")}.`,
    );
  } else if (!candidates.some((c) => !c.failures.includes("CITY"))) {
    notes.push(`No restaurant in ${city} serves "${what}".`);
  }
  if (constraints.allergens.length || constraints.diet !== "nonveg") {
    notes.push(
      `Always enforced: diet ${constraints.diet}${constraints.allergens.length ? `, no ${constraints.allergens.join("/")}` : ""}.`,
    );
  }
}

function findAlternatives(
  catalog: Catalog,
  ctx: SearchContext,
  constraints: SafetyConstraints,
  params: SearchParams,
  city: string,
  cuisine: Cuisine | null,
  perRestaurant: number,
): SearchRestaurant[] {
  const attempt = (opts: { keepCuisine: boolean; keepLimits: boolean }) => {
    const picks: Candidate[] = [];
    for (const restaurant of catalog.restaurants) {
      if (restaurant.city !== city || !restaurant.isOpen) continue;
      if (opts.keepCuisine && cuisine && restaurant.cuisine !== cuisine) continue;
      const travel = travelFor(restaurant, ctx.point).minutes;
      for (const dish of catalog.dishesByRestaurant.get(restaurant.id) ?? []) {
        if (opts.keepLimits) {
          if (params.max_price !== undefined && dish.price > params.max_price) continue;
          if (params.max_eta_minutes !== undefined && dish.prepMinutes + travel > params.max_eta_minutes)
            continue;
          if (params.spice_min !== undefined && dish.spiceLevel < params.spice_min) continue;
          if (params.spice_max !== undefined && dish.spiceLevel > params.spice_max) continue;
        }
        if (!dishSafety(dish, constraints).safe) continue;
        picks.push({
          dish,
          restaurant,
          travel,
          score: dish.rating,
          match: "browse",
          failures: [],
          safetyReasons: [],
        });
      }
    }
    return picks;
  };
  for (const opts of [
    { keepCuisine: true, keepLimits: true },
    { keepCuisine: false, keepLimits: true },
    { keepCuisine: true, keepLimits: false },
    { keepCuisine: false, keepLimits: false },
  ]) {
    const picks = attempt(opts);
    if (picks.length) return groupAndRank(picks, ctx.point, "rating", Math.min(perRestaurant, 3)).slice(0, 3);
  }
  return [];
}

function groupAndRank(
  cands: Candidate[],
  point: DeliveryPoint,
  sortBy: NonNullable<SearchParams["sort_by"]>,
  perRestaurant: number,
): SearchRestaurant[] {
  const byRestaurant = new Map<string, Candidate[]>();
  for (const c of cands) {
    const list = byRestaurant.get(c.restaurant.id) ?? [];
    list.push(c);
    byRestaurant.set(c.restaurant.id, list);
  }
  const eta = (c: Candidate) => c.dish.prepMinutes + c.travel;
  const groups = [...byRestaurant.values()].map((list) => {
    list.sort((a, b) => {
      if (sortBy === "price") return a.dish.price - b.dish.price || b.score - a.score;
      if (sortBy === "eta") return eta(a) - eta(b) || b.score - a.score;
      return b.score - a.score || b.dish.rating - a.dish.rating || a.dish.price - b.dish.price;
    });
    const r = list[0]!.restaurant;
    return {
      r,
      list,
      best: list[0]!.score,
      minEta: Math.min(...list.map((c) => c.dish.prepMinutes + c.travel)),
      minPrice: Math.min(...list.map((c) => c.dish.price)),
      bestDishRating: Math.max(...list.map((c) => c.dish.rating)),
    };
  });
  groups.sort((a, b) => {
    switch (sortBy) {
      case "rating":
        return b.r.rating - a.r.rating || b.bestDishRating - a.bestDishRating || a.minEta - b.minEta;
      case "eta":
        return a.minEta - b.minEta || b.r.rating - a.r.rating;
      case "price":
        return a.minPrice - b.minPrice || b.r.rating - a.r.rating;
      default:
        return b.best - a.best || b.r.rating - a.r.rating || a.minEta - b.minEta;
    }
  });
  return groups.map((g) => ({
    ...toRestaurantSummary(g.r, point),
    matching_dishes: g.list
      .slice(0, perRestaurant)
      .map((c) => ({ ...toDishSummary(c.dish, c.travel), match: c.match })),
    matching_dish_count: g.list.length,
  }));
}
