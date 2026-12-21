import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import * as schema from "./schema";

export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;
export type DbKind = "pg" | "pglite";

export interface DbHandle {
  db: Db;
  kind: DbKind;
  close: () => Promise<void>;
  /**
   * Runs `fn` while holding a database-wide lock on one dedicated connection, so concurrent
   * cold starts never migrate or seed at the same time.
   */
  exclusive: <T>(fn: (db: Db) => Promise<T>) => Promise<T>;
}

const LOCK_KEY = 727_001;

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
    // PGlite is a single in-process connection: nothing else can race with it.
    return { db, kind: "pglite", close: () => client.close(), exclusive: (fn) => fn(db) };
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
  return {
    db,
    kind: "pg",
    close: () => pool.end(),
    exclusive: async (fn) => {
      const client = await pool.connect();
      try {
        await client.query("select pg_advisory_lock($1)", [LOCK_KEY]);
        try {
          return await fn(drizzle(client, { schema }) as unknown as Db);
        } finally {
          await client.query("select pg_advisory_unlock($1)", [LOCK_KEY]);
        }
      } finally {
        client.release();
      }
    },
  };
}

/** Finds the drizzle migrations folder from the source tree, the bundled dist, or MIGRATIONS_DIR. */
export function migrationsFolder(): string {
  const candidates = [
    ...(process.env.MIGRATIONS_DIR ? [process.env.MIGRATIONS_DIR] : []),
    ...["../../drizzle", "../drizzle", "./drizzle"].map((rel) =>
      fileURLToPath(new URL(rel, import.meta.url)),
    ),
    `${process.cwd()}/drizzle`,
  ];
  const found = candidates.find((dir) => existsSync(`${dir}/meta/_journal.json`));
  if (!found) throw new Error(`Migrations folder not found (looked in ${candidates.join(", ")})`);
  return found;
}

export async function runMigrations(db: Db, kind: DbKind): Promise<void> {
  const folder = migrationsFolder();
  if (kind === "pglite") {
    const { migrate } = await import("drizzle-orm/pglite/migrator");
    // biome-ignore lint/suspicious/noExplicitAny: the pglite migrator expects its own database type
    await migrate(db as any, { migrationsFolder: folder });
  } else {
    const { migrate } = await import("drizzle-orm/node-postgres/migrator");
    // biome-ignore lint/suspicious/noExplicitAny: the node-postgres migrator expects its own database type
    await migrate(db as any, { migrationsFolder: folder });
  }
}

export { schema };
