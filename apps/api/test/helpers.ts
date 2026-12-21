import type { Express } from "express";
import { pino } from "pino";
import request from "supertest";
import { type ApiExtension, createApp } from "../src/app";
import { createRuntime, type Runtime } from "../src/bootstrap";
import { loadEnv } from "../src/config/env";
import type { AppContext } from "../src/context";
import { RAW_DISHES, RAW_RESTAURANTS, type RawDish, type RawRestaurant } from "../src/data/dataset";

export interface TestClock {
  now(): Date;
  advance(ms: number): void;
}

export function testClock(start = new Date("2026-12-22T07:30:00Z")): TestClock {
  let t = start.getTime();
  return {
    now: () => new Date(t),
    advance: (ms) => {
      t += ms;
    },
  };
}

export interface TestApp extends Runtime {
  app: Express;
  clock: TestClock;
}

/** A full app on an in-memory database (migrated and seeded), with a controllable clock. */
export async function startTestApp(
  opts: { overrides?: Partial<AppContext>; extensions?: ApiExtension[]; clock?: TestClock } = {},
): Promise<TestApp> {
  const clock = opts.clock ?? testClock();
  const env = loadEnv({ NODE_ENV: "test", DATABASE_URL: "pglite:memory", LOG_LEVEL: "silent" });
  const runtime = await createRuntime(env, {
    log: pino({ level: "silent" }),
    now: () => clock.now(),
    llm: null,
    speech: null,
    ...opts.overrides,
  });
  return { ...runtime, app: createApp(runtime.ctx, opts.extensions ?? []), clock };
}

/** Creates a test user through the public eval endpoint and returns its bearer token. */
export async function evalUser(app: Express, profile: Record<string, unknown>): Promise<string> {
  const res = await request(app).post("/api/eval/token").send(profile);
  if (res.status !== 200) throw new Error(`eval token failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.token as string;
}

const restaurantById = new Map(RAW_RESTAURANTS.map((r) => [r.id, r]));

/** First dataset dish matching the predicate (with its restaurant). */
export function findDish(pred: (d: RawDish, r: RawRestaurant) => boolean): RawDish {
  const dish = RAW_DISHES.find((d) => pred(d, restaurantById.get(d.restaurant_id)!));
  if (!dish) throw new Error("no dataset dish matches the test predicate");
  return dish;
}

export function restaurantOf(dish: RawDish): RawRestaurant {
  return restaurantById.get(dish.restaurant_id)!;
}

export const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
