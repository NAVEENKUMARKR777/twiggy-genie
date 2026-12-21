import { type OrderStatus, STATUS_LABELS, type TimelineEntry } from "@twiggy/shared";

/** The forward path of an order. CANCELLED can interrupt it before OUT_FOR_DELIVERY. */
export const LIFECYCLE = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"] as const;
export type LifecycleStage = (typeof LIFECYCLE)[number];

/** ISO time at which each stage is reached. */
export type Schedule = Record<LifecycleStage, string>;

/**
 * The simulator runs in compressed real time so a whole order completes in a few minutes:
 * one quoted minute of prep or travel takes four real seconds, within sensible bounds.
 */
export const SIM = {
  acceptAfterSec: 15,
  startPrepAfterSec: 30,
  secondsPerPrepMinute: 4,
  prepMinSec: 40,
  prepMaxSec: 120,
  secondsPerTravelMinute: 4,
  travelMinSec: 30,
  travelMaxSec: 150,
} as const;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export function buildSchedule(placedAt: Date, prepMinutes: number, travelMinutes: number): Schedule {
  const t0 = placedAt.getTime();
  const accepted = t0 + SIM.acceptAfterSec * 1000;
  const preparing = accepted + SIM.startPrepAfterSec * 1000;
  const outForDelivery =
    preparing + clamp(prepMinutes * SIM.secondsPerPrepMinute, SIM.prepMinSec, SIM.prepMaxSec) * 1000;
  const delivered =
    outForDelivery +
    clamp(travelMinutes * SIM.secondsPerTravelMinute, SIM.travelMinSec, SIM.travelMaxSec) * 1000;
  const iso = (ms: number) => new Date(ms).toISOString();
  return {
    PLACED: iso(t0),
    ACCEPTED: iso(accepted),
    PREPARING: iso(preparing),
    OUT_FOR_DELIVERY: iso(outForDelivery),
    DELIVERED: iso(delivered),
  };
}

/** The status an order has at `now`, derived from its schedule. */
export function statusAt(schedule: Schedule, now: Date, cancelledAt?: Date | null): OrderStatus {
  if (cancelledAt) return "CANCELLED";
  let status: OrderStatus = "PLACED";
  for (const stage of LIFECYCLE) {
    if (new Date(schedule[stage]).getTime() <= now.getTime()) status = stage;
  }
  return status;
}

/** Stages already reached at `now` (for writing order_events idempotently). */
export function reachedStages(schedule: Schedule, now: Date, cancelledAt?: Date | null): LifecycleStage[] {
  const cutoff = Math.min(now.getTime(), cancelledAt ? cancelledAt.getTime() : Number.POSITIVE_INFINITY);
  return LIFECYCLE.filter((stage) => new Date(schedule[stage]).getTime() <= cutoff);
}

export function isTerminal(status: OrderStatus): boolean {
  return status === "DELIVERED" || status === "CANCELLED";
}

/** Cancelling is allowed until the rider has picked the food up. */
export function canCancel(status: OrderStatus): boolean {
  return status === "PLACED" || status === "ACCEPTED" || status === "PREPARING";
}

export function buildTimeline(schedule: Schedule, now: Date, cancelledAt?: Date | null): TimelineEntry[] {
  const reached = new Set(reachedStages(schedule, now, cancelledAt));
  const entries: TimelineEntry[] = LIFECYCLE.map((stage) => ({
    status: stage,
    label: STATUS_LABELS[stage],
    at: schedule[stage],
    reached: reached.has(stage),
  }));
  if (cancelledAt) {
    const kept = entries.filter((e) => e.reached);
    kept.push({
      status: "CANCELLED",
      label: STATUS_LABELS.CANCELLED,
      at: cancelledAt.toISOString(),
      reached: true,
    });
    return kept;
  }
  return entries;
}

/**
 * Remaining delivery time in quoted minutes: the quoted ETA scaled by how much of the
 * simulated timeline is left. Null once the order is delivered or cancelled.
 */
export function etaRemainingMinutes(
  schedule: Schedule,
  etaMinutes: number,
  now: Date,
  cancelledAt?: Date | null,
): number | null {
  if (cancelledAt) return null;
  const start = new Date(schedule.PLACED).getTime();
  const end = new Date(schedule.DELIVERED).getTime();
  if (now.getTime() >= end) return null;
  const remainingFraction = (end - now.getTime()) / Math.max(1, end - start);
  return Math.max(1, Math.ceil(etaMinutes * remainingFraction));
}
