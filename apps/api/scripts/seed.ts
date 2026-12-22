import { sql } from "drizzle-orm";
import { loadEnv } from "../src/config/env";
import { connectDb, runMigrations } from "../src/db/client";
import { dishes, restaurants } from "../src/db/schema";
import { seedCatalog, seedDemoUsers } from "../src/db/seed";

/**
 * Migrates, then upserts the catalogue from the dataset (re-running refreshes sanitized
 * descriptions) and creates any missing demo logins with their order history.
 */
const env = loadEnv();
const handle = await connectDb(env.DATABASE_URL, { directUrl: env.DATABASE_URL_UNPOOLED });
try {
  await handle.exclusive(async (db) => {
    await runMigrations(db, handle.kind);
    const catalogue = await seedCatalog(db);
    console.log(`Catalogue: ${catalogue.restaurants} restaurants, ${catalogue.dishes} dishes.`);
    console.log(`Descriptions with removed instructions: ${catalogue.flagged.join(", ") || "none"}.`);
    const users = await seedDemoUsers(db, env.DEMO_PASSWORD, new Date());
    console.log(users.length ? `Demo users created: ${users.join(", ")}.` : "Demo users already present.");
    const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(restaurants);
    const [d] = await db.select({ n: sql<number>`count(*)::int` }).from(dishes);
    console.log(`Database now holds ${r?.n} restaurants and ${d?.n} dishes.`);
  });
} finally {
  await handle.close();
}
