import { ALLERGENS, type Allergen, CITIES, type City, type Diet, LOCALITIES } from "@twiggy/shared";
import { normalizeText, stemKeyword } from "./text";

export interface DietResult {
  diet: Diet;
  /** Extra allergens implied by the diet word, e.g. vegan → dairy and egg. */
  impliedAllergens: Allergen[];
  /** Extra name keywords implied by the diet word, e.g. pescatarian → chicken, mutton. */
  impliedKeywords: string[];
}

const DIET_WORDS: Record<string, DietResult> = (() => {
  const map: Record<string, DietResult> = {};
  const add = (words: string[], result: DietResult) => {
    for (const w of words) map[w] = result;
  };
  const plain = (diet: Diet): DietResult => ({ diet, impliedAllergens: [], impliedKeywords: [] });
  add(["jain", "jain food", "jain diet", "strict jain"], plain("jain"));
  add(
    [
      "veg",
      "vegetarian",
      "pure veg",
      "pure vegetarian",
      "strict veg",
      "strict vegetarian",
      "lacto vegetarian",
      "lacto veg",
      "shakahari",
      "veg only",
      "only veg",
    ],
    plain("veg"),
  );
  add(["vegan", "plant based", "plantbased"], {
    diet: "veg",
    impliedAllergens: ["dairy", "egg"],
    impliedKeywords: ["paneer", "ghee", "butter", "cream", "curd", "honey"],
  });
  add(
    [
      "eggetarian",
      "eggitarian",
      "egg",
      "eggs",
      "egg ok",
      "veg and egg",
      "veg with egg",
      "veg plus egg",
      "ovo vegetarian",
      "ovo veg",
      "lacto ovo vegetarian",
      "lacto ovo",
    ],
    plain("eggetarian"),
  );
  add(["pescatarian", "pescetarian", "pesco vegetarian"], {
    diet: "nonveg",
    impliedAllergens: [],
    impliedKeywords: ["chicken", "mutton", "rogan josh", "lamb", "beef", "pork"],
  });
  add(
    [
      "nonveg",
      "non veg",
      "non vegetarian",
      "nonvegetarian",
      "omnivore",
      "omnivorous",
      "meat",
      "anything",
      "any",
      "all",
      "none",
      "no restriction",
      "no restrictions",
      "everything",
      "regular",
      "normal",
    ],
    plain("nonveg"),
  );
  return map;
})();

/** Maps a free-form diet value to one of the four diets. Returns null when it is not recognisable. */
export function normalizeDiet(input: unknown): DietResult | null {
  if (typeof input !== "string") return null;
  const key = normalizeText(input.replace(/[_-]+/g, " ")).replace(/[.']/g, "").trim();
  if (!key) return null;
  return DIET_WORDS[key] ?? DIET_WORDS[key.replace(/\s+/g, "")] ?? null;
}

/** Synonyms for the seven allergen tags. "nuts" deliberately maps to both nut tags. */
const ALLERGEN_WORDS: Record<string, Allergen[]> = (() => {
  const map: Record<string, Allergen[]> = {};
  const add = (words: string[], tags: Allergen[]) => {
    for (const w of words) map[w] = tags;
  };
  add(
    [
      "peanut",
      "peanuts",
      "groundnut",
      "groundnuts",
      "moongphali",
      "mungphali",
      "mungfali",
      "moongfali",
      "peanut butter",
    ],
    ["peanut"],
  );
  add(
    [
      "tree nut",
      "tree nuts",
      "treenut",
      "treenuts",
      "tree_nut",
      "tree_nuts",
      "almond",
      "almonds",
      "badam",
      "cashew",
      "cashews",
      "kaju",
      "walnut",
      "walnuts",
      "pistachio",
      "pistachios",
      "pista",
      "hazelnut",
      "hazelnuts",
      "pecan",
      "pecans",
      "macadamia",
    ],
    ["tree_nut"],
  );
  add(["nut", "nuts", "all nuts", "any nuts", "dry fruits", "dry fruit"], ["peanut", "tree_nut"]);
  add(
    [
      "gluten",
      "wheat",
      "maida",
      "atta",
      "barley",
      "rye",
      "celiac",
      "coeliac",
      "gluten intolerance",
      "semolina",
      "rava",
      "sooji",
    ],
    ["gluten"],
  );
  add(
    [
      "dairy",
      "milk",
      "lactose",
      "lactose intolerant",
      "lactose intolerance",
      "cheese",
      "paneer",
      "butter",
      "ghee",
      "cream",
      "curd",
      "yogurt",
      "yoghurt",
      "dahi",
      "casein",
      "whey",
    ],
    ["dairy"],
  );
  add(["egg", "eggs", "anda", "egg white", "egg yolk"], ["egg"]);
  add(["soy", "soya", "soybean", "soybeans", "soy sauce", "tofu", "edamame"], ["soy"]);
  add(
    [
      "shellfish",
      "shell fish",
      "prawn",
      "prawns",
      "shrimp",
      "shrimps",
      "crab",
      "crabs",
      "lobster",
      "lobsters",
      "crustacean",
      "crustaceans",
      "jhinga",
      "seafood",
      "sea food",
    ],
    ["shellfish"],
  );
  for (const a of ALLERGENS) map[a] = [a];
  return map;
})();

/** Name keywords implied by some allergy words, for things the allergen tags do not cover. */
const IMPLIED_KEYWORDS: Record<string, string[]> = {
  seafood: ["fish"],
  "sea food": ["fish"],
};

export interface AllergenResult {
  allergens: Allergen[];
  /** Unrecognised items, enforced by matching dish names, e.g. "fish" → Fish Fry. */
  keywords: string[];
}

function splitList(input: unknown): string[] {
  if (Array.isArray(input)) return input.flatMap((v) => splitList(v));
  if (typeof input !== "string") return [];
  return input
    .split(/[,;/|]|\band\b|&/i)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function lookupAllergenWord(word: string): Allergen[] | null {
  const key = normalizeText(word.replace(/[_-]+/g, " "))
    .replace(/\b(allergy|allergies|allergic|intolerance|intolerant|free)\b/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!key) return null;
  return ALLERGEN_WORDS[key] ?? ALLERGEN_WORDS[stemKeyword(key)] ?? null;
}

/** Normalises an allergen list given as an array or a comma-separated string. */
export function normalizeAllergens(input: unknown): AllergenResult {
  const allergens = new Set<Allergen>();
  const keywords = new Set<string>();
  for (const raw of splitList(input)) {
    const tags = lookupAllergenWord(raw);
    const key = normalizeText(raw.replace(/[_-]+/g, " "));
    if (tags) {
      for (const t of tags) allergens.add(t);
      for (const k of IMPLIED_KEYWORDS[key] ?? []) keywords.add(k);
      continue;
    }
    const cleaned = key
      .replace(/\b(allergy|allergies|allergic|to|intolerance|intolerant|free|no)\b/g, "")
      .trim();
    if (!cleaned || ["none", "nil", "na", "n a", "nothing", "no"].includes(cleaned)) continue;
    keywords.add(stemKeyword(cleaned));
  }
  return { allergens: [...allergens], keywords: [...keywords] };
}

const CITY_ALIASES: Record<string, City> = {
  bengaluru: "Bengaluru",
  bangalore: "Bengaluru",
  banglore: "Bengaluru",
  bengalore: "Bengaluru",
  blr: "Bengaluru",
  "bengaluru urban": "Bengaluru",
  whitefield: "Bengaluru",
  "electronic city": "Bengaluru",
  mumbai: "Mumbai",
  bombay: "Mumbai",
  thane: "Mumbai",
  "navi mumbai": "Mumbai",
  bom: "Mumbai",
  delhi: "Delhi",
  "new delhi": "Delhi",
  "delhi ncr": "Delhi",
  ncr: "Delhi",
  gurugram: "Delhi",
  gurgaon: "Delhi",
  noida: "Delhi",
  "greater noida": "Delhi",
  ghaziabad: "Delhi",
  faridabad: "Delhi",
  del: "Delhi",
  hyderabad: "Hyderabad",
  secunderabad: "Hyderabad",
  cyberabad: "Hyderabad",
  hyd: "Hyderabad",
  hitech: "Hyderabad",
  "hitech city": "Hyderabad",
  pune: "Pune",
  poona: "Pune",
  "pimpri chinchwad": "Pune",
  pcmc: "Pune",
  hinjewadi: "Pune",
  chennai: "Chennai",
  madras: "Chennai",
  maa: "Chennai",
};

/** Resolves a city name, alias or known locality ("Koramangala, Bangalore") to a supported city. */
export function normalizeCity(input: unknown): City | null {
  if (typeof input !== "string") return null;
  const whole = normalizeText(input).replace(/[.']/g, "");
  if (!whole) return null;
  const parts = [whole, ...whole.split(/\s*,\s*|\s+-\s+/)].map((p) => p.trim()).filter(Boolean);
  for (const part of parts) {
    if (CITY_ALIASES[part]) return CITY_ALIASES[part];
    const exact = CITIES.find((c) => c.toLowerCase() === part);
    if (exact) return exact;
  }
  for (const part of parts) {
    for (const city of CITIES) {
      if (LOCALITIES[city].some((l) => normalizeText(l.name).replace(/[.']/g, "") === part)) return city;
    }
  }
  // Last resort: any alias appearing as a whole word inside a longer address.
  for (const [alias, city] of Object.entries(CITY_ALIASES)) {
    if (alias.length >= 4 && new RegExp(`\\b${alias}\\b`).test(whole)) return city;
  }
  return null;
}
