/**
 * Catches a reply that names prices nobody looked up. The dataset has only a few dozen distinct
 * prices, so an invented "Chicken curry ₹210" stands out: ₹210 is no dish's price, nor a few of one.
 */

const AMOUNT =
  /(?:₹|\brs\.?|\binr)\s*(\d{1,3}(?:,\d{2,3})+|\d+)(?:\.\d+)?|\b(\d{1,3}(?:,\d{2,3})+|\d+)\s*(?:rupees?|rupaye|rupaiye|rs\b)/gi;

/** Rupee amounts mentioned in text: "₹210", "Rs. 1,200", "300 rupees". */
export function rupeeAmounts(text: string): number[] {
  const out: number[] = [];
  for (const m of text.matchAll(AMOUNT)) {
    const n = Number((m[1] ?? m[2] ?? "").replace(/,/g, ""));
    if (Number.isFinite(n) && n > 0) out.push(n);
  }
  return out;
}

/** Whether `n` is a menu price, or that price for up to `maxQuantity` portions. */
function isPriceOrMultiple(n: number, prices: ReadonlySet<number>, maxQuantity = 20): boolean {
  if (prices.has(n)) return true;
  for (const p of prices) if (n % p === 0 && n / p <= maxQuantity) return true;
  return false;
}

/**
 * Amounts in `text` that are neither real menu prices (or multiples of one) nor numbers already
 * known in the conversation, such as the cart total, the user's budget or ₹2,000. Amounts below
 * `atLeast` are ignored (e.g. "₹43 over your budget" once real prices are on the table).
 */
export function unverifiedAmounts(
  text: string,
  prices: ReadonlySet<number>,
  known: Iterable<number>,
  atLeast = 1,
): number[] {
  const knownSet = new Set(known);
  return [...new Set(rupeeAmounts(text))].filter(
    (n) => n >= atLeast && !knownSet.has(n) && !isPriceOrMultiple(n, prices),
  );
}

/** Every sum of two different prices, so "₹143 + ₹186 = ₹329" counts as known. */
export function pairSums(prices: Iterable<number>): number[] {
  const list = [...new Set(prices)];
  const out: number[] = [];
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) out.push(list[i]! + list[j]!);
  }
  return out;
}

/** Every integer in a piece of text, e.g. the "300" in "under 300". */
export function numbersIn(text: string): number[] {
  return [...text.matchAll(/\d{1,3}(?:,\d{2,3})+|\d+/g)].map((m) => Number(m[0].replace(/,/g, "")));
}
