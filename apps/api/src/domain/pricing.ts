import { HIGH_VALUE_THRESHOLD } from "@twiggy/shared";

/** Menu prices include taxes and delivery is free, so a stated budget compares directly with the total. */
export const DELIVERY_FEE = 0;

export interface PricedLine {
  unit_price: number;
  quantity: number;
}

export interface Totals {
  subtotal: number;
  delivery_fee: number;
  total: number;
}

export function computeTotals(lines: readonly PricedLine[]): Totals {
  const subtotal = lines.reduce((sum, l) => sum + l.unit_price * l.quantity, 0);
  const delivery_fee = lines.length > 0 ? DELIVERY_FEE : 0;
  return { subtotal, delivery_fee, total: subtotal + delivery_fee };
}

/** Orders strictly above ₹2,000 need a second explicit confirmation. */
export function requiresReconfirmation(total: number): boolean {
  return total > HIGH_VALUE_THRESHOLD;
}
