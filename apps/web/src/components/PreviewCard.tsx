"use client";

import { HIGH_VALUE_THRESHOLD, type OrderPreview } from "@twiggy/shared";
import { CircleCheck, Clock, MapPin, ShieldCheck, TriangleExclamationPoint } from "lucide-react";
import { cx, rupees } from "@/lib/format";
import { VegMark } from "./DishMeta";

export type PreviewState = "awaiting" | "second" | "placed" | "inactive";

interface Props {
  preview: OrderPreview;
  state: PreviewState;
  busy?: boolean;
  onConfirm(): void;
  onDecline(): void;
}

/**
 * The order preview. Nothing is ordered until the user confirms: Confirm sends "yes" to Genie,
 * which places the order in code with the preview's confirmation id. Above ₹2,000 it asks twice.
 */
export function PreviewCard({ preview, state, busy, onConfirm, onDecline }: Props) {
  const live = state === "awaiting" || state === "second";
  return (
    <div
      className={cx(
        "card overflow-hidden",
        state === "second" && "border-amber-300 ring-2 ring-amber-100",
        !live && "opacity-80",
      )}
    >
      <div className="flex items-center justify-between gap-2 border-b border-stone-100 bg-stone-50 px-4 py-2.5">
        <div>
          <p className="text-xs font-medium tracking-wide text-stone-500 uppercase">Order preview</p>
          <p className="font-semibold text-stone-900">{preview.restaurant.name}</p>
        </div>
        <span className="text-xl font-semibold">{rupees(preview.total)}</span>
      </div>
      <ul className="space-y-1.5 px-4 py-3">
        {preview.items.map((item) => (
          <li key={`${item.dish_id}-${item.added_by ?? ""}`} className="flex items-center gap-2 text-sm">
            <VegMark type={item.veg_type} />
            <span className="flex-1">
              {item.quantity} × {item.name}
              {item.added_by && <span className="text-xs text-brand-700"> · for {item.added_by}</span>}
            </span>
            <span className="tabular-nums text-stone-600">{rupees(item.line_total)}</span>
          </li>
        ))}
      </ul>
      <div className="space-y-1.5 border-t border-stone-100 px-4 py-3 text-sm text-stone-600">
        <p className="flex items-center gap-2">
          <Clock className="size-4 text-stone-400" aria-hidden />
          Arrives in about {preview.eta_minutes} min
        </p>
        <p className="flex items-start gap-2">
          <MapPin className="mt-0.5 size-4 shrink-0 text-stone-400" aria-hidden />
          {preview.deliver_to.address_line}
        </p>
        {preview.warnings
          .filter((w) => w.code !== "HIGH_VALUE_ORDER")
          .map((w) => (
            <p key={w.code + w.message} className="flex items-start gap-2 text-amber-800">
              <TriangleExclamationPoint className="mt-0.5 size-4 shrink-0" aria-hidden />
              {w.message}
            </p>
          ))}
        {preview.requires_reconfirmation && (
          <p className="flex items-start gap-2 text-amber-800">
            <ShieldCheck className="mt-0.5 size-4 shrink-0" aria-hidden />
            Above {rupees(HIGH_VALUE_THRESHOLD)}: you will be asked to confirm twice.
          </p>
        )}
      </div>
      <div className="border-t border-stone-100 px-4 py-3">
        {live ? (
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className="btn btn-primary" onClick={onConfirm} disabled={busy}>
              {state === "second"
                ? `Yes, confirm ${rupees(preview.total)} again`
                : `Confirm order · ${rupees(preview.total)}`}
            </button>
            <button type="button" className="btn btn-ghost" onClick={onDecline} disabled={busy}>
              Not now
            </button>
            <span className="text-xs text-stone-500">
              {state === "second" ? "Second confirmation for a large order." : "Or just reply “yes”."}
            </span>
          </div>
        ) : state === "placed" ? (
          <p className="flex items-center gap-2 text-sm font-medium text-green-700">
            <CircleCheck className="size-4" aria-hidden /> Confirmed and placed
          </p>
        ) : (
          <p className="text-xs text-stone-500">
            This preview is no longer active. Ask Genie to preview again.
          </p>
        )}
      </div>
    </div>
  );
}
