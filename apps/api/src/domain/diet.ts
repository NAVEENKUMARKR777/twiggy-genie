import { type Allergen, DIET_LABELS, DIETS, type Diet, type VegType } from "@twiggy/shared";
import { escapeRegExp } from "./text";

/** The dish fields that safety checks look at. */
export interface DishSafetyFacts {
  name: string;
  veg_type: VegType;
  jain_friendly: boolean;
  allergens: readonly string[];
}

/** Everything a dish must satisfy for one eater. */
export interface SafetyConstraints {
  diet: Diet;
  allergens: readonly Allergen[];
  /** Name keywords to avoid (allergies without a tag, e.g. "fish"). */
  keywords: readonly string[];
}

/** Strictness rank: jain (0) is the strictest, nonveg (3) allows everything. */
export function dietRank(diet: Diet): number {
  return DIETS.indexOf(diet);
}

/** Returns the stricter of two diets. Requests can only tighten a profile's diet, never loosen it. */
export function stricterDiet(a: Diet, b: Diet | null | undefined): Diet {
  if (!b) return a;
  return dietRank(a) <= dietRank(b) ? a : b;
}

export function dietAllows(diet: Diet, dish: Pick<DishSafetyFacts, "veg_type" | "jain_friendly">): boolean {
  switch (diet) {
    case "jain":
      return dish.veg_type === "veg" && dish.jain_friendly;
    case "veg":
      return dish.veg_type === "veg";
    case "eggetarian":
      return dish.veg_type === "veg" || dish.veg_type === "egg";
    case "nonveg":
      return true;
  }
}

/**
 * Allergens inferred from the dish name, as defence in depth on top of the catalogue tags.
 * In this catalogue the tags already agree with these rules; they guard against future data gaps.
 */
const NAME_ALLERGEN_RULES: Array<[Allergen, RegExp]> = [
  ["egg", /\b(egg|eggs|omelette|anda)\b/i],
  ["shellfish", /\b(prawns?|shrimps?|crabs?|lobsters?|jhinga)\b/i],
  ["peanut", /\b(peanuts?|groundnuts?|chikki)\b/i],
  ["tree_nut", /\b(cashews?|kaju|almonds?|badam|pista|pistachios?|walnuts?)\b/i],
  ["dairy", /\b(paneer|butter|cheese|cream|malai|ghee|kheer|lassi|rasmalai|custard|makhani)\b/i],
];

/** All allergens a dish contains: catalogue tags, egg-type dishes, and name-inferred ones. */
export function dishAllergens(dish: DishSafetyFacts): Allergen[] {
  const found = new Set<Allergen>(dish.allergens as Allergen[]);
  if (dish.veg_type === "egg") found.add("egg");
  for (const [allergen, pattern] of NAME_ALLERGEN_RULES) {
    if (pattern.test(dish.name)) found.add(allergen);
  }
  return [...found];
}

export function keywordMatches(dishName: string, keyword: string): boolean {
  const k = keyword.trim();
  if (!k) return false;
  return new RegExp(`\\b${escapeRegExp(k)}`, "i").test(dishName);
}

export interface SafetyVerdict {
  safe: boolean;
  /** Machine-readable reasons, e.g. ["ALLERGEN:peanut", "DIET:veg"]. */
  codes: string[];
  /** Human-readable reasons, e.g. ["contains peanut", "not vegetarian"]. */
  reasons: string[];
}

const ALLERGEN_TEXT: Record<Allergen, string> = {
  gluten: "gluten",
  tree_nut: "tree nuts",
  peanut: "peanut",
  soy: "soy",
  dairy: "dairy",
  egg: "egg",
  shellfish: "shellfish",
};

export function allergenText(allergen: Allergen): string {
  return ALLERGEN_TEXT[allergen];
}

/** Checks one dish against one eater's constraints. */
export function evaluateDish(dish: DishSafetyFacts, constraints: SafetyConstraints): SafetyVerdict {
  const codes: string[] = [];
  const reasons: string[] = [];
  if (!dietAllows(constraints.diet, dish)) {
    codes.push(`DIET:${constraints.diet}`);
    reasons.push(
      constraints.diet === "jain" && dish.veg_type === "veg"
        ? "not Jain-friendly"
        : `not ${DIET_LABELS[constraints.diet].toLowerCase()} (${dish.veg_type === "egg" ? "contains egg" : "non-vegetarian"})`,
    );
  }
  const contained = dishAllergens(dish);
  for (const allergen of constraints.allergens) {
    if (contained.includes(allergen)) {
      codes.push(`ALLERGEN:${allergen}`);
      reasons.push(`contains ${ALLERGEN_TEXT[allergen]}`);
    }
  }
  for (const keyword of constraints.keywords) {
    if (keywordMatches(dish.name, keyword)) {
      codes.push(`AVOID:${keyword}`);
      reasons.push(`contains ${keyword}`);
    }
  }
  return { safe: codes.length === 0, codes, reasons };
}

/** Merges a profile's constraints with stricter per-request ones. Never loosens anything. */
export function mergeConstraints(
  base: SafetyConstraints,
  extra?: { diet?: Diet | null; allergens?: readonly Allergen[] | null; keywords?: readonly string[] | null },
): SafetyConstraints {
  if (!extra) return base;
  return {
    diet: stricterDiet(base.diet, extra.diet ?? null),
    allergens: [...new Set([...base.allergens, ...(extra.allergens ?? [])])],
    keywords: [...new Set([...base.keywords, ...(extra.keywords ?? []).map((k) => k.toLowerCase())])],
  };
}
