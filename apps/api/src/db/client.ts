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
 * The URL for work that must stay on one server session. Neon's pooled endpoint (PgBouncer in
 * transaction mode) can run each statement on a different backend, so a session advisory lock
 * taken there may never be released. The direct endpoint is DATABASE_URL_UNPOOLED, which the
 * Neon integration sets, or else the pooled host without its "-pooler" suffix.
 */
export function directUrlFor(url: string, unpooled?: string): string {
  if (unpooled) return unpooled;
  try {
    const parsed = new URL(url);
    if (!parsed.hostname.includes("-pooler.")) return url;
    parsed.hostname = parsed.hostname.replace("-pooler.", ".");
    return parsed.toString();
  } catch {
    return url;
  }
}

/**
 * Connects to Postgres. `pglite:<dir>` (or `pglite:memory`) uses the embedded PGlite engine,
 * which needs no server: used by tests and zero-setup local development.
 */
/**
 * Spells out certificate verification. node-postgres 8 already treats sslmode=require (Neon's
 * default) as verify-full but warns that v9 will weaken it to libpq's meaning; naming
 * verify-full keeps today's checks and silences the warning on every cold start.
 */
export function withVerifiedTls(url: string): string {
  try {
    const parsed = new URL(url);
    const mode = parsed.searchParams.get("sslmode");
    if (mode !== "prefer" && mode !== "require" && mode !== "verify-ca") return url;
    if (parsed.searchParams.get("uselibpqcompat") === "true") return url;
    parsed.searchParams.set("sslmode", "verify-full");
    return parsed.toString();
  } catch {
    return url;
  }
}

export async function connectDb(url: string, opts: { directUrl?: string } = {}): Promise<DbHandle> {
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
    connectionString: withVerifiedTls(url),
    max: 5,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 15_000,
  });
  const db = drizzle(pool, { schema }) as unknown as Db;
  const directUrl = withVerifiedTls(directUrlFor(url, opts.directUrl));
  return {
    db,
    kind: "pg",
    close: () => pool.end(),
    exclusive: async (fn) => {
      // Its own session on the direct endpoint, so one backend holds and releases the lock.
      const client = new pg.default.Client({ connectionString: directUrl, connectionTimeoutMillis: 15_000 });
      await client.connect();
      try {
        await client.query("select pg_advisory_lock($1)", [LOCK_KEY]);
        try {
          return await fn(drizzle(client, { schema }) as unknown as Db);
        } finally {
          await client.query("select pg_advisory_unlock($1)", [LOCK_KEY]);
        }
      } finally {
        await client.end();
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
