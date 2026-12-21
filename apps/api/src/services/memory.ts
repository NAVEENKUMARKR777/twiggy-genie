import type { PreferenceSummary, UsualItem } from "@twiggy/shared";
import { and, desc, eq, inArray, ne } from "drizzle-orm";
import type { AppContext } from "../context";
import { orderItems, orders } from "../db/schema";
import { dishSafety, loadCatalog } from "./catalog";
import { eaterConstraints, type UserContext } from "./users";

/**
 * What the user usually orders, learned from past orders (not cancelled ones): favourite dishes
 * and cuisines, typical spend and spice level. Usuals that are no longer safe for the user's
 * current profile, or whose restaurant is closed, are marked or dropped.
 */
export async function preferenceSummary(ctx: AppContext, user: UserContext): Promise<PreferenceSummary> {
  const recent = await ctx.db
    .select({ id: orders.id, restaurantId: orders.restaurantId, total: orders.total })
    .from(orders)
    .where(and(eq(orders.userId, user.id), ne(orders.status, "CANCELLED")))
    .orderBy(desc(orders.placedAt))
    .limit(30);
  if (recent.length === 0) {
    return {
      order_count: 0,
      favourite_cuisines: [],
      usual_items: [],
      typical_spend: null,
      preferred_spice: null,
    };
  }
  const items = await ctx.db
    .select({ orderId: orderItems.orderId, dishId: orderItems.dishId, quantity: orderItems.quantity })
    .from(orderItems)
    .where(
      inArray(
        orderItems.orderId,
        recent.map((o) => o.id),
      ),
    );
  const catalog = await loadCatalog(ctx.db);
  const constraints = eaterConstraints(user.profile);

  const cuisineCount = new Map<string, number>();
  for (const o of recent) {
    const cuisine = catalog.restaurantById.get(o.restaurantId)?.cuisine;
    if (cuisine) cuisineCount.set(cuisine, (cuisineCount.get(cuisine) ?? 0) + 1);
  }

  const dishCount = new Map<string, number>();
  let spiceSum = 0;
  let spiceN = 0;
  for (const it of items) {
    dishCount.set(it.dishId, (dishCount.get(it.dishId) ?? 0) + 1);
    const dish = catalog.dishById.get(it.dishId);
    if (dish) {
      spiceSum += dish.spiceLevel * it.quantity;
      spiceN += it.quantity;
    }
  }

  const usual: UsualItem[] = [];
  for (const [dishId, times] of [...dishCount.entries()].sort((a, b) => b[1] - a[1])) {
    const dish = catalog.dishById.get(dishId);
    if (!dish) continue;
    if (!dishSafety(dish, constraints).safe) continue;
    const restaurant = catalog.restaurantById.get(dish.restaurantId);
    if (!restaurant) continue;
    usual.push({
      dish_id: dish.id,
      name: dish.name,
      restaurant_id: restaurant.id,
      restaurant_name: restaurant.name,
      times_ordered: times,
      accepting_orders: restaurant.isOpen,
    });
    if (usual.length >= 5) break;
  }

  const totals = recent.map((o) => o.total).sort((a, b) => a - b);
  const median = totals[Math.floor(totals.length / 2)] ?? null;
  return {
    order_count: recent.length,
    favourite_cuisines: [...cuisineCount.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([c]) => c)
      .slice(0, 3),
    usual_items: usual,
    typical_spend: median,
    preferred_spice: spiceN ? Math.round(spiceSum / spiceN) : null,
  };
}
