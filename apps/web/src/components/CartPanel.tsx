"use client";

import type { CartView } from "@twiggy/shared";
import { Clock, Minus, Plus, ShoppingBag, Trash, TriangleExclamationPoint } from "lucide-react";
import { cx, rupees } from "@/lib/format";
import { AllergenChips, Spice, VegMark } from "./DishMeta";

interface Props {
  cart: CartView | undefined;
  busy?: boolean;
  onQuantity(dishId: string, quantity: number): void;
  onClear(): void;
  onCheckout(): void;
}

/** The live cart: updated by Genie's tool calls as they happen, and editable by hand. */
export function CartPanel({ cart, busy, onQuantity, onClear, onCheckout }: Props) {
  if (!cart || cart.items.length === 0) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-stone-500">
        <ShoppingBag className="size-8 text-stone-300" aria-hidden />
        <p className="text-sm font-medium text-stone-600">Your cart is empty</p>
        <p className="text-xs">Tell Genie what you feel like eating. Dishes appear here as they are added.</p>
      </div>
    );
  }
  const budget = cart.default_budget;
  const over = budget !== null && cart.total > budget;
  return (
    <div className="flex h-full flex-col">
      <div className="border-b border-stone-200 p-4">
        <p className="text-xs font-medium tracking-wide text-stone-500 uppercase">Your cart</p>
        {cart.restaurant && (
          <>
            <h2 className="mt-0.5 font-semibold text-stone-900">{cart.restaurant.name}</h2>
            <p className="flex flex-wrap items-center gap-x-2 text-xs text-stone-500">
              <span>{cart.restaurant.cuisine}</span>
              <span>★ {cart.restaurant.rating.toFixed(1)}</span>
              {cart.eta_minutes !== null && (
                <span className="inline-flex items-center gap-1">
                  <Clock className="size-3" aria-hidden />
                  {cart.eta_minutes} min
                </span>
              )}
            </p>
          </>
        )}
      </div>

      <ul className="flex-1 divide-y divide-stone-100 overflow-y-auto">
        {cart.items.map((line) => (
          <li key={`${line.dish_id}-${line.added_by ?? "me"}`} className="flex gap-3 px-4 py-3">
            <VegMark type={line.veg_type} className="mt-1" />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-stone-900">{line.name}</p>
              <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1">
                <Spice level={line.spice_level} />
                <AllergenChips allergens={line.allergens} max={3} />
                {line.added_by && <span className="text-[11px] text-brand-700">for {line.added_by}</span>}
              </div>
            </div>
            <div className="flex flex-col items-end gap-1">
              <span className="text-sm font-medium">{rupees(line.line_total)}</span>
              <div className="flex items-center rounded-lg border border-stone-200">
                <button
                  type="button"
                  className="grid size-7 place-items-center text-stone-600 hover:bg-stone-100 disabled:opacity-40"
                  aria-label={`One less ${line.name}`}
                  disabled={busy}
                  onClick={() => onQuantity(line.dish_id, line.quantity - 1)}
                >
                  <Minus className="size-3.5" />
                </button>
                <span className="w-6 text-center text-sm tabular-nums">{line.quantity}</span>
                <button
                  type="button"
                  className="grid size-7 place-items-center text-stone-600 hover:bg-stone-100 disabled:opacity-40"
                  aria-label={`One more ${line.name}`}
                  disabled={busy}
                  onClick={() => onQuantity(line.dish_id, line.quantity + 1)}
                >
                  <Plus className="size-3.5" />
                </button>
              </div>
            </div>
          </li>
        ))}
      </ul>

      <div className="space-y-3 border-t border-stone-200 p-4">
        {cart.warnings.length > 0 && (
          <ul className="space-y-1.5">
            {cart.warnings.map((w) => (
              <li key={`${w.code}-${w.message}`} className="flex gap-1.5 text-xs text-amber-800">
                <TriangleExclamationPoint className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                <span>{w.message}</span>
              </li>
            ))}
          </ul>
        )}
        {budget !== null && (
          <div>
            <div className="mb-1 flex justify-between text-xs text-stone-500">
              <span>Usual budget</span>
              <span className={cx(over && "font-medium text-red-600")}>
                {rupees(cart.total)} of {rupees(budget)}
              </span>
            </div>
            <div className="h-1.5 overflow-hidden rounded-full bg-stone-100">
              <div
                className={cx("h-full rounded-full", over ? "bg-red-500" : "bg-green-500")}
                style={{ width: `${Math.min(100, (cart.total / budget) * 100)}%` }}
              />
            </div>
          </div>
        )}
        <div className="flex items-baseline justify-between">
          <span className="text-sm text-stone-600">
            Total · {cart.item_count} item{cart.item_count === 1 ? "" : "s"}
          </span>
          <span className="text-lg font-semibold">{rupees(cart.total)}</span>
        </div>
        <p className="text-[11px] text-stone-500">Prices include taxes. Delivery is free.</p>
        <div className="flex gap-2">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={onClear}
            disabled={busy}
            aria-label="Empty cart"
          >
            <Trash className="size-4" />
          </button>
          <button type="button" className="btn btn-primary flex-1" onClick={onCheckout} disabled={busy}>
            Review order
          </button>
        </div>
      </div>
    </div>
  );
}
