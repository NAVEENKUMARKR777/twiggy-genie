import {
  type Allergen,
  type CartLine,
  type CartView,
  type Diet,
  HIGH_VALUE_THRESHOLD,
  type Warning,
} from "@twiggy/shared";
import { asc, eq } from "drizzle-orm";
import type { AppContext } from "../context";
import type { Db } from "../db/client";
import { cartItems, groupParticipants } from "../db/schema";
import { mergeConstraints, type SafetyConstraints } from "../domain/diet";
import { computeTotals, requiresReconfirmation } from "../domain/pricing";
import { formatRupees } from "../domain/text";
import { AppError, conflict, notFound, unprocessable } from "../lib/errors";
import {
  type Catalog,
  type CatalogDish,
  type CatalogRestaurant,
  type DeliveryPoint,
  dishSafety,
  loadCatalog,
  normalizeDishId,
  toRestaurantSummary,
  travelFor,
} from "./catalog";
import { eaterConstraints, type Profile, type UserContext } from "./users";

export const MAX_LINE_QUANTITY = 50;

export interface CartRow {
  id: string;
  dishId: string;
  restaurantId: string;
  quantity: number;
  participantId: string | null;
  addedBy: string | null;
}

export interface AlternativeDish {
  dish_id: string;
  name: string;
  price: number;
  spice_level: number;
  restaurant_id: string;
  restaurant_name: string;
  eta_minutes: number;
}

/** Constraints a caller can add for one request. They can only make the checks stricter. */
export interface CallConstraints {
  diet?: Diet;
  avoid_allergens?: Allergen[];
  avoid_keywords?: string[];
}

export function deliveryPoint(profile: Profile): DeliveryPoint {
  return { lat: profile.lat, lng: profile.lng, city: profile.city };
}

export async function readCartRows(db: Db, userId: string): Promise<CartRow[]> {
  const rows = await db
    .select()
    .from(cartItems)
    .where(eq(cartItems.userId, userId))
    .orderBy(asc(cartItems.addedAt), asc(cartItems.dishId));
  return rows.map((r) => ({
    id: r.id,
    dishId: r.dishId,
    restaurantId: r.restaurantId,
    quantity: r.quantity,
    participantId: r.participantId,
    addedBy: r.addedBy,
  }));
}

export function toCartLine(dish: CatalogDish, quantity: number, addedBy: string | null = null): CartLine {
  return {
    dish_id: dish.id,
    name: dish.name,
    quantity,
    unit_price: dish.price,
    line_total: dish.price * quantity,
    veg_type: dish.vegType,
    jain_friendly: dish.jainFriendly,
    spice_level: dish.spiceLevel,
    allergens: dish.allergens,
    prep_minutes: dish.prepMinutes,
    added_by: addedBy,
  };
}

/** Constraints for every group participant who has lines in the cart. */
export async function participantConstraints(
  db: Db,
  rows: CartRow[],
): Promise<Map<string, SafetyConstraints & { name: string }>> {
  const ids = [...new Set(rows.map((r) => r.participantId).filter((id): id is string => !!id))];
  const map = new Map<string, SafetyConstraints & { name: string }>();
  for (const id of ids) {
    const [p] = await db.select().from(groupParticipants).where(eq(groupParticipants.id, id)).limit(1);
    if (p) {
      map.set(id, {
        name: p.name,
        diet: p.diet as Diet,
        allergens: p.allergens as Allergen[],
        keywords: p.avoidKeywords,
      });
    }
  }
  return map;
}

export interface CartIssue {
  dish_id: string;
  name: string;
  code: string;
  reasons: string[];
  eater: string;
}

/** Re-checks every line against the person it is for. Used by the cart view, preview and placement. */
export function auditCart(
  catalog: Catalog,
  rows: CartRow[],
  hostConstraints: SafetyConstraints,
  participants: Map<string, SafetyConstraints & { name: string }>,
): CartIssue[] {
  const issues: CartIssue[] = [];
  for (const row of rows) {
    const dish = catalog.dishById.get(row.dishId);
    if (!dish) {
      issues.push({
        dish_id: row.dishId,
        name: row.dishId,
        code: "DISH_NOT_FOUND",
        reasons: ["no longer on the menu"],
        eater: "you",
      });
      continue;
    }
    const participant = row.participantId ? participants.get(row.participantId) : undefined;
    const constraints = participant ?? hostConstraints;
    const verdict = dishSafety(dish, constraints);
    if (!verdict.safe) {
      const code = verdict.codes.some((c) => c.startsWith("DIET"))
        ? "DIET_CONFLICT"
        : verdict.codes.some((c) => c.startsWith("ALLERGEN"))
          ? "ALLERGEN_CONFLICT"
          : "AVOID_CONFLICT";
      issues.push({
        dish_id: dish.id,
        name: dish.name,
        code,
        reasons: verdict.reasons,
        eater: participant?.name ?? "you",
      });
    }
  }
  return issues;
}

export async function buildCartView(
  ctx: AppContext,
  user: UserContext,
  rows?: CartRow[],
  call?: CallConstraints,
): Promise<CartView> {
  const catalog = await loadCatalog(ctx.db);
  const cartRows = rows ?? (await readCartRows(ctx.db, user.id));
  const point = deliveryPoint(user.profile);
  const lines: CartLine[] = [];
  let restaurant: CatalogRestaurant | null = null;
  let maxPrep = 0;
  for (const row of cartRows) {
    const dish = catalog.dishById.get(row.dishId);
    if (!dish) continue;
    restaurant = restaurant ?? catalog.restaurantById.get(dish.restaurantId) ?? null;
    maxPrep = Math.max(maxPrep, dish.prepMinutes);
    lines.push(toCartLine(dish, row.quantity, row.addedBy));
  }
  const totals = computeTotals(lines);
  const warnings: Warning[] = [];
  let eta: number | null = null;
  if (restaurant) {
    const travel = travelFor(restaurant, point).minutes;
    eta = maxPrep + travel;
    if (!restaurant.isOpen) {
      warnings.push({
        code: "RESTAURANT_CLOSED",
        message: `${restaurant.name} is closed and cannot take orders.`,
      });
    }
    if (restaurant.city !== user.profile.city) {
      warnings.push({
        code: "OUTSIDE_DELIVERY_CITY",
        message: `${restaurant.name} is in ${restaurant.city} but the delivery address is in ${user.profile.city}; delivery would take about ${eta} min.`,
      });
    }
  }
  const participants = await participantConstraints(ctx.db, cartRows);
  for (const issue of auditCart(catalog, cartRows, eaterConstraints(user.profile, call), participants)) {
    warnings.push({
      code: issue.code,
      message: `${issue.name} is not safe for ${issue.eater}: ${issue.reasons.join(", ")}.`,
    });
  }
  if (user.profile.defaultBudget !== null && totals.total > user.profile.defaultBudget) {
    warnings.push({
      code: "OVER_DEFAULT_BUDGET",
      message: `Total ${formatRupees(totals.total)} is above the usual budget of ${formatRupees(user.profile.defaultBudget)}.`,
    });
  }
  if (requiresReconfirmation(totals.total)) {
    warnings.push({
      code: "HIGH_VALUE_ORDER",
      message: `Total ${formatRupees(totals.total)} is above ${formatRupees(HIGH_VALUE_THRESHOLD)}: placing it needs a second explicit confirmation.`,
    });
  }
  return {
    restaurant: restaurant ? toRestaurantSummary(restaurant, point) : null,
    items: lines,
    item_count: lines.reduce((n, l) => n + l.quantity, 0),
    subtotal: totals.subtotal,
    delivery_fee: totals.delivery_fee,
    total: totals.total,
    eta_minutes: eta,
    high_value: requiresReconfirmation(totals.total),
    default_budget: user.profile.defaultBudget,
    warnings,
  };
}

// ---------------------------------------------------------------- alternatives

export function findAlternatives(
  catalog: Catalog,
  point: DeliveryPoint,
  constraints: SafetyConstraints,
  opts: {
    sameRestaurant?: string;
    baseName?: string;
    cuisine?: string;
    maxPrice?: number;
    exclude?: string[];
  },
  count = 3,
): AlternativeDish[] {
  const out: AlternativeDish[] = [];
  const seen = new Set(opts.exclude ?? []);
  const consider = (r: CatalogRestaurant, filter: (d: CatalogDish) => boolean) => {
    const travel = travelFor(r, point).minutes;
    const dishes = (catalog.dishesByRestaurant.get(r.id) ?? [])
      .filter((d) => !seen.has(d.id) && filter(d) && dishSafety(d, constraints).safe)
      .filter((d) => opts.maxPrice === undefined || d.price <= opts.maxPrice)
      .sort((a, b) => b.rating - a.rating);
    for (const d of dishes) {
      if (out.length >= count) return;
      if (out.some((o) => o.name === d.name)) continue;
      seen.add(d.id);
      out.push({
        dish_id: d.id,
        name: d.name,
        price: d.price,
        spice_level: d.spiceLevel,
        restaurant_id: r.id,
        restaurant_name: r.name,
        eta_minutes: d.prepMinutes + travel,
      });
    }
  };
  const open = catalog.restaurants.filter((r) => r.isOpen);
  if (opts.sameRestaurant) {
    const r = catalog.restaurantById.get(opts.sameRestaurant);
    if (r?.isOpen) consider(r, () => true);
  }
  if (opts.baseName && out.length < count) {
    for (const r of open.filter((x) => x.city === point.city).sort((a, b) => b.rating - a.rating)) {
      consider(r, (d) => d.baseName === opts.baseName);
      if (out.length >= count) break;
    }
  }
  if (opts.cuisine && out.length < count) {
    for (const r of open
      .filter((x) => x.city === point.city && x.cuisine === opts.cuisine)
      .sort((a, b) => b.rating - a.rating)) {
      consider(r, () => true);
      if (out.length >= count) break;
    }
  }
  if (out.length < count) {
    for (const r of open.filter((x) => x.city === point.city).sort((a, b) => b.rating - a.rating)) {
      consider(r, () => true);
      if (out.length >= count) break;
    }
  }
  return out;
}

// ---------------------------------------------------------------- mutations

export function resolveDish(catalog: Catalog, dishId: unknown): CatalogDish {
  const id = normalizeDishId(dishId);
  const dish = id ? catalog.dishById.get(id) : undefined;
  if (!dish) {
    throw notFound(
      "DISH_NOT_FOUND",
      `No dish with id "${String(dishId)}". Use ids from search_restaurants or get_menu (e.g. D0001).`,
    );
  }
  return dish;
}

export interface AddToCartInput extends CallConstraints {
  dish_id: string;
  quantity?: number;
  max_total?: number;
  replace_cart?: boolean;
}

export interface CartMutationResult {
  cart: CartView;
  line: CartLine | null;
  message: string;
}

/** Checks one dish for one eater and throws the matching business error with safe alternatives. */
export function assertDishAllowed(
  catalog: Catalog,
  dish: CatalogDish,
  restaurant: CatalogRestaurant,
  constraints: SafetyConstraints,
  point: DeliveryPoint,
  eater = "the user",
): void {
  if (!restaurant.isOpen) {
    throw conflict("RESTAURANT_CLOSED", `${restaurant.name} is closed and cannot take orders.`, {
      restaurant_id: restaurant.id,
      alternatives: findAlternatives(catalog, point, constraints, {
        baseName: dish.baseName,
        cuisine: restaurant.cuisine,
      }),
    });
  }
  const verdict = dishSafety(dish, constraints);
  if (!verdict.safe) {
    const code = verdict.codes.some((c) => c.startsWith("ALLERGEN"))
      ? "ALLERGEN_CONFLICT"
      : verdict.codes.some((c) => c.startsWith("DIET"))
        ? "DIET_CONFLICT"
        : "AVOID_CONFLICT";
    throw unprocessable(
      code,
      `${dish.name} is not safe for ${eater}: ${verdict.reasons.join(", ")}. It was not added.`,
      {
        dish_id: dish.id,
        conflicts: verdict.reasons,
        alternatives: findAlternatives(catalog, point, constraints, {
          sameRestaurant: restaurant.id,
          cuisine: restaurant.cuisine,
          exclude: [dish.id],
        }),
      },
    );
  }
}

export async function addToCart(
  ctx: AppContext,
  user: UserContext,
  input: AddToCartInput,
): Promise<CartMutationResult> {
  const catalog = await loadCatalog(ctx.db);
  const dish = resolveDish(catalog, input.dish_id);
  const restaurant = catalog.restaurantById.get(dish.restaurantId)!;
  const quantity = input.quantity ?? 1;
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_LINE_QUANTITY) {
    throw unprocessable("QUANTITY_LIMIT", `Quantity must be a whole number from 1 to ${MAX_LINE_QUANTITY}.`);
  }
  const point = deliveryPoint(user.profile);
  const constraints = eaterConstraints(user.profile, input);
  assertDishAllowed(catalog, dish, restaurant, constraints, point);

  const rows = await ctx.db.transaction(async (tx) => {
    let current = await readCartRows(tx as unknown as Db, user.id);
    const other = current.find((r) => r.restaurantId !== dish.restaurantId);
    if (other) {
      const otherRestaurant = catalog.restaurantById.get(other.restaurantId);
      if (!input.replace_cart) {
        throw conflict(
          "CART_RESTAURANT_CONFLICT",
          `The cart has items from ${otherRestaurant?.name ?? other.restaurantId}. A cart holds one restaurant at a time: ask the user whether to start a new cart from ${restaurant.name}, and if they agree call add_to_cart again with replace_cart: true.`,
          {
            cart_restaurant: { restaurant_id: other.restaurantId, name: otherRestaurant?.name ?? null },
            new_restaurant: { restaurant_id: restaurant.id, name: restaurant.name },
          },
        );
      }
      await tx.delete(cartItems).where(eq(cartItems.userId, user.id));
      current = [];
    }
    const existing = current.find((r) => r.dishId === dish.id && r.participantId === null);
    const newQty = (existing?.quantity ?? 0) + quantity;
    if (newQty > MAX_LINE_QUANTITY) {
      throw unprocessable("QUANTITY_LIMIT", `At most ${MAX_LINE_QUANTITY} of one dish per order.`);
    }
    if (input.max_total !== undefined) {
      const currentTotal = current.reduce(
        (sum, r) => sum + (catalog.dishById.get(r.dishId)?.price ?? 0) * r.quantity,
        0,
      );
      const wouldBe = currentTotal + dish.price * quantity;
      if (wouldBe > input.max_total) {
        throw unprocessable(
          "BUDGET_LIMIT",
          `Adding ${quantity} × ${dish.name} (${formatRupees(dish.price * quantity)}) would make the total ${formatRupees(wouldBe)}, over the stated budget of ${formatRupees(input.max_total)}. Nothing was added.`,
          {
            max_total: input.max_total,
            current_total: currentTotal,
            would_be_total: wouldBe,
            remaining_budget: Math.max(0, input.max_total - currentTotal),
            alternatives: findAlternatives(catalog, point, constraints, {
              sameRestaurant: restaurant.id,
              cuisine: restaurant.cuisine,
              maxPrice: Math.max(0, Math.floor((input.max_total - currentTotal) / quantity)),
              exclude: [dish.id],
            }),
          },
        );
      }
    }
    if (existing) {
      await tx.update(cartItems).set({ quantity: newQty }).where(eq(cartItems.id, existing.id));
    } else {
      await tx.insert(cartItems).values({
        userId: user.id,
        restaurantId: restaurant.id,
        dishId: dish.id,
        quantity,
      });
    }
    return readCartRows(tx as unknown as Db, user.id);
  });

  const cart = await buildCartView(ctx, user, rows, input);
  const lineQty = rows.find((r) => r.dishId === dish.id && r.participantId === null)?.quantity ?? quantity;
  return {
    cart,
    line: toCartLine(dish, lineQty),
    message: `Added ${quantity} × ${dish.name}. Cart total ${formatRupees(cart.total)}.`,
  };
}

export interface UpdateCartInput extends CallConstraints {
  dish_id: string;
  quantity: number;
  max_total?: number;
}

export async function updateCartItem(
  ctx: AppContext,
  user: UserContext,
  input: UpdateCartInput,
): Promise<CartMutationResult> {
  const catalog = await loadCatalog(ctx.db);
  const dish = resolveDish(catalog, input.dish_id);
  const quantity = input.quantity;
  if (!Number.isInteger(quantity) || quantity < 0 || quantity > MAX_LINE_QUANTITY) {
    throw unprocessable(
      "QUANTITY_LIMIT",
      `Quantity must be a whole number from 0 to ${MAX_LINE_QUANTITY} (0 removes the item).`,
    );
  }
  const point = deliveryPoint(user.profile);
  let existingId = "";
  const rows = await ctx.db.transaction(async (tx) => {
    const current = await readCartRows(tx as unknown as Db, user.id);
    // The user's own line first; otherwise a line a group-order guest added for themselves.
    const existing =
      current.find((r) => r.dishId === dish.id && r.participantId === null) ??
      current.find((r) => r.dishId === dish.id);
    if (!existing) {
      throw notFound("ITEM_NOT_IN_CART", `${dish.name} is not in the cart.`, {
        cart_dish_ids: current.map((r) => r.dishId),
      });
    }
    existingId = existing.id;
    if (quantity === 0) {
      await tx.delete(cartItems).where(eq(cartItems.id, existing.id));
    } else {
      if (quantity > existing.quantity) {
        const restaurant = catalog.restaurantById.get(dish.restaurantId)!;
        const guest = existing.participantId
          ? (await participantConstraints(tx as unknown as Db, [existing])).get(existing.participantId)
          : undefined;
        const constraints = guest
          ? mergeConstraints(guest, {
              diet: input.diet,
              allergens: input.avoid_allergens,
              keywords: input.avoid_keywords,
            })
          : eaterConstraints(user.profile, input);
        assertDishAllowed(catalog, dish, restaurant, constraints, point, guest?.name ?? "the user");
        if (input.max_total !== undefined) {
          const others = current
            .filter((r) => r.id !== existing.id)
            .reduce((sum, r) => sum + (catalog.dishById.get(r.dishId)?.price ?? 0) * r.quantity, 0);
          const wouldBe = others + dish.price * quantity;
          if (wouldBe > input.max_total) {
            throw unprocessable(
              "BUDGET_LIMIT",
              `${quantity} × ${dish.name} would make the total ${formatRupees(wouldBe)}, over the stated budget of ${formatRupees(input.max_total)}. The cart was not changed.`,
              {
                max_total: input.max_total,
                would_be_total: wouldBe,
                max_affordable_quantity: Math.max(0, Math.floor((input.max_total - others) / dish.price)),
              },
            );
          }
        }
      }
      await tx.update(cartItems).set({ quantity }).where(eq(cartItems.id, existing.id));
    }
    return readCartRows(tx as unknown as Db, user.id);
  });
  const cart = await buildCartView(ctx, user, rows, input);
  const updated = rows.find((r) => r.id === existingId);
  return {
    cart,
    line: quantity > 0 ? toCartLine(dish, quantity, updated?.addedBy ?? null) : null,
    message:
      quantity === 0
        ? `Removed ${dish.name}. Cart total ${formatRupees(cart.total)}.`
        : `${dish.name} is now × ${quantity}. Cart total ${formatRupees(cart.total)}.`,
  };
}

export async function clearCart(ctx: AppContext, user: UserContext): Promise<CartView> {
  await ctx.db.delete(cartItems).where(eq(cartItems.userId, user.id));
  return buildCartView(ctx, user, []);
}

export function cartRowsTotal(catalog: Catalog, rows: CartRow[]): number {
  return rows.reduce((sum, r) => sum + (catalog.dishById.get(r.dishId)?.price ?? 0) * r.quantity, 0);
}

export function assertNotEmpty(rows: CartRow[]): void {
  if (rows.length === 0) {
    throw new AppError("CART_EMPTY", "The cart is empty. Add dishes with add_to_cart first.", 409);
  }
}
