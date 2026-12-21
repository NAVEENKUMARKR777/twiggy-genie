import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import * as schema from "./schema";

export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;

export interface DbHandle {
  db: Db;
  kind: "pg" | "pglite";
  close: () => Promise<void>;
}

/**
 * Connects to Postgres. `pglite:<dir>` (or `pglite:memory`) uses the embedded PGlite engine,
 * which needs no server: used by tests and zero-setup local development.
 */
export async function connectDb(url: string): Promise<DbHandle> {
  if (url.startsWith("pglite:")) {
    const target = url.slice("pglite:".length);
    const { PGlite } = await import("@electric-sql/pglite");
    const { drizzle } = await import("drizzle-orm/pglite");
    const client = target === "memory" || target === "" ? new PGlite() : new PGlite(target);
    await client.waitReady;
    const db = drizzle(client, { schema }) as unknown as Db;
    return { db, kind: "pglite", close: () => client.close() };
  }

  const pg = await import("pg");
  const { drizzle } = await import("drizzle-orm/node-postgres");
  const pool = new pg.default.Pool({
    connectionString: url,
    max: 5,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 15_000,
  });
  const db = drizzle(pool, { schema }) as unknown as Db;
  return { db, kind: "pg", close: () => pool.end() };
}

/** Finds the drizzle migrations folder from both the source tree and the bundled dist. */
export function migrationsFolder(): string {
  const candidates = ["../../drizzle", "../drizzle", "./drizzle"].map((rel) =>
    fileURLToPath(new URL(rel, import.meta.url)),
  );
  const found = candidates.find((dir) => existsSync(dir));
  if (!found) throw new Error(`Migrations folder not found (looked in ${candidates.join(", ")})`);
  return found;
}

export async function runMigrations(handle: DbHandle): Promise<void> {
  const folder = migrationsFolder();
  if (handle.kind === "pglite") {
    const { migrate } = await import("drizzle-orm/pglite/migrator");
    // biome-ignore lint/suspicious/noExplicitAny: the pglite migrator expects its own database type
    await migrate(handle.db as any, { migrationsFolder: folder });
  } else {
    const { migrate } = await import("drizzle-orm/node-postgres/migrator");
    // biome-ignore lint/suspicious/noExplicitAny: the node-postgres migrator expects its own database type
    await migrate(handle.db as any, { migrationsFolder: folder });
  }
}

export { schema };
