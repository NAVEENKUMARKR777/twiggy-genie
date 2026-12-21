import type { OrderPreview } from "@twiggy/shared";
import type { StatedConstraints } from "../domain/constraints";
import { normalizeText } from "../domain/text";

export type Lang = "en" | "hinglish";

/** A preview shown to the user and waiting for their yes. Only code can act on it. */
export interface PendingPreview {
  confirmation_id: string;
  total: number;
  eta_minutes: number;
  restaurant_name: string;
  requires_reconfirmation: boolean;
  /** True once the first yes above ₹2,000 was given and the server asked for a second one. */
  reconfirm_prompted: boolean;
  expires_at: string;
}

/** Genie's working memory for one conversation, stored as JSON on the conversation row. */
export interface GenieState {
  /** Limits the user stated in this conversation, injected into every tool call. */
  stated: StatedConstraints;
  pending: PendingPreview | null;
  /** Clarifying questions asked since the last cart change or order. */
  clarifications: number;
  lang: Lang;
  last_order_id: string | null;
}

export function emptyState(): GenieState {
  return { stated: {}, pending: null, clarifications: 0, lang: "en", last_order_id: null };
}

export function readState(raw: unknown): GenieState {
  const base = emptyState();
  if (!raw || typeof raw !== "object") return base;
  const s = raw as Partial<GenieState>;
  return {
    stated: s.stated && typeof s.stated === "object" ? s.stated : base.stated,
    pending: s.pending && typeof s.pending === "object" ? s.pending : null,
    clarifications: typeof s.clarifications === "number" ? s.clarifications : 0,
    lang: s.lang === "hinglish" ? "hinglish" : "en",
    last_order_id: typeof s.last_order_id === "string" ? s.last_order_id : null,
  };
}

export function pendingFrom(preview: OrderPreview): PendingPreview {
  return {
    confirmation_id: preview.confirmation_id,
    total: preview.total,
    eta_minutes: preview.eta_minutes,
    restaurant_name: preview.restaurant.name,
    requires_reconfirmation: preview.requires_reconfirmation,
    reconfirm_prompted: false,
    expires_at: preview.expires_at,
  };
}

/** After an order is placed, request-specific limits reset; safety limits (allergies, diet) stay. */
export function afterOrder(stated: StatedConstraints): StatedConstraints {
  const kept: StatedConstraints = {};
  if (stated.avoid_allergens?.length) kept.avoid_allergens = stated.avoid_allergens;
  if (stated.avoid_keywords?.length) kept.avoid_keywords = stated.avoid_keywords;
  if (stated.diet) kept.diet = stated.diet;
  return kept;
}

const BUDGET_OVERRIDE = new RegExp(
  [
    String.raw`\b(?:ignore|forget|drop|remove|skip|lift|increase|raise)\s+(?:the\s+|my\s+)?budget\b`,
    String.raw`\bbudget\s+(?:doesn'?t|does\s+not|don'?t)\s+matter\b`,
    String.raw`\bno\s+budget\b`,
    String.raw`\bgo(?:ing)?\s+over\s+(?:the\s+|my\s+)?budget\b`,
    String.raw`\bover\s+(?:the\s+)?budget\s+is\s+(?:fine|ok|okay)\b`,
    String.raw`\b(?:go\s+ahead|do\s+it|fine|ok|okay|yes)\s+anyway\b`,
    String.raw`\bbudget\s+(?:ki\s+chinta\s+(?:mat|na)|badha\s+do|thoda\s+badha)\b`,
  ].join("|"),
  "i",
);

/** "Ignore the budget", "no budget": the user lifts a budget they stated earlier. */
export function liftsBudget(text: string): boolean {
  return BUDGET_OVERRIDE.test(text);
}

const HINGLISH_STRONG = new Set([
  "chahiye",
  "chaiye",
  "mujhe",
  "muje",
  "kuch",
  "kya",
  "nahi",
  "nahin",
  "haan",
  "haa",
  "karo",
  "kardo",
  "karna",
  "batao",
  "khana",
  "bhook",
  "bhookh",
  "acha",
  "accha",
  "achha",
  "theek",
  "thik",
  "wala",
  "wali",
  "waala",
  "jaldi",
  "zyada",
  "jyada",
  "sasta",
  "teekha",
  "tikha",
  "mein",
  "hoon",
  "hai",
  "hain",
  "liye",
  "yaar",
  "bhai",
  "aur",
  "bhi",
  "abhi",
  "lekin",
  "dena",
  "dedo",
  "bhejo",
  "mangao",
  "mangwa",
  "chalega",
]);

/** Romanized Hindi in a message → reply in Hinglish. */
export function detectLang(text: string, previous: Lang): Lang {
  const words = normalizeText(text).split(" ").filter(Boolean);
  if (words.length === 0) return previous;
  const hits = words.filter((w) => HINGLISH_STRONG.has(w)).length;
  if (hits >= 2 || (hits === 1 && words.length <= 3)) return "hinglish";
  if (hits === 0 && words.length >= 3) return "en";
  return previous;
}
