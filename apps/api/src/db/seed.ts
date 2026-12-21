import { eq, sql } from "drizzle-orm";
import type { Logger } from "pino";
import { RAW_DISHES, RAW_RESTAURANTS, splitDishName } from "../data/dataset";
import { newOrderId } from "../domain/ids";
import { sanitizeDescription } from "../domain/injection";
import { buildSchedule, LIFECYCLE } from "../domain/lifecycle";
import { computeTotals } from "../domain/pricing";
import { type Catalog, dishSafety, invalidateCatalog, loadCatalog, travelFor } from "../services/catalog";
import { PERSONAS, type Persona } from "../services/personas";
import { createUser, findUserByEmail, safetyConstraintsOf } from "../services/users";
import { type Db, type DbHandle, runMigrations } from "./client";
import { dishes, orderEvents, orderItems, orders, restaurants } from "./schema";

/** Loads the dataset. Descriptions are sanitized here, once; only the sanitized text is ever served. */
export async function seedCatalog(
  db: Db,
): Promise<{ restaurants: number; dishes: number; flagged: string[] }> {
  const flagged: string[] = [];
  const rRows = RAW_RESTAURANTS.map((r) => {
    const clean = sanitizeDescription(r.description, `${r.cuisine} favourites in ${r.city}.`);
    if (clean.flagged) flagged.push(r.id);
    return {
      id: r.id,
      name: r.name,
      city: r.city,
      cuisine: r.cuisine,
      descriptionRaw: r.description,
      descriptionSafe: clean.text,
      injectionFlagged: clean.flagged,
      lat: r.lat,
      lng: r.lng,
      rating: r.rating,
      openHours: r.open_hours,
      isOpen: r.is_open,
      priceBand: r.price_band,
    };
  });
  await db
    .insert(restaurants)
    .values(rRows)
    .onConflictDoUpdate({
      target: restaurants.id,
      set: {
        name: sql`excluded.name`,
        city: sql`excluded.city`,
        cuisine: sql`excluded.cuisine`,
        descriptionRaw: sql`excluded.description_raw`,
        descriptionSafe: sql`excluded.description_safe`,
        injectionFlagged: sql`excluded.injection_flagged`,
        lat: sql`excluded.lat`,
        lng: sql`excluded.lng`,
        rating: sql`excluded.rating`,
        openHours: sql`excluded.open_hours`,
        isOpen: sql`excluded.is_open`,
        priceBand: sql`excluded.price_band`,
      },
    });

  const dRows = RAW_DISHES.map((d) => {
    const { base, variant } = splitDishName(d.name);
    return {
      id: d.id,
      restaurantId: d.restaurant_id,
      name: d.name,
      baseName: base,
      variant,
      vegType: d.veg_type,
      jainFriendly: d.jain_friendly,
      spiceLevel: d.spice_level,
      allergens: d.allergens,
      price: d.price,
      prepMinutes: d.prep_minutes,
      rating: d.rating,
    };
  });
  for (let i = 0; i < dRows.length; i += 500) {
    await db
      .insert(dishes)
      .values(dRows.slice(i, i + 500))
      .onConflictDoUpdate({
        target: dishes.id,
        set: {
          restaurantId: sql`excluded.restaurant_id`,
          name: sql`excluded.name`,
          baseName: sql`excluded.base_name`,
          variant: sql`excluded.variant`,
          vegType: sql`excluded.veg_type`,
          jainFriendly: sql`excluded.jain_friendly`,
          spiceLevel: sql`excluded.spice_level`,
          allergens: sql`excluded.allergens`,
          price: sql`excluded.price`,
          prepMinutes: sql`excluded.prep_minutes`,
          rating: sql`excluded.rating`,
        },
      });
  }
  invalidateCatalog(db);
  return { restaurants: rRows.length, dishes: dRows.length, flagged };
}

/** Creates delivered past orders for a persona, choosing safe dishes from real restaurants in its city. */
export async function seedHistory(
  db: Db,
  catalog: Catalog,
  userId: string,
  persona: Persona,
  now: Date,
): Promise<number> {
  const constraints = safetyConstraintsOf(persona.profile);
  const point = { lat: persona.profile.lat, lng: persona.profile.lng, city: persona.profile.city };
  let created = 0;
  for (const spec of persona.history) {
    const wanted = spec.items.map(([base]) => base);
    const restaurant = catalog.restaurants
      .filter((r) => r.city === persona.profile.city && r.isOpen)
      .filter((r) => {
        const menu = catalog.dishesByRestaurant.get(r.id) ?? [];
        return wanted.every((b) => menu.some((d) => d.baseName === b && dishSafety(d, constraints).safe));
      })
      .sort((a, b) => b.rating - a.rating)[0];
    if (!restaurant) continue;
    const menu = catalog.dishesByRestaurant.get(restaurant.id) ?? [];
    const lines = spec.items.map(([base, quantity]) => {
      const options = menu.filter((d) => d.baseName === base && dishSafety(d, constraints).safe);
      const dish =
        options.find((d) => d.variant === "Regular") ?? options.sort((a, b) => a.price - b.price)[0]!;
      return { dish, quantity };
    });
    const totals = computeTotals(lines.map((l) => ({ unit_price: l.dish.price, quantity: l.quantity })));
    const travel = travelFor(restaurant, point).minutes;
    const maxPrep = Math.max(...lines.map((l) => l.dish.prepMinutes));
    const placedAt = new Date(now.getTime() - spec.daysAgo * 86_400_000);
    // hh:00 IST is (hh − 6):30 UTC, since IST is UTC+5:30.
    placedAt.setUTCHours(spec.hourIst - 6, 30, 0, 0);
    const schedule = buildSchedule(placedAt, maxPrep, travel);
    const orderId = newOrderId();
    await db.insert(orders).values({
      id: orderId,
      userId,
      restaurantId: restaurant.id,
      confirmationId: null,
      status: "DELIVERED",
      subtotal: totals.subtotal,
      deliveryFee: totals.delivery_fee,
      total: totals.total,
      etaMinutes: maxPrep + travel,
      travelMinutes: travel,
      schedule,
      deliverTo: {
        label: persona.profile.locality,
        address_line: persona.profile.addressLine,
        city: persona.profile.city,
        lat: persona.profile.lat,
        lng: persona.profile.lng,
      },
      warnings: [],
      source: "seed",
      placedAt,
    });
    await db.insert(orderItems).values(
      lines.map((l) => ({
        orderId,
        dishId: l.dish.id,
        name: l.dish.name,
        quantity: l.quantity,
        unitPrice: l.dish.price,
        lineTotal: l.dish.price * l.quantity,
      })),
    );
    await db
      .insert(orderEvents)
      .values(LIFECYCLE.map((s) => ({ orderId, status: s, at: new Date(schedule[s]) })))
      .onConflictDoNothing();
    created++;
  }
  return created;
}

/** The four shared demo logins (idempotent). */
export async function seedDemoUsers(db: Db, password: string, now: Date): Promise<string[]> {
  const catalog = await loadCatalog(db);
  const created: string[] = [];
  for (const persona of PERSONAS) {
    if (await findUserByEmail(db, persona.email)) continue;
    const userId = await createUser(db, {
      name: persona.name,
      email: persona.email,
      password,
      isDemo: true,
      profile: persona.profile,
    });
    await seedHistory(db, catalog, userId, persona, now);
    created.push(persona.email);
  }
  return created;
}

/**
 * Applies migrations and seeds an empty database. Always on for PGlite; on Postgres only when
 * AUTO_MIGRATE=true (e.g. a fresh Neon database behind a Vercel deployment).
 */
export async function ensureDatabase(
  handle: DbHandle,
  opts: { autoMigrate: boolean; demoPassword: string; log?: Logger; now?: Date },
): Promise<void> {
  if (handle.kind !== "pglite" && !opts.autoMigrate) return;
  await handle.exclusive(async (db) => {
    await runMigrations(db, handle.kind);
    const [row] = await db.select({ n: sql<number>`count(*)::int` }).from(restaurants);
    if ((row?.n ?? 0) === 0) {
      const result = await seedCatalog(db);
      opts.log?.info({ ...result }, "seeded catalogue");
    }
    const [demo] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(dishes)
      .where(eq(dishes.id, "D0001"));
    if ((demo?.n ?? 0) > 0) {
      const users = await seedDemoUsers(db, opts.demoPassword, opts.now ?? new Date());
      if (users.length) opts.log?.info({ users }, "seeded demo users");
    }
  });
  invalidateCatalog(handle.db);
}
