import type {
  Allergen,
  CartView,
  Diet,
  GroupOrderView,
  GroupParticipantView,
  MenuDish,
} from "@twiggy/shared";
import { and, asc, eq } from "drizzle-orm";
import type { AppContext } from "../context";
import type { Db } from "../db/client";
import { cartItems, groupItems, groupOrders, groupParticipants } from "../db/schema";
import { newGroupCode, newSecret, sha256 } from "../domain/ids";
import { cleanDisplayText } from "../domain/injection";
import { normalizeAllergens, normalizeDiet } from "../domain/normalize";
import { formatRupees } from "../domain/text";
import { AppError, badRequest, conflict, notFound, unprocessable } from "../lib/errors";
import { resolveRestaurant } from "./browse";
import {
  assertDishAllowed,
  buildCartView,
  deliveryPoint,
  MAX_LINE_QUANTITY,
  readCartRows,
  toCartLine,
} from "./cart";
import {
  type Catalog,
  type DeliveryPoint,
  loadCatalog,
  normalizeDishId,
  toMenuDish,
  toRestaurantSummary,
  travelFor,
} from "./catalog";
import { loadUser, type UserContext } from "./users";

export const GROUP_TTL_MS = 3 * 60 * 60 * 1000;
export const MAX_PARTICIPANTS = 12;
export const MAX_GROUP_LINE = 20;

type GroupRow = typeof groupOrders.$inferSelect;
type ParticipantRow = typeof groupParticipants.$inferSelect;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export interface ParticipantCredentials {
  participant_id: string;
  name: string;
  /** Shown once. Sent back as `X-Group-Participant: <participant_id>.<secret>` to edit your own items. */
  secret: string;
}

export interface GroupCheckoutResult {
  cart: CartView;
  replaced_cart: boolean;
  message: string;
}

function normalizeCode(code: string): string {
  return code.trim().toUpperCase();
}

async function loadGroupRow(db: Db | Tx, code: string, lock = false): Promise<GroupRow> {
  const query = db
    .select()
    .from(groupOrders)
    .where(eq(groupOrders.code, normalizeCode(code)))
    .limit(1);
  const [group] = lock ? await query.for("update") : await query;
  if (!group) throw notFound("GROUP_NOT_FOUND", `No group order with code ${normalizeCode(code)}.`);
  return group;
}

function effectiveStatus(group: GroupRow, now: Date): GroupOrderView["status"] {
  if (group.status === "OPEN" && group.expiresAt.getTime() <= now.getTime()) return "EXPIRED";
  return group.status as GroupOrderView["status"];
}

function assertOpen(group: GroupRow, now: Date): void {
  const status = effectiveStatus(group, now);
  if (status !== "OPEN") {
    const label = {
      CHECKED_OUT: "already checked out",
      CANCELLED: "cancelled",
      EXPIRED: "expired",
      OPEN: "",
    }[status];
    throw conflict("GROUP_CLOSED", `This group order is ${label}.`, { status });
  }
}

function constraintsOf(p: ParticipantRow) {
  return { diet: p.diet as Diet, allergens: p.allergens as Allergen[], keywords: p.avoidKeywords };
}

/** Where the group's food goes: the host's address. */
async function groupPoint(ctx: AppContext, group: GroupRow, catalog: Catalog): Promise<DeliveryPoint> {
  const host = await loadUser(ctx.db, group.hostUserId);
  if (host) return deliveryPoint(host.profile);
  const r = catalog.restaurantById.get(group.restaurantId)!;
  return { lat: r.lat, lng: r.lng, city: r.city };
}

/** Throws ALLERGEN_CONFLICT / DIET_CONFLICT / AVOID_CONFLICT, with safe alternatives, for this person. */
function assertSafeFor(
  catalog: Catalog,
  dishId: string,
  participant: ParticipantRow,
  point: DeliveryPoint,
): void {
  const dish = catalog.dishById.get(dishId)!;
  const restaurant = catalog.restaurantById.get(dish.restaurantId)!;
  assertDishAllowed(catalog, dish, restaurant, constraintsOf(participant), point, participant.name);
}

/** The whole group as everyone sees it: who joined, who added what, and the running total. */
export async function groupView(ctx: AppContext, code: string): Promise<GroupOrderView> {
  const group = await loadGroupRow(ctx.db, code);
  const [catalog, participants, items, host] = await Promise.all([
    loadCatalog(ctx.db),
    ctx.db
      .select()
      .from(groupParticipants)
      .where(eq(groupParticipants.groupCode, group.code))
      .orderBy(asc(groupParticipants.joinedAt)),
    ctx.db
      .select()
      .from(groupItems)
      .where(eq(groupItems.groupCode, group.code))
      .orderBy(asc(groupItems.addedAt)),
    loadUser(ctx.db, group.hostUserId),
  ]);
  const restaurant = catalog.restaurantById.get(group.restaurantId)!;
  const point = host
    ? deliveryPoint(host.profile)
    : { lat: restaurant.lat, lng: restaurant.lng, city: restaurant.city };
  const names = new Map(participants.map((p) => [p.id, p.name]));
  const lines = items.flatMap((i) => {
    const dish = catalog.dishById.get(i.dishId);
    if (!dish) return [];
    return [
      {
        ...toCartLine(dish, i.quantity, names.get(i.participantId) ?? null),
        participant_id: i.participantId,
      },
    ];
  });
  const base = ctx.env.PUBLIC_WEB_URL?.replace(/\/+$/, "");
  return {
    code: group.code,
    status: effectiveStatus(group, ctx.now()),
    host_name: host?.name ?? "Host",
    restaurant: toRestaurantSummary(restaurant, point),
    expires_at: group.expiresAt.toISOString(),
    participants: participants.map(
      (p): GroupParticipantView => ({
        participant_id: p.id,
        name: p.name,
        is_host: p.isHost,
        diet: p.diet as Diet,
        allergens: p.allergens as Allergen[],
      }),
    ),
    items: lines,
    total: lines.reduce((sum, l) => sum + l.line_total, 0),
    share_path: `/group/${group.code}`,
    share_url: base ? `${base}/group/${group.code}` : null,
  };
}

/** The host starts a group order from one restaurant and gets a link to share. */
export async function startGroup(
  ctx: AppContext,
  host: UserContext,
  restaurantInput: string,
): Promise<{ group: GroupOrderView; participant: ParticipantCredentials }> {
  const catalog = await loadCatalog(ctx.db);
  const restaurant = resolveRestaurant(catalog, restaurantInput);
  if (!restaurant.isOpen) {
    throw conflict("RESTAURANT_CLOSED", `${restaurant.name} is not accepting orders right now.`, {
      restaurant_id: restaurant.id,
    });
  }
  let code = "";
  for (let attempt = 0; attempt < 5 && !code; attempt++) {
    const candidate = newGroupCode();
    const [taken] = await ctx.db
      .select({ code: groupOrders.code })
      .from(groupOrders)
      .where(eq(groupOrders.code, candidate))
      .limit(1);
    if (!taken) code = candidate;
  }
  if (!code) throw new AppError("INTERNAL_ERROR", "Could not create a group code. Try again.", 500);

  const secret = newSecret();
  const participantId = await ctx.db.transaction(async (tx) => {
    await tx.insert(groupOrders).values({
      code,
      hostUserId: host.id,
      restaurantId: restaurant.id,
      status: "OPEN",
      expiresAt: new Date(ctx.now().getTime() + GROUP_TTL_MS),
    });
    const [p] = await tx
      .insert(groupParticipants)
      .values({
        groupCode: code,
        name: host.name,
        isHost: true,
        diet: host.profile.diet,
        allergens: host.profile.allergens,
        avoidKeywords: host.profile.avoidKeywords,
        secretHash: sha256(secret),
      })
      .returning({ id: groupParticipants.id });
    return p!.id;
  });
  return {
    group: await groupView(ctx, code),
    participant: { participant_id: participantId, name: host.name, secret },
  };
}

/** A friend joins with their own diet and allergies; every dish they add is checked against those. */
export async function joinGroup(
  ctx: AppContext,
  code: string,
  input: { name?: unknown; diet?: unknown; allergens?: unknown },
): Promise<{ group: GroupOrderView; participant: ParticipantCredentials }> {
  const rawName = typeof input.name === "string" ? input.name.trim() : "";
  if (!rawName) throw badRequest("VALIDATION_ERROR", "Tell the group your name.");
  const name = cleanDisplayText(rawName, 40);
  const diet =
    input.diet === undefined || input.diet === null || input.diet === "" ? null : normalizeDiet(input.diet);
  if (input.diet && !diet) {
    throw badRequest("VALIDATION_ERROR", "Diet must be one of jain, veg, eggetarian or nonveg.");
  }
  const allergies = normalizeAllergens(input.allergens ?? []);
  const secret = newSecret();

  const { groupCode, participantId } = await ctx.db.transaction(async (tx) => {
    const group = await loadGroupRow(tx, code, true);
    assertOpen(group, ctx.now());
    const existing = await tx
      .select({ id: groupParticipants.id })
      .from(groupParticipants)
      .where(eq(groupParticipants.groupCode, group.code));
    if (existing.length >= MAX_PARTICIPANTS) {
      throw conflict("GROUP_FULL", `A group order can have at most ${MAX_PARTICIPANTS} people.`);
    }
    const [p] = await tx
      .insert(groupParticipants)
      .values({
        groupCode: group.code,
        name,
        isHost: false,
        diet: diet?.diet ?? "nonveg",
        allergens: [...new Set([...allergies.allergens, ...(diet?.impliedAllergens ?? [])])],
        avoidKeywords: [...new Set([...allergies.keywords, ...(diet?.impliedKeywords ?? [])])],
        secretHash: sha256(secret),
      })
      .returning({ id: groupParticipants.id });
    return { groupCode: group.code, participantId: p!.id };
  });
  return {
    group: await groupView(ctx, groupCode),
    participant: { participant_id: participantId, name, secret },
  };
}

const PARTICIPANT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Resolves `X-Group-Participant: <participant_id>.<secret>` to a participant of this group. */
export async function authenticateParticipant(
  ctx: AppContext,
  code: string,
  header: unknown,
): Promise<ParticipantRow> {
  const value = typeof header === "string" ? header.trim() : "";
  const dot = value.indexOf(".");
  const id = value.slice(0, dot);
  const secret = value.slice(dot + 1);
  if (dot < 0 || !PARTICIPANT_ID.test(id) || !secret) {
    throw new AppError("GROUP_AUTH", "Join the group first.", 401);
  }
  const [p] = await ctx.db
    .select()
    .from(groupParticipants)
    .where(and(eq(groupParticipants.id, id), eq(groupParticipants.groupCode, normalizeCode(code))))
    .limit(1);
  if (!p || p.secretHash !== sha256(secret)) throw new AppError("GROUP_AUTH", "Join the group first.", 401);
  return p;
}

/** The group restaurant's menu, each dish checked for one participant (or unchecked for a visitor). */
export async function groupMenu(
  ctx: AppContext,
  code: string,
  participant: ParticipantRow | null,
): Promise<{ restaurant_id: string; dishes: MenuDish[] }> {
  const group = await loadGroupRow(ctx.db, code);
  const catalog = await loadCatalog(ctx.db);
  const restaurant = catalog.restaurantById.get(group.restaurantId)!;
  const travel = travelFor(restaurant, await groupPoint(ctx, group, catalog)).minutes;
  const constraints = participant
    ? constraintsOf(participant)
    : { diet: "nonveg" as Diet, allergens: [] as Allergen[], keywords: [] as string[] };
  return {
    restaurant_id: restaurant.id,
    dishes: (catalog.dishesByRestaurant.get(restaurant.id) ?? []).map((d) =>
      toMenuDish(d, travel, constraints),
    ),
  };
}

/** Sets one participant's quantity of a dish (0 removes it). */
export async function setGroupItem(
  ctx: AppContext,
  code: string,
  participant: ParticipantRow,
  dishInput: unknown,
  quantity: number,
): Promise<GroupOrderView> {
  const catalog = await loadCatalog(ctx.db);
  const dishId = normalizeDishId(dishInput);
  const dish = dishId ? catalog.dishById.get(dishId) : undefined;
  const group = await loadGroupRow(ctx.db, code);
  if (!dish || dish.restaurantId !== group.restaurantId) {
    throw unprocessable("DISH_NOT_IN_RESTAURANT", "Pick a dish from this group's restaurant.");
  }
  if (!Number.isInteger(quantity) || quantity < 0 || quantity > MAX_GROUP_LINE) {
    throw unprocessable("QUANTITY_LIMIT", `Quantity must be a whole number from 0 to ${MAX_GROUP_LINE}.`);
  }
  if (quantity > 0) assertSafeFor(catalog, dish.id, participant, await groupPoint(ctx, group, catalog));

  await ctx.db.transaction(async (tx) => {
    assertOpen(await loadGroupRow(tx, group.code, true), ctx.now());
    const line = and(
      eq(groupItems.groupCode, group.code),
      eq(groupItems.participantId, participant.id),
      eq(groupItems.dishId, dish.id),
    );
    if (quantity === 0) {
      await tx.delete(groupItems).where(line);
      return;
    }
    const [existing] = await tx.select({ id: groupItems.id }).from(groupItems).where(line).limit(1);
    if (existing) {
      await tx.update(groupItems).set({ quantity }).where(eq(groupItems.id, existing.id));
    } else {
      await tx
        .insert(groupItems)
        .values({ groupCode: group.code, participantId: participant.id, dishId: dish.id, quantity });
    }
  });
  return groupView(ctx, group.code);
}

async function hostGroup(ctx: AppContext, host: UserContext, code: string): Promise<GroupRow> {
  const group = await loadGroupRow(ctx.db, code);
  if (group.hostUserId !== host.id) {
    // Same answer as a missing code, so codes of other people's groups are not confirmed.
    throw notFound("GROUP_NOT_FOUND", `No group order with code ${group.code}.`);
  }
  return group;
}

/**
 * Fresh credentials for the host's own participant, so the host can add dishes from the group page
 * in any browser, even when the group was started from an MCP client. The old secret stops working.
 */
export async function hostCredentials(
  ctx: AppContext,
  host: UserContext,
  code: string,
): Promise<{ group: GroupOrderView; participant: ParticipantCredentials }> {
  const group = await hostGroup(ctx, host, code);
  const [p] = await ctx.db
    .select()
    .from(groupParticipants)
    .where(and(eq(groupParticipants.groupCode, group.code), eq(groupParticipants.isHost, true)))
    .limit(1);
  if (!p) throw notFound("GROUP_NOT_FOUND", `No group order with code ${group.code}.`);
  const secret = newSecret();
  await ctx.db
    .update(groupParticipants)
    .set({ secretHash: sha256(secret) })
    .where(eq(groupParticipants.id, p.id));
  return {
    group: await groupView(ctx, group.code),
    participant: { participant_id: p.id, name: p.name, secret },
  };
}

/** The latest open group this user is hosting, if any. */
export async function openGroupOf(ctx: AppContext, host: UserContext): Promise<GroupOrderView | null> {
  const rows = await ctx.db
    .select()
    .from(groupOrders)
    .where(and(eq(groupOrders.hostUserId, host.id), eq(groupOrders.status, "OPEN")))
    .orderBy(asc(groupOrders.createdAt));
  const open = rows.filter((g) => effectiveStatus(g, ctx.now()) === "OPEN").at(-1);
  return open ? groupView(ctx, open.code) : null;
}

/**
 * The host moves everyone's dishes into their own cart, then previews and confirms like any order.
 * Guests' lines keep who they are for and stay checked against that person at preview and placement;
 * the host's own lines are checked against the host's live profile.
 */
export async function checkoutGroup(
  ctx: AppContext,
  host: UserContext,
  code: string,
  opts: { replace_cart?: boolean } = {},
): Promise<GroupCheckoutResult> {
  const group = await hostGroup(ctx, host, code);
  const catalog = await loadCatalog(ctx.db);
  const restaurant = catalog.restaurantById.get(group.restaurantId)!;
  const point = deliveryPoint(host.profile);

  const outcome = await ctx.db.transaction(async (tx) => {
    assertOpen(await loadGroupRow(tx, group.code, true), ctx.now());
    if (!restaurant.isOpen) {
      throw conflict("RESTAURANT_CLOSED", `${restaurant.name} stopped accepting orders.`);
    }
    const participants = await tx
      .select()
      .from(groupParticipants)
      .where(eq(groupParticipants.groupCode, group.code));
    const items = await tx.select().from(groupItems).where(eq(groupItems.groupCode, group.code));
    if (!items.length)
      throw unprocessable("GROUP_EMPTY", "Nobody has added anything to the group order yet.");
    const byId = new Map(participants.map((p) => [p.id, p]));
    for (const item of items) {
      const p = byId.get(item.participantId);
      if (p && !p.isHost) assertSafeFor(catalog, item.dishId, p, point);
    }

    let current = await readCartRows(tx as unknown as Db, host.id);
    const other = current.find((r) => r.restaurantId !== group.restaurantId);
    if (other) {
      const otherName = catalog.restaurantById.get(other.restaurantId)?.name ?? other.restaurantId;
      if (!opts.replace_cart) {
        throw conflict(
          "CART_RESTAURANT_CONFLICT",
          `The cart has items from ${otherName}. Ask the user whether to replace them with the group order from ${restaurant.name}; if they agree, check out again with replace_cart: true.`,
          {
            cart_restaurant: { restaurant_id: other.restaurantId, name: otherName },
            new_restaurant: { restaurant_id: restaurant.id, name: restaurant.name },
          },
        );
      }
      await tx.delete(cartItems).where(eq(cartItems.userId, host.id));
      current = [];
    }
    for (const item of items) {
      const p = byId.get(item.participantId);
      const guest = p && !p.isHost ? p : null;
      const existing = current.find(
        (r) => r.dishId === item.dishId && r.participantId === (guest?.id ?? null),
      );
      if (existing) {
        const quantity = Math.min(MAX_LINE_QUANTITY, existing.quantity + item.quantity);
        await tx.update(cartItems).set({ quantity }).where(eq(cartItems.id, existing.id));
      } else {
        await tx.insert(cartItems).values({
          userId: host.id,
          restaurantId: group.restaurantId,
          dishId: item.dishId,
          quantity: item.quantity,
          participantId: guest?.id ?? null,
          addedBy: guest?.name ?? null,
        });
      }
    }
    await tx.update(groupOrders).set({ status: "CHECKED_OUT" }).where(eq(groupOrders.code, group.code));
    const people = new Set(items.map((i) => i.participantId)).size;
    return { replaced: Boolean(other), dishes: items.reduce((n, i) => n + i.quantity, 0), people };
  });

  const cart = await buildCartView(ctx, host);
  return {
    cart,
    replaced_cart: outcome.replaced,
    message: `Moved ${outcome.dishes} dish${outcome.dishes === 1 ? "" : "es"} from ${outcome.people} ${outcome.people === 1 ? "person" : "people"} into the cart (total ${formatRupees(cart.total)}). Preview the order next and ask the host to confirm.`,
  };
}

export async function cancelGroup(ctx: AppContext, host: UserContext, code: string): Promise<GroupOrderView> {
  const group = await hostGroup(ctx, host, code);
  if (group.status === "OPEN") {
    await ctx.db.update(groupOrders).set({ status: "CANCELLED" }).where(eq(groupOrders.code, group.code));
  }
  return groupView(ctx, group.code);
}
