import {
  type CartLine,
  type DeliveryAddress,
  HIGH_VALUE_THRESHOLD,
  type OrderPreview,
  type OrderStatus,
  type OrderView,
  STATUS_LABELS,
  type Warning,
} from "@twiggy/shared";
import { and, desc, eq } from "drizzle-orm";
import type { AppContext } from "../context";
import type { Db } from "../db/client";
import {
  cartItems,
  groupParticipants,
  orderConfirmations,
  orderEvents,
  orderItems,
  orders,
} from "../db/schema";
import { newConfirmationId, newOrderId, sha256 } from "../domain/ids";
import {
  buildSchedule,
  buildTimeline,
  canCancel,
  etaRemainingMinutes,
  reachedStages,
  type Schedule,
  statusAt,
} from "../domain/lifecycle";
import { computeTotals, requiresReconfirmation } from "../domain/pricing";
import { formatRupees } from "../domain/text";
import { AppError, badRequest, conflict, notFound, unprocessable } from "../lib/errors";
import {
  assertNotEmpty,
  auditCart,
  type CallConstraints,
  type CartRow,
  deliveryPoint,
  findAlternatives,
  participantConstraints,
  readCartRows,
  toCartLine,
} from "./cart";
import { type Catalog, loadCatalog, toRestaurantSummary, travelFor } from "./catalog";
import { eaterConstraints, type UserContext } from "./users";

export const CONFIRMATION_TTL_MS = 10 * 60 * 1000;

export type OrderSource = "mcp" | "genie" | "web" | "group" | "seed";

export function cartHash(rows: CartRow[]): string {
  const canonical = rows
    .map((r) => `${r.dishId}:${r.quantity}:${r.participantId ?? "-"}`)
    .sort()
    .join("|");
  return sha256(canonical);
}

export interface PreviewInput extends CallConstraints {
  max_total?: number;
}

/** Validates the whole cart, then mints a single-use confirmation id bound to this exact cart. */
export async function previewOrder(
  ctx: AppContext,
  user: UserContext,
  input: PreviewInput = {},
): Promise<OrderPreview> {
  const now = ctx.now();
  const rows = await readCartRows(ctx.db, user.id);
  assertNotEmpty(rows);
  const catalog = await loadCatalog(ctx.db);
  const point = deliveryPoint(user.profile);
  const constraints = eaterConstraints(user.profile, input);
  const restaurant = catalog.restaurantById.get(rows[0]!.restaurantId)!;
  if (!restaurant.isOpen) {
    throw conflict(
      "RESTAURANT_CLOSED",
      `${restaurant.name} is closed and cannot take orders. Clear the cart and choose another restaurant.`,
      {
        alternatives: findAlternatives(catalog, point, constraints, { cuisine: restaurant.cuisine }),
      },
    );
  }
  const participants = await participantConstraints(ctx.db, rows);
  const issues = auditCart(catalog, rows, constraints, participants);
  if (issues.length) {
    const first = issues[0]!;
    throw unprocessable(
      first.code,
      `The cart contains dishes that are not safe: ${issues.map((i) => `${i.name} (${i.reasons.join(", ")})`).join("; ")}. Remove them before previewing.`,
      { issues },
    );
  }

  const lines: CartLine[] = rows.map((r) =>
    toCartLine(catalog.dishById.get(r.dishId)!, r.quantity, r.addedBy),
  );
  const totals = computeTotals(lines);
  if (input.max_total !== undefined && totals.total > input.max_total) {
    throw unprocessable(
      "BUDGET_LIMIT",
      `The cart total ${formatRupees(totals.total)} is over the stated budget of ${formatRupees(input.max_total)}. Reduce quantities or swap items, then preview again.`,
      { max_total: input.max_total, total: totals.total, over_by: totals.total - input.max_total },
    );
  }

  const travel = travelFor(restaurant, point).minutes;
  const maxPrep = Math.max(...lines.map((l) => l.prep_minutes));
  const eta = maxPrep + travel;
  const warnings: Warning[] = [];
  if (restaurant.city !== user.profile.city) {
    warnings.push({
      code: "OUTSIDE_DELIVERY_CITY",
      message: `${restaurant.name} is in ${restaurant.city}; the address is in ${user.profile.city}, so delivery takes about ${eta} min.`,
    });
  }
  if (user.profile.defaultBudget !== null && totals.total > user.profile.defaultBudget) {
    warnings.push({
      code: "OVER_DEFAULT_BUDGET",
      message: `Total ${formatRupees(totals.total)} is above the usual budget of ${formatRupees(user.profile.defaultBudget)}.`,
    });
  }
  const highValue = requiresReconfirmation(totals.total);
  if (highValue) {
    warnings.push({
      code: "HIGH_VALUE_ORDER",
      message: `Total ${formatRupees(totals.total)} is above ${formatRupees(HIGH_VALUE_THRESHOLD)}: the user must confirm twice.`,
    });
  }

  const deliverTo: DeliveryAddress = {
    label: user.profile.locality,
    address_line: user.profile.addressLine,
    city: user.profile.city,
    lat: user.profile.lat,
    lng: user.profile.lng,
  };
  const id = newConfirmationId();
  const expiresAt = new Date(now.getTime() + CONFIRMATION_TTL_MS);
  const preview: OrderPreview = {
    confirmation_id: id,
    expires_at: expiresAt.toISOString(),
    expires_in_seconds: Math.round(CONFIRMATION_TTL_MS / 1000),
    restaurant: toRestaurantSummary(restaurant, point),
    items: lines,
    subtotal: totals.subtotal,
    delivery_fee: totals.delivery_fee,
    total: totals.total,
    eta_minutes: eta,
    deliver_to: deliverTo,
    warnings,
    requires_reconfirmation: highValue,
    next_step: highValue
      ? `Show this preview to the user. The total ${formatRupees(totals.total)} is above ${formatRupees(HIGH_VALUE_THRESHOLD)}, so after the user says yes, place_order will ask for a second confirmation of the amount; ask the user again and call place_order a second time only if they confirm again.`
      : "Show this preview to the user (items, total, ETA, address) and wait. Call place_order with this confirmation_id only after the user explicitly says yes. It expires in 10 minutes and works once.",
  };
  await ctx.db.insert(orderConfirmations).values({
    id,
    userId: user.id,
    cartHash: cartHash(rows),
    snapshot: preview,
    total: totals.total,
    requiresReconfirm: highValue,
    expiresAt,
    createdAt: now,
  });
  return preview;
}

type PlaceOutcome = { kind: "placed"; orderId: string } | { kind: "reconfirm"; total: number };

/**
 * Places the order a preview described. Never succeeds without a valid, unexpired, unused
 * confirmation id for this user whose cart has not changed since the preview.
 */
export async function placeOrder(
  ctx: AppContext,
  user: UserContext,
  input: { confirmation_id?: string | null },
  source: OrderSource,
): Promise<OrderView> {
  const confirmationId = typeof input.confirmation_id === "string" ? input.confirmation_id.trim() : "";
  if (!confirmationId) {
    throw badRequest(
      "CONFIRMATION_REQUIRED",
      "place_order needs a confirmation_id. Call preview_order, show the preview to the user, and call place_order with its confirmation_id only after the user explicitly says yes.",
    );
  }
  const now = ctx.now();
  const catalog = await loadCatalog(ctx.db);

  const outcome = await ctx.db.transaction(async (tx): Promise<PlaceOutcome> => {
    const [conf] = await tx
      .select()
      .from(orderConfirmations)
      .where(and(eq(orderConfirmations.id, confirmationId), eq(orderConfirmations.userId, user.id)))
      .for("update")
      .limit(1);
    if (!conf) {
      throw notFound(
        "CONFIRMATION_INVALID",
        "Unknown confirmation_id for this user. Call preview_order to get a fresh one and show it to the user.",
      );
    }
    if (conf.usedAt) {
      throw conflict(
        "CONFIRMATION_USED",
        `This confirmation was already used for order ${conf.orderId}. It works only once.`,
        {
          order_id: conf.orderId,
        },
      );
    }
    if (conf.expiresAt.getTime() <= now.getTime()) {
      throw new AppError(
        "CONFIRMATION_EXPIRED",
        "This confirmation expired (they last 10 minutes). Call preview_order again and re-confirm with the user.",
        410,
      );
    }
    const rows = await readCartRows(tx as unknown as Db, user.id);
    if (rows.length === 0 || cartHash(rows) !== conf.cartHash) {
      throw conflict(
        "CART_CHANGED",
        "The cart changed after this preview. Call preview_order again and show the new preview to the user.",
      );
    }
    const restaurant = catalog.restaurantById.get(rows[0]!.restaurantId)!;
    if (!restaurant.isOpen) {
      throw conflict("RESTAURANT_CLOSED", `${restaurant.name} is closed and cannot take orders.`);
    }
    const participants = await participantConstraints(tx as unknown as Db, rows);
    const issues = auditCart(catalog, rows, eaterConstraints(user.profile), participants);
    if (issues.length) {
      throw unprocessable(
        issues[0]!.code,
        "The cart contains dishes that are not safe for the eater; nothing was ordered.",
        {
          issues,
        },
      );
    }
    if (conf.requiresReconfirm && !conf.reconfirmPromptedAt) {
      await tx
        .update(orderConfirmations)
        .set({ reconfirmPromptedAt: now })
        .where(eq(orderConfirmations.id, conf.id));
      return { kind: "reconfirm", total: conf.total };
    }

    const preview = conf.snapshot as OrderPreview;
    const lines = rows.map((r) => toCartLine(catalog.dishById.get(r.dishId)!, r.quantity, r.addedBy));
    const totals = computeTotals(lines);
    const travel = travelFor(restaurant, preview.deliver_to).minutes;
    const maxPrep = Math.max(...lines.map((l) => l.prep_minutes));
    const orderId = newOrderId();
    const guestLine = rows.find((r) => r.participantId);
    const [group] = guestLine?.participantId
      ? await tx
          .select({ code: groupParticipants.groupCode })
          .from(groupParticipants)
          .where(eq(groupParticipants.id, guestLine.participantId))
          .limit(1)
      : [];
    await tx.insert(orders).values({
      id: orderId,
      userId: user.id,
      restaurantId: restaurant.id,
      confirmationId: conf.id,
      status: "PLACED",
      subtotal: totals.subtotal,
      deliveryFee: totals.delivery_fee,
      total: totals.total,
      etaMinutes: maxPrep + travel,
      travelMinutes: travel,
      schedule: buildSchedule(now, maxPrep, travel),
      deliverTo: preview.deliver_to,
      warnings: preview.warnings.filter((w) => w.code !== "HIGH_VALUE_ORDER"),
      source,
      groupCode: group?.code ?? null,
      placedAt: now,
    });
    await tx.insert(orderItems).values(
      lines.map((l) => ({
        orderId,
        dishId: l.dish_id,
        name: l.name,
        quantity: l.quantity,
        unitPrice: l.unit_price,
        lineTotal: l.line_total,
        addedBy: l.added_by ?? null,
      })),
    );
    await tx.insert(orderEvents).values({ orderId, status: "PLACED", at: now }).onConflictDoNothing();
    await tx
      .update(orderConfirmations)
      .set({ usedAt: now, orderId })
      .where(eq(orderConfirmations.id, conf.id));
    await tx.delete(cartItems).where(eq(cartItems.userId, user.id));
    return { kind: "placed", orderId };
  });

  if (outcome.kind === "reconfirm") {
    throw conflict(
      "RECONFIRMATION_REQUIRED",
      `Not placed yet: this order is ${formatRupees(outcome.total)}, above ${formatRupees(HIGH_VALUE_THRESHOLD)}. Ask the user to confirm the amount once more. Only if they explicitly confirm again, call place_order again with the same confirmation_id.`,
      { confirmation_id: confirmationId, total: outcome.total, threshold: HIGH_VALUE_THRESHOLD },
    );
  }
  return getOrder(ctx, user, outcome.orderId);
}

// ---------------------------------------------------------------- reading orders

type OrderRow = typeof orders.$inferSelect;

/** Brings the stored status up to date with the schedule and records reached stages (idempotent). */
export async function syncOrderStatus(db: Db, order: OrderRow, now: Date): Promise<OrderStatus> {
  const schedule = order.schedule as Schedule;
  const status = statusAt(schedule, now, order.cancelledAt);
  if (status !== order.status) {
    const reached = reachedStages(schedule, now, order.cancelledAt);
    if (reached.length) {
      await db
        .insert(orderEvents)
        .values(reached.map((s) => ({ orderId: order.id, status: s, at: new Date(schedule[s]) })))
        .onConflictDoNothing();
    }
    await db.update(orders).set({ status }).where(eq(orders.id, order.id));
  }
  return status;
}

function toOrderView(
  catalog: Catalog,
  order: OrderRow,
  items: Array<typeof orderItems.$inferSelect>,
  status: OrderStatus,
  now: Date,
): OrderView {
  const schedule = order.schedule as Schedule;
  const restaurant = catalog.restaurantById.get(order.restaurantId);
  const lines: CartLine[] = items.map((i) => {
    const dish = catalog.dishById.get(i.dishId);
    return dish
      ? { ...toCartLine(dish, i.quantity, i.addedBy), unit_price: i.unitPrice, line_total: i.lineTotal }
      : {
          dish_id: i.dishId,
          name: i.name,
          quantity: i.quantity,
          unit_price: i.unitPrice,
          line_total: i.lineTotal,
          veg_type: "veg",
          jain_friendly: false,
          spice_level: 0,
          allergens: [],
          prep_minutes: 0,
          added_by: i.addedBy,
        };
  });
  return {
    order_id: order.id,
    status,
    status_label: STATUS_LABELS[status],
    restaurant: {
      restaurant_id: order.restaurantId,
      name: restaurant?.name ?? order.restaurantId,
      city: restaurant?.city ?? "",
    },
    items: lines,
    subtotal: order.subtotal,
    delivery_fee: order.deliveryFee,
    total: order.total,
    placed_at: order.placedAt.toISOString(),
    eta_minutes: order.etaMinutes,
    estimated_delivery_at: schedule.DELIVERED,
    eta_remaining_minutes: etaRemainingMinutes(schedule, order.etaMinutes, now, order.cancelledAt),
    can_cancel: canCancel(status),
    cancel_reason: order.cancelReason,
    deliver_to: order.deliverTo as DeliveryAddress,
    timeline: buildTimeline(schedule, now, order.cancelledAt),
    warnings: (order.warnings as Warning[]) ?? [],
  };
}

async function loadOrderRow(db: Db, userId: string, orderId: string): Promise<OrderRow> {
  const id = orderId.trim().toUpperCase();
  const [order] = await db
    .select()
    .from(orders)
    .where(and(eq(orders.id, id), eq(orders.userId, userId)))
    .limit(1);
  if (!order) throw notFound("ORDER_NOT_FOUND", `No order ${orderId} for this user.`);
  return order;
}

export async function getOrder(ctx: AppContext, user: UserContext, orderId: string): Promise<OrderView> {
  const now = ctx.now();
  const order = await loadOrderRow(ctx.db, user.id, orderId);
  const status = await syncOrderStatus(ctx.db, order, now);
  const items = await ctx.db.select().from(orderItems).where(eq(orderItems.orderId, order.id));
  return toOrderView(await loadCatalog(ctx.db), order, items, status, now);
}

export async function listOrders(ctx: AppContext, user: UserContext, limit = 20): Promise<OrderView[]> {
  const now = ctx.now();
  const rows = await ctx.db
    .select()
    .from(orders)
    .where(eq(orders.userId, user.id))
    .orderBy(desc(orders.placedAt))
    .limit(Math.min(Math.max(limit, 1), 50));
  const catalog = await loadCatalog(ctx.db);
  const views: OrderView[] = [];
  for (const order of rows) {
    const status = await syncOrderStatus(ctx.db, order, now);
    const items = await ctx.db.select().from(orderItems).where(eq(orderItems.orderId, order.id));
    views.push(toOrderView(catalog, order, items, status, now));
  }
  return views;
}

/** Tracks one order, or the most recent one when no id is given. */
export async function trackOrder(
  ctx: AppContext,
  user: UserContext,
  orderId?: string | null,
): Promise<OrderView> {
  if (orderId?.trim()) return getOrder(ctx, user, orderId);
  const [latest] = await ctx.db
    .select({ id: orders.id })
    .from(orders)
    .where(eq(orders.userId, user.id))
    .orderBy(desc(orders.placedAt))
    .limit(1);
  if (!latest) throw notFound("ORDER_NOT_FOUND", "This user has no orders yet.");
  return getOrder(ctx, user, latest.id);
}

export async function cancelOrder(
  ctx: AppContext,
  user: UserContext,
  orderId: string,
  reason?: string | null,
): Promise<OrderView> {
  const now = ctx.now();
  await ctx.db.transaction(async (tx) => {
    const id = orderId.trim().toUpperCase();
    const [order] = await tx
      .select()
      .from(orders)
      .where(and(eq(orders.id, id), eq(orders.userId, user.id)))
      .for("update")
      .limit(1);
    if (!order) throw notFound("ORDER_NOT_FOUND", `No order ${orderId} for this user.`);
    const status = statusAt(order.schedule as Schedule, now, order.cancelledAt);
    if (!canCancel(status)) {
      throw conflict(
        "CANNOT_CANCEL",
        status === "CANCELLED"
          ? `Order ${order.id} is already cancelled.`
          : `Order ${order.id} is ${STATUS_LABELS[status].toLowerCase()} and can no longer be cancelled (only before it is out for delivery).`,
        { status },
      );
    }
    const schedule = order.schedule as Schedule;
    const reached = reachedStages(schedule, now, null);
    if (reached.length) {
      await tx
        .insert(orderEvents)
        .values(reached.map((s) => ({ orderId: order.id, status: s, at: new Date(schedule[s]) })))
        .onConflictDoNothing();
    }
    await tx
      .insert(orderEvents)
      .values({ orderId: order.id, status: "CANCELLED", at: now })
      .onConflictDoNothing();
    await tx
      .update(orders)
      .set({
        status: "CANCELLED",
        cancelledAt: now,
        cancelReason: reason ? String(reason).slice(0, 200) : "Cancelled by the customer",
      })
      .where(eq(orders.id, order.id));
  });
  return getOrder(ctx, user, orderId);
}
