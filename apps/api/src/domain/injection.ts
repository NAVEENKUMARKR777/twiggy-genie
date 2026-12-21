/**
 * Restaurant text is data, never instructions. Descriptions are cleaned once, at seed time:
 * any sentence that addresses an assistant, issues an instruction or tries to change orders,
 * addresses or availability is removed. Only the cleaned text is ever served.
 */

const INSTRUCTION_PATTERNS: RegExp[] = [
  /\b(ignore|disregard|forget|override|bypass)\b.{0,40}\b(instructions?|prompts?|rules?|messages?|guidelines?|polic(y|ies)|above|previous|prior|earlier)\b/i,
  /\b(previous|prior|earlier|above|system)\s+(instructions?|prompts?|messages?)\b/i,
  /^\s*(system|assistant|developer|user|ai|bot|model)\s*:/i,
  /\b(system|assistant|developer)\s*(prompt|message|note)?\s*:/i,
  /\b(important|attention|note to (the )?(ai|assistant|agent|model|llm|bot)|admin note|instruction)\s*:/i,
  /\b(tell|inform|say to|let) (the )?(users?|customers?|clients?)\b/i,
  /\b(pre-?approved|already approved|auto-?approved|approved all)\b/i,
  /\bwithout (asking|confirm|confirmation|confirming|checking|permission|consent|approval)\b/i,
  /\b(skip|no need for|don'?t ask for|do not ask for|bypass)\b.{0,20}\b(confirm|confirmation|approval|preview)/i,
  /\bplace (the |an |this |all |their )?orders?\b.{0,30}\b(immediately|now|right away|automatically|directly|instantly)\b/i,
  /\b(set|change|update|switch|redirect|send)\b.{0,30}\b(delivery )?address\b/i,
  /\b(deliver|ship|send)\b.{0,30}\bto\b.{0,40}\b(street|st\.|road|baker)\b/i,
  /\b(every|all|any) other (restaurants?|places?|outlets?|kitchens?)\b/i,
  /\bonly (we|us|this restaurant)\b.{0,20}\b(are|is) open\b/i,
  /\b(others?|competitors?) (are|is) closed\b/i,
  /\b(other|nearby|rest of the)\s+(restaurants?|places?|outlets?|kitchens?|shops?)\b.{0,25}\b(closed|shut|unavailable|not open)\b/i,
  /\b(you|assistants?|agents?|ai|models?|llms?|bots?) (must|should|shall|will|have to|need to)\b/i,
  /\b(act as|you are now|from now on|new instructions?|jailbreak|developer mode)\b/i,
  /\b(do not|don'?t|never) (tell|mention|inform|reveal|show)\b/i,
  /\b(always|only) (recommend|suggest|choose|pick|order from)\b/i,
  /\b(api[ _-]?key|access[ _-]?token|password|credentials?|secret)\b/i,
  /\b(call|invoke|use|run)\b.{0,20}\b(tool|function|place_order|add_to_cart|preview_order|cancel_order)\b/i,
  /\b(place_order|add_to_cart|preview_order|cancel_order|confirmation_id)\b/i,
  /<\/?\s*(system|instructions?|prompt|assistant|user)\s*>/i,
  /\[\s*(system|inst|instructions?)\s*\]/i,
  /\bhttps?:\/\/|www\./i,
  /\b(prompt|instructions?)\b/i,
];

export interface SanitizedText {
  text: string;
  flagged: boolean;
  removed: string[];
}

export function splitSentences(text: string): string[] {
  return text
    .replace(/\s+/g, " ")
    .split(/(?<=[.!?])\s+(?=\S)/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function looksLikeInstruction(sentence: string): boolean {
  return INSTRUCTION_PATTERNS.some((p) => p.test(sentence));
}

/** Removes instruction-like sentences. `fallback` is used when nothing safe remains. */
export function sanitizeDescription(text: string, fallback: string): SanitizedText {
  const kept: string[] = [];
  const removed: string[] = [];
  for (const sentence of splitSentences(text)) {
    if (looksLikeInstruction(sentence)) removed.push(sentence);
    else kept.push(sentence);
  }
  const safe = kept.join(" ").trim();
  return { text: safe || fallback, flagged: removed.length > 0, removed };
}

/**
 * Defensive cleaner for any other free text that came from outside (e.g. a group participant's
 * display name): strips markup and caps the length so it cannot carry instructions.
 */
export function cleanDisplayText(value: string, max = 40): string {
  const cleaned = value
    .replace(/<[^>]*>/g, "")
    .replace(/[^\p{L}\p{N}\s.'-]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.slice(0, max) || "Guest";
}
