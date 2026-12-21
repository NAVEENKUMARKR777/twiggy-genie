import { sql } from "drizzle-orm";
import type { AppContext } from "../context";
import { usageCounters } from "../db/schema";

/** Calendar day in India (YYYY-MM-DD), the window for daily limits. */
export function istDay(now: Date): string {
  return new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);
}

/**
 * Counts one Genie turn that needs the LLM and reports whether the user is still within today's
 * limit. The counter is a single atomic upsert, so concurrent requests cannot slip past it.
 */
export async function consumeChatTurn(ctx: AppContext, userId: string, limit: number): Promise<boolean> {
  const [row] = await ctx.db
    .insert(usageCounters)
    .values({ key: `chat:${userId}`, day: istDay(ctx.now()), count: 1 })
    .onConflictDoUpdate({
      target: [usageCounters.key, usageCounters.day],
      set: { count: sql`${usageCounters.count} + 1` },
    })
    .returning({ count: usageCounters.count });
  return (row?.count ?? 1) <= limit;
}

/** Adds the tokens a turn used to the user's daily total (reporting only). */
export async function recordTokens(ctx: AppContext, userId: string, tokens: number): Promise<void> {
  if (tokens <= 0) return;
  await ctx.db
    .insert(usageCounters)
    .values({ key: `chat:${userId}`, day: istDay(ctx.now()), count: 0, tokens })
    .onConflictDoUpdate({
      target: [usageCounters.key, usageCounters.day],
      set: { tokens: sql`${usageCounters.tokens} + ${tokens}` },
    });
}
