import { normalizeText } from "./text";

export type ReplyIntent = "yes" | "no" | "other";

/** Phrases that confirm, longest first so multi-word phrases are removed before single words. */
const YES_PHRASES = [
  "yes please place the order",
  "yes place the order",
  "please place the order",
  "place the order",
  "place my order",
  "go ahead and order",
  "go ahead and place it",
  "confirm the order",
  "confirm my order",
  "order kar do",
  "order kardo",
  "order karo",
  "order kar dijiye",
  "kar dijiye",
  "haan ji",
  "ji haan",
  "haan bhai",
  "theek hai",
  "thik hai",
  "thik h",
  "theek h",
  "kar do",
  "kardo",
  "kar de",
  "karde",
  "go ahead",
  "go for it",
  "do it",
  "place it",
  "order it",
  "book it",
  "sounds good",
  "looks good",
  "that's fine",
  "thats fine",
  "that is fine",
  "all good",
  "of course",
  "yes please",
  "yes yes",
  "yeah sure",
  "ok sure",
  "okay sure",
  "sure thing",
  "lets do it",
  "let's do it",
  "proceed",
  "confirm",
  "confirmed",
  "yes",
  "yeah",
  "yea",
  "yep",
  "yup",
  "ya",
  "y",
  "sure",
  "ok",
  "okay",
  "okk",
  "k",
  "kk",
  "fine",
  "perfect",
  "great",
  "absolutely",
  "definitely",
  "affirmative",
  "correct",
  "right",
  "haan",
  "han",
  "haa",
  "ha",
  "hanji",
  "haanji",
  "ji",
  "chalega",
  "chalo",
  "bilkul",
  "pakka",
  "done",
  "approved",
];

const NO_PHRASES = [
  "don't place it",
  "dont place it",
  "do not place it",
  "don't order",
  "dont order",
  "do not order",
  "not now",
  "hold on",
  "wait",
  "cancel it",
  "cancel that",
  "cancel",
  "stop",
  "no thanks",
  "no thank you",
  "nope",
  "nah",
  "no",
  "n",
  "nahi",
  "nahin",
  "nai",
  "mat karo",
  "mat kar",
  "rehne do",
  "rahne do",
  "ruko",
  "abhi nahi",
  "never mind",
  "nevermind",
  "forget it",
];

/** Filler that may surround a yes or no without changing its meaning. */
const FILLER = new Set([
  "please",
  "pls",
  "plz",
  "thanks",
  "thank",
  "you",
  "thankyou",
  "ty",
  "ji",
  "bhai",
  "bhaiya",
  "yaar",
  "now",
  "it",
  "the",
  "order",
  "that",
  "this",
  "one",
  "then",
  "and",
  "go",
  "ahead",
  "jaldi",
  "abhi",
  "sir",
  "genie",
  "twiggy",
  "dear",
  "really",
  "very",
  "much",
  "so",
  "just",
  "is",
  "for",
  "me",
  "na",
  "toh",
  "to",
  "again",
  "once",
  "more",
  "i",
  "confirm",
  "am",
  "sure",
  "want",
  "a",
  "place",
  "book",
  "my",
  "rupees",
]);

const POSITIVE_EMOJI = /^(?:\s|👍|👌|✅|✔️|✔|🙏|😊|🙂|😀|😁|🤝|💯)+$/u;

function stripPhrases(text: string, phrases: string[]): { rest: string; hit: boolean } {
  let rest = ` ${text} `;
  let hit = false;
  for (const phrase of phrases) {
    const re = new RegExp(`(?<=\\s)${phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=\\s)`, "g");
    if (re.test(rest)) {
      hit = true;
      rest = rest.replace(re, " ");
    }
  }
  return { rest: rest.trim(), hit };
}

/**
 * True when nothing meaningful is left. A bare number is meaningful ("yes 2" may mean two of
 * them); a rupee amount is not, so "yes, place the ₹2,340 order" still counts as a yes.
 */
function onlyFiller(rest: string): boolean {
  return rest
    .split(/\s+/)
    .filter(Boolean)
    .every((w) => FILLER.has(w) || /^(?:₹|rs)\d[\d,]*$/.test(w));
}

/**
 * Classifies a reply to an order preview. Only a clear, unconditional confirmation counts as yes:
 * "yes but make it two" is "other" (it changes the order) and goes back through the agent.
 */
export function classifyReply(raw: string): ReplyIntent {
  if (POSITIVE_EMOJI.test(raw)) return "yes";
  const text = normalizeText(raw.replace(/(\d),(?=\d{2,3}\b)/g, "$1"))
    .replace(/[.]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return "other";
  if (
    /\b(but|except|instead|change|swap|remove|add|make it|less|more|without|only if|actually|par|lekin|magar)\b/.test(
      text,
    )
  ) {
    // A condition or an edit: let the agent handle it, unless it is a plain refusal.
    const no = stripPhrases(text, NO_PHRASES);
    if (no.hit && no.rest === "") return "no";
    return "other";
  }
  const no = stripPhrases(text, NO_PHRASES);
  if (no.hit && onlyFiller(no.rest)) return "no";
  const yes = stripPhrases(text, YES_PHRASES);
  if (yes.hit && onlyFiller(yes.rest)) return "yes";
  return "other";
}

const PREVIEW_REQUEST = new RegExp(
  [
    String.raw`^(?:(?:please|pls|ok|okay|now)\s+)?`,
    "(?:",
    [
      "(?:show|give|send|get)(?: me)?(?: the| my)?(?: group)? (?:order )?(?:preview|summary|bill)",
      "(?:preview|review|confirm|finali[sz]e)(?: my| the)?(?: group)? (?:order|cart)(?: preview)?",
      "check ?out(?: now)?",
      "proceed to (?:checkout|payment|pay)",
      "place (?:my|the) order",
      "(?:order |cart )?preview(?: dikhao| dikha do| batao)?",
      "(?:bill|order) dikhao",
    ].join("|"),
    ")",
    String.raw`(?:\s+(?:please|pls|now))?$`,
  ].join(""),
);

/**
 * A plain request to see the preview or check out ("show me the order preview", "checkout",
 * "review my group order"). Genie answers it in code: it previews the cart without asking the model.
 */
export function wantsPreview(raw: string): boolean {
  const text = normalizeText(raw).replace(/[.]/g, " ").replace(/\s+/g, " ").trim();
  return PREVIEW_REQUEST.test(text);
}
