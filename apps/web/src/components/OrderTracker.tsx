"use client";

import { useQueryClient } from "@tanstack/react-query";
import { type OrderView, STATUS_LABELS } from "@twiggy/shared";
import { ChefHat, CircleCheck, CircleX, Clock, MapPin, PackageCheck, Receipt, Scooter } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { ApiError, api } from "@/lib/api";
import { clockTime, cx, rupees } from "@/lib/format";
import { useOrderStream } from "@/lib/useOrderStream";

const STEPS = [
  { status: "PLACED", icon: Receipt },
  { status: "ACCEPTED", icon: CircleCheck },
  { status: "PREPARING", icon: ChefHat },
  { status: "OUT_FOR_DELIVERY", icon: Scooter },
  { status: "DELIVERED", icon: PackageCheck },
] as const;

interface Props {
  order: OrderView;
  /** Called on every status change, e.g. to post a line in the chat. */
  onStatusChange?(order: OrderView): void;
  /** Also show the items, address, timeline and warnings (order page). */
  detailed?: boolean;
}

/** Live order tracking (G3): follows the order's event stream until it is delivered or cancelled. */
export function OrderTracker({ order: initial, onStatusChange, detailed = false }: Props) {
  const queryClient = useQueryClient();
  const { order, setOrder } = useOrderStream(initial, (next) => {
    onStatusChange?.(next);
    queryClient.invalidateQueries({ queryKey: ["orders"] });
  });
  const [cancelling, setCancelling] = useState(false);
  const reachedIndex = STEPS.reduce(
    (idx, step, i) => (order.timeline.find((t) => t.status === step.status)?.reached ? i : idx),
    -1,
  );
  const cancelled = order.status === "CANCELLED";

  async function cancel() {
    if (!window.confirm(`Cancel order ${order.order_id}?`)) return;
    setCancelling(true);
    try {
      setOrder(
        await api<OrderView>(`/api/orders/${encodeURIComponent(order.order_id)}/cancel`, {
          method: "POST",
          body: { reason: "Cancelled from the web app" },
        }),
      );
      toast.success("Order cancelled");
    } catch (error) {
      toast.error(error instanceof ApiError ? error.message : "Could not cancel the order.");
    } finally {
      setCancelling(false);
    }
  }

  return (
    <div className="card overflow-hidden">
      <div className="flex items-start justify-between gap-3 border-b border-stone-100 px-4 py-3">
        <div>
          <p className="text-xs font-medium tracking-wide text-stone-500 uppercase">Order {order.order_id}</p>
          <p className="font-semibold text-stone-900">{order.restaurant.name}</p>
          <p className="text-xs text-stone-500">Placed at {clockTime(order.placed_at)}</p>
        </div>
        <div className="text-right">
          <p className="text-lg font-semibold">{rupees(order.total)}</p>
          <span
            className={cx(
              "inline-block rounded-full px-2 py-0.5 text-xs font-medium",
              cancelled
                ? "bg-red-50 text-red-700"
                : order.status === "DELIVERED"
                  ? "bg-green-50 text-green-700"
                  : "bg-brand-50 text-brand-700",
            )}
          >
            {order.status_label}
          </span>
        </div>
      </div>

      <div className="px-4 py-4">
        {cancelled ? (
          <p className="flex items-center gap-2 text-sm text-red-700">
            <CircleX className="size-4" aria-hidden />
            Cancelled{order.cancel_reason ? `: ${order.cancel_reason}` : ""}
          </p>
        ) : (
          <ol className="flex items-start" aria-label="Order progress">
            {STEPS.map((step, i) => {
              const done = i <= reachedIndex;
              const current = i === reachedIndex && order.status !== "DELIVERED";
              const Icon = step.icon;
              return (
                <li key={step.status} className="relative flex flex-1 flex-col items-center text-center">
                  {i > 0 && (
                    <span
                      className={cx(
                        "absolute top-4 right-1/2 h-0.5 w-full -translate-y-1/2",
                        done ? "bg-green-500" : "bg-stone-200",
                      )}
                      aria-hidden
                    />
                  )}
                  <span
                    className={cx(
                      "relative z-10 grid size-8 place-items-center rounded-full border-2 bg-white",
                      done ? "border-green-500 text-green-600" : "border-stone-200 text-stone-300",
                      current && "animate-pulse",
                    )}
                  >
                    <Icon className="size-4" aria-hidden />
                  </span>
                  <span
                    className={cx(
                      "mt-1.5 text-[11px] leading-tight",
                      done ? "text-stone-800" : "text-stone-400",
                    )}
                  >
                    {STATUS_LABELS[step.status]}
                  </span>
                </li>
              );
            })}
          </ol>
        )}
        {!cancelled && order.status !== "DELIVERED" && order.eta_remaining_minutes !== null && (
          <div className="mt-3 text-center">
            <p className="flex items-center justify-center gap-1.5 text-sm text-stone-600">
              <Clock className="size-4 text-stone-400" aria-hidden />
              About {order.eta_remaining_minutes} min to go
            </p>
            <p className="mt-0.5 text-xs text-stone-400">
              Demo delivery runs sped up · done by {clockTime(order.simulated_delivery_at)}
            </p>
          </div>
        )}
      </div>

      {detailed && (
        <div className="space-y-1 border-t border-stone-100 px-4 py-3 text-sm">
          {order.items.map((item) => (
            <p key={`${item.dish_id}-${item.added_by ?? ""}`} className="flex justify-between gap-2">
              <span>
                {item.quantity} × {item.name}
                {item.added_by && <span className="text-xs text-brand-700"> · for {item.added_by}</span>}
              </span>
              <span className="tabular-nums text-stone-600">{rupees(item.line_total)}</span>
            </p>
          ))}
          <p className="flex items-start gap-1.5 pt-2 text-xs text-stone-500">
            <MapPin className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            {order.deliver_to.address_line}
          </p>
        </div>
      )}

      {detailed && (
        <div className="border-t border-stone-100 px-4 py-3">
          <h3 className="mb-2 text-xs font-semibold tracking-wide text-stone-500 uppercase">Timeline</h3>
          <ol className="space-y-1.5 text-sm">
            {order.timeline.map((t) => (
              <li key={t.status} className="flex justify-between gap-2">
                <span className={t.reached ? "text-stone-900" : "text-stone-400"}>{t.label}</span>
                <span className="text-stone-500 tabular-nums">
                  {t.reached ? clockTime(t.at) : `expected ${clockTime(t.at)}`}
                </span>
              </li>
            ))}
          </ol>
          {order.warnings.length > 0 && (
            <ul className="mt-3 space-y-1 text-xs text-amber-800">
              {order.warnings.map((w) => (
                <li key={w.code + w.message}>{w.message}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      <div className="flex items-center justify-between gap-2 border-t border-stone-100 px-4 py-2.5">
        {detailed ? (
          <span />
        ) : (
          <Link
            href={`/orders/${encodeURIComponent(order.order_id)}`}
            className="text-xs font-medium text-brand-700 hover:underline"
          >
            Order details
          </Link>
        )}
        {order.can_cancel && (
          <button type="button" className="btn btn-danger btn-sm" onClick={cancel} disabled={cancelling}>
            Cancel order
          </button>
        )}
      </div>
    </div>
  );
}
