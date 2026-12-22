import { loadEnv } from "../src/config/env";
import { connectDb, runMigrations } from "../src/db/client";

/** Applies pending migrations to DATABASE_URL. */
const env = loadEnv();
const handle = await connectDb(env.DATABASE_URL, { directUrl: env.DATABASE_URL_UNPOOLED });
try {
  await handle.exclusive((db) => runMigrations(db, handle.kind));
  console.log(`Migrations applied (${handle.kind}).`);
} finally {
  await handle.close();
}
