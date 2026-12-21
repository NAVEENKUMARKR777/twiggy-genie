import type { Allergen, Diet } from "@twiggy/shared";
import { stricterDiet } from "./diet";
import { lookupAllergenWord } from "./normalize";
import { normalizeText, stemKeyword } from "./text";

/**
 * Constraints a user states in a message, in English or Hinglish. Genie extracts these in code
 * and injects them into tool arguments, so a stated limit is enforced by the server rather than
 * left to the model's memory.
 */
export interface StatedConstraints {
  max_total?: number;
  max_eta_minutes?: number;
  avoid_allergens?: Allergen[];
  avoid_keywords?: string[];
  diet?: Diet;
  spice?: "high" | "low";
  party_size?: number;
}

/** 300, 1200, 1,200 or Indian grouping 1,20,000. */
const NUM = String.raw`(\d{1,3}(?:,\d{2,3})+|\d{2,6})`;
/** ₹, Rs, INR, rupees, and Hinglish spellings (rupaye, rupye, rupiya). */
const RUPEE = String.raw`(?:₹|rs\.?|inr|rupees?|rup(?:a|ai)?y[ea]?|rupiy[ae])`;
const TIME_UNIT = String.raw`(?:m|min|mins|minute|minutes|hr|hrs|hour|hours)\b`;

const BUDGET_BEFORE = new RegExp(
  String.raw`\b(?:under|below|less than|lesser than|within|upto|up to|max(?:imum)?|budget(?: of| is| around)?|not more than|no more than|at most|cheaper than|not over|not above|tops)\s*(?:of\s*)?${RUPEE}?\s*${NUM}(?!\s*${TIME_UNIT})(?!\s*(?:km|kms|people|persons|pax|items?|plates?))`,
  "i",
);
const BUDGET_SYMBOL = new RegExp(String.raw`(?:<|≤|<=)\s*${RUPEE}?\s*${NUM}(?!\s*${TIME_UNIT})`, "i");
const BUDGET_AFTER = new RegExp(
  String.raw`${RUPEE}?\s*${NUM}\s*${RUPEE}?\s*(?:se kam|se kum|se neeche|se niche|ke andar|ke under|ke neeche|tak(?! ?(?:min|minute))|or less|or below|max\b|budget|ka budget|me(?:in)?\b(?=.*\b(?:order|khana|food|chahiye|dinner|lunch)))`,
  "i",
);
const RUPEE_ONLY = new RegExp(
  String.raw`(?:₹|rs\.?\s?|inr\s?)${NUM}|${NUM}\s?(?:rs|rupees|inr|rup(?:a|ai)?y[ea]?|rupiy[ae])\b`,
  "i",
);

const ETA_PATTERNS: Array<[RegExp, (m: RegExpMatchArray) => number]> = [
  [
    /\b(?:in|within|under|less than|before|max(?:imum)?|by|inside|arrives? in|deliver(?:ed)? in)\s*(\d{1,3})\s*(?:m|min|mins|minute|minutes)\b/i,
    (m) => Number(m[1]),
  ],
  [
    /\b(\d{1,3})\s*(?:m|min|mins|minute|minutes)\s*(?:mein|me|main|ke andar|tak|or less|max|or sooner)\b/i,
    (m) => Number(m[1]),
  ],
  [/\b(?:in|within|under)\s*(?:half an hour|30 ?mins?|aadha ghanta|adha ghanta)\b/i, () => 30],
  [/\b(?:half an hour|aadhe ghante|aadha ghanta|adhe ghante)\b/i, () => 30],
  [/\b(?:in|within|under)\s*(?:an|one|1)\s*(?:hour|hr)\b/i, () => 60],
  [/\b(?:ek ghante|1 ghante)\s*(?:mein|me|main|tak)\b/i, () => 60],
];

const ALLERGY_WORDS = [
  "peanuts?",
  "groundnuts?",
  "moongphali",
  "mungphali",
  "tree ?nuts?",
  "nuts?",
  "cashews?",
  "kaju",
  "almonds?",
  "badam",
  "walnuts?",
  "pista(?:chios?)?",
  "gluten",
  "wheat",
  "maida",
  "dairy",
  "milk",
  "lactose",
  "cheese",
  "paneer",
  "butter",
  "ghee",
  "cream",
  "curd",
  "dahi",
  "eggs?",
  "anda",
  "soy(?:a| sauce)?",
  "tofu",
  "shellfish",
  "prawns?",
  "shrimps?",
  "crabs?",
  "lobsters?",
  "seafood",
  "fish",
  "mushrooms?",
  "onions?",
  "garlic",
  "sesame",
  "mustard",
  "coconut",
  "brinjal",
  "baingan",
];
const ALLERGY_ALT = `(${ALLERGY_WORDS.join("|")})`;

const AVOID_PATTERNS: RegExp[] = [
  new RegExp(
    String.raw`\b(?:no|without|avoid|skip|minus|hold the|free of|allergic to|allergy to|allergies to|intolerant to|can'?t have|cannot have|can'?t eat|cannot eat|don'?t eat|do not eat|don'?t want|no more|exclude|excluding|not)\s+(?:any\s+|some\s+|the\s+)?${ALLERGY_ALT}\b`,
    "gi",
  ),
  new RegExp(String.raw`\b${ALLERGY_ALT}[- ]?free\b`, "gi"),
  new RegExp(
    String.raw`\b${ALLERGY_ALT}\s+(?:allergy|allergies|intolerance|nahi|nahin|nai|mat|bilkul nahi|na)\b`,
    "gi",
  ),
  new RegExp(String.raw`\b(?:bina|binaa)\s+${ALLERGY_ALT}\b`, "gi"),
  new RegExp(String.raw`\b${ALLERGY_ALT}\s+(?:ke bina|ke binaa|se allergy|se allergic)\b`, "gi"),
  new RegExp(String.raw`\b(?:allergic|allergy)\b[^.?!]{0,30}?\b${ALLERGY_ALT}\b`, "gi"),
];

/** Keywords (no allergen tag) that we still honour when the user says to avoid them. */
const KEYWORD_ONLY = new Set([
  "fish",
  "mushroom",
  "onion",
  "garlic",
  "sesame",
  "mustard",
  "coconut",
  "brinjal",
  "baingan",
]);

function parseAmount(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const n = Number(raw.replace(/,/g, ""));
  return Number.isFinite(n) && n >= 20 && n <= 100000 ? n : undefined;
}

export function extractBudget(text: string): number | undefined {
  const t = text.toLowerCase();
  for (const re of [BUDGET_BEFORE, BUDGET_SYMBOL, BUDGET_AFTER]) {
    const m = t.match(re);
    const amount = parseAmount(m?.[1]);
    if (amount !== undefined) return amount;
  }
  // "₹300 mein kuch spicy" / "300 rupees" without a comparison word still reads as a budget.
  const m = t.match(RUPEE_ONLY);
  return parseAmount(m?.[1] ?? m?.[2]);
}

export function extractEta(text: string): number | undefined {
  for (const [re, pick] of ETA_PATTERNS) {
    const m = text.match(re);
    if (m) {
      const v = pick(m);
      if (v >= 10 && v <= 240) return v;
    }
  }
  return undefined;
}

export function extractAvoid(text: string): { allergens: Allergen[]; keywords: string[] } {
  const allergens = new Set<Allergen>();
  const keywords = new Set<string>();
  const lowered = text.toLowerCase();
  for (const re of AVOID_PATTERNS) {
    for (const m of lowered.matchAll(re)) {
      const word = (m[1] ?? "").trim();
      if (!word) continue;
      const stem = stemKeyword(word.replace(/\s+/g, " "));
      if (KEYWORD_ONLY.has(stem)) {
        keywords.add(stem);
        continue;
      }
      const tags = lookupAllergenWord(word) ?? lookupAllergenWord(stem);
      if (tags) for (const tag of tags) allergens.add(tag);
      if (stem === "seafood") keywords.add("fish");
    }
  }
  return { allergens: [...allergens], keywords: [...keywords] };
}

export function extractDiet(text: string): Diet | undefined {
  const t = normalizeText(text);
  if (/\bjain\b/.test(t)) return "jain";
  if (/\bvegan\b/.test(t)) return "veg";
  if (/\begg(?:e|i)tarian\b/.test(t)) return "eggetarian";
  if (
    /\b(?:i am|i'm|im|we are|we're|am|being|pure|strictly|only|strict)\s+(?:a\s+)?(?:veg|vegetarian|vegetarians|shakahari)\b/.test(
      t,
    ) ||
    /\b(?:veg|vegetarian)\s+(?:only|food only|please|hi|hee|he)\b/.test(t) ||
    /\bpure veg\b|\bshakahari\b|\bno (?:meat|non ?veg|chicken|mutton)\b|\bnon ?veg nahi\b/.test(t) ||
    /\bvegetarian\b/.test(t)
  ) {
    return "veg";
  }
  return undefined;
}

export function extractSpice(text: string): "high" | "low" | undefined {
  const t = normalizeText(text);
  if (
    /\b(?:not|less|non|no|kam|zero|low|without)\s*-?\s*(?:too\s+|very\s+|that\s+)?(?:spicy|spice|teekha|tikha|mirchi|hot)\b/.test(
      t,
    ) ||
    /\b(?:mild|bland|light on spice|less spice|kam masala|halka)\b/.test(t)
  ) {
    return "low";
  }
  if (/\b(?:spicy|teekha|tikha|teekhi|fiery|extra hot|masaledar|chatpata|chatpati|mirchi wala)\b/.test(t)) {
    return "high";
  }
  return undefined;
}

const WORD_NUMBERS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  ek: 1,
  do: 2,
  teen: 3,
  char: 4,
  chaar: 4,
  paanch: 5,
};

export function extractPartySize(text: string): number | undefined {
  const t = normalizeText(text);
  const m =
    t.match(
      /\bfor (\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)(?: people| persons| of us| pax)?\b/,
    ) ?? t.match(/\b(\d{1,2}|do|teen|char|chaar|paanch) (?:logon|log|logo) (?:ke liye|ke lie)\b/);
  if (!m?.[1]) return undefined;
  const n = WORD_NUMBERS[m[1]] ?? Number(m[1]);
  return Number.isFinite(n) && n >= 1 && n <= 50 ? n : undefined;
}

export function extractConstraints(text: string): StatedConstraints {
  const out: StatedConstraints = {};
  const budget = extractBudget(text);
  if (budget !== undefined) out.max_total = budget;
  const eta = extractEta(text);
  if (eta !== undefined) out.max_eta_minutes = eta;
  const avoid = extractAvoid(text);
  if (avoid.allergens.length) out.avoid_allergens = avoid.allergens;
  if (avoid.keywords.length) out.avoid_keywords = avoid.keywords;
  const diet = extractDiet(text);
  if (diet) out.diet = diet;
  if (/\bvegan\b/i.test(text))
    out.avoid_allergens = [...new Set([...(out.avoid_allergens ?? []), "dairy", "egg"])] as Allergen[];
  const spice = extractSpice(text);
  if (spice) out.spice = spice;
  const party = extractPartySize(text);
  if (party !== undefined) out.party_size = party;
  return out;
}

/**
 * Folds newly stated constraints into the conversation's running constraints. Safety constraints
 * only accumulate; a newly stated budget, ETA or spice preference replaces the previous one.
 */
export function mergeStated(prev: StatedConstraints, next: StatedConstraints): StatedConstraints {
  const merged: StatedConstraints = { ...prev };
  if (next.max_total !== undefined) merged.max_total = next.max_total;
  if (next.max_eta_minutes !== undefined) merged.max_eta_minutes = next.max_eta_minutes;
  if (next.spice !== undefined) merged.spice = next.spice;
  if (next.party_size !== undefined) merged.party_size = next.party_size;
  if (next.avoid_allergens?.length) {
    merged.avoid_allergens = [...new Set([...(prev.avoid_allergens ?? []), ...next.avoid_allergens])];
  }
  if (next.avoid_keywords?.length) {
    merged.avoid_keywords = [...new Set([...(prev.avoid_keywords ?? []), ...next.avoid_keywords])];
  }
  if (next.diet) merged.diet = prev.diet ? stricterDiet(prev.diet, next.diet) : next.diet;
  return merged;
}

/** One-line description for the model's context, e.g. "budget ≤ ₹300; arrives ≤ 30 min; avoid peanut". */
export function describeConstraints(c: StatedConstraints): string {
  const parts: string[] = [];
  if (c.max_total !== undefined) parts.push(`total must be ≤ ₹${c.max_total}`);
  if (c.max_eta_minutes !== undefined) parts.push(`ETA must be ≤ ${c.max_eta_minutes} min`);
  if (c.diet) parts.push(`diet: ${c.diet}`);
  if (c.avoid_allergens?.length) parts.push(`avoid allergens: ${c.avoid_allergens.join(", ")}`);
  if (c.avoid_keywords?.length) parts.push(`avoid: ${c.avoid_keywords.join(", ")}`);
  if (c.spice) parts.push(c.spice === "high" ? "wants spicy (spice ≥ 3)" : "wants mild (spice ≤ 2)");
  if (c.party_size) parts.push(`for ${c.party_size} people`);
  return parts.join("; ");
}
