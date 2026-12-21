import { eq } from "drizzle-orm";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RAW_DISHES, RAW_RESTAURANTS } from "../../src/data/dataset";
import { orders } from "../../src/db/schema";
import type { SpeechProvider } from "../../src/services/voice";
import { auth, evalUser, findDish, startTestApp, type TestApp } from "../helpers";

let t: TestApp;
const spoken: string[] = [];
const fakeSpeech: SpeechProvider = {
  transcribe: async () => ({ text: "हाँ, ऑर्डर कर दो" }),
  speak: async (text) => {
    spoken.push(text);
    return { audio: Buffer.from("RIFF fake wav"), contentType: "audio/wav" };
  },
};

beforeAll(async () => {
  t = await startTestApp({ overrides: { speech: fakeSpeech } });
});

afterAll(async () => {
  await t?.handle.close();
});

const HOST = { diet: "nonveg", allergens: [], city: "Bengaluru" };
const nonVeg = findDish((d, r) => r.id === "R001" && d.veg_type === "nonveg");
const vegPeanut = findDish(
  (d, r) => r.id === "R001" && d.veg_type === "veg" && d.allergens.includes("peanut"),
);
const vegSafe = findDish(
  (d, r) => r.id === "R001" && d.veg_type === "veg" && !d.allergens.includes("peanut"),
);
const otherRestaurantDish = findDish((d, r) => r.id === "R002" && d.allergens.length === 0);
const participantHeader = (p: { participant_id: string; secret: string }) => ({
  "X-Group-Participant": `${p.participant_id}.${p.secret}`,
});

async function startGroup(token: string, restaurant = "R001") {
  const res = await request(t.app).post("/api/groups").set(auth(token)).send({ restaurant_id: restaurant });
  expect(res.status).toBe(201);
  return res.body as { group: { code: string }; participant: { participant_id: string; secret: string } };
}

async function join(code: string, body: Record<string, unknown>) {
  const res = await request(t.app).post(`/api/groups/${code}/join`).send(body);
  expect(res.status).toBe(201);
  return res.body.participant as { participant_id: string; secret: string; name: string };
}

describe("group orders", () => {
  it("checks each friend's dishes against that friend's diet and allergies, then checks out", async () => {
    const host = await evalUser(t.app, HOST);
    const { group, participant: hostP } = await startGroup(host);
    expect(group.code).toMatch(/^[A-Z0-9]{6}$/);

    const view = await request(t.app).get(`/api/groups/${group.code.toLowerCase()}`);
    expect(view.status).toBe(200);
    expect(view.body.group).toMatchObject({
      status: "OPEN",
      share_path: `/group/${group.code}`,
      restaurant: { restaurant_id: "R001" },
    });
    expect(view.body.group.participants).toHaveLength(1);

    const asha = await join(group.code, { name: "Asha <b>", diet: "vegetarian", allergens: "peanuts" });
    expect(asha.name).toBe("Asha");

    const menu = await request(t.app).get(`/api/groups/${group.code}/menu`).set(participantHeader(asha));
    const flags = new Map(
      menu.body.dishes.map((d: { dish_id: string; safe_for_you: boolean }) => [d.dish_id, d.safe_for_you]),
    );
    expect(flags.get(nonVeg.id)).toBe(false);
    expect(flags.get(vegPeanut.id)).toBe(false);
    expect(flags.get(vegSafe.id)).toBe(true);

    const put = (p: { participant_id: string; secret: string }, dishId: string, quantity: number) =>
      request(t.app)
        .put(`/api/groups/${group.code}/items/${dishId}`)
        .set(participantHeader(p))
        .send({ quantity });

    const meat = await put(asha, nonVeg.id, 1);
    expect(meat.status).toBe(422);
    expect(meat.body.error.code).toBe("DIET_CONFLICT");
    const peanut = await put(asha, vegPeanut.id, 1);
    expect(peanut.status).toBe(422);
    expect(peanut.body.error.code).toBe("ALLERGEN_CONFLICT");
    expect(peanut.body.error.message).toContain("Asha");
    expect(peanut.body.error.details.alternatives.length).toBeGreaterThan(0);

    const ok = await put(asha, vegSafe.id, 2);
    expect(ok.status).toBe(200);
    expect(ok.body.group.items).toEqual([
      expect.objectContaining({
        dish_id: vegSafe.id,
        quantity: 2,
        added_by: "Asha",
        participant_id: asha.participant_id,
      }),
    ]);

    // The host (non-veg, no allergies) may add what Asha may not.
    expect((await put(hostP, nonVeg.id, 1)).status).toBe(200);

    expect((await put(asha, otherRestaurantDish.id, 1)).body.error.code).toBe("DISH_NOT_IN_RESTAURANT");
    const noAuth = await request(t.app)
      .put(`/api/groups/${group.code}/items/${vegSafe.id}`)
      .send({ quantity: 1 });
    expect(noAuth.status).toBe(401);
    const forged = await put({ participant_id: asha.participant_id, secret: "wrong" }, vegSafe.id, 1);
    expect(forged.status).toBe(401);

    // Only the host can check out; other users see the same answer as for an unknown code.
    const stranger = await evalUser(t.app, HOST);
    const steal = await request(t.app)
      .post(`/api/groups/${group.code}/checkout`)
      .set(auth(stranger))
      .send({});
    expect(steal.status).toBe(404);

    const checkout = await request(t.app).post(`/api/groups/${group.code}/checkout`).set(auth(host)).send({});
    expect(checkout.status).toBe(200);
    expect(checkout.body.replaced_cart).toBe(false);
    expect(checkout.body.cart.total).toBe(vegSafe.price * 2 + nonVeg.price);
    expect(checkout.body.cart.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ dish_id: vegSafe.id, added_by: "Asha" }),
        expect.objectContaining({ dish_id: nonVeg.id, added_by: null }),
      ]),
    );
    expect(checkout.body.cart.warnings).toEqual([]);

    const closed = await put(asha, vegSafe.id, 3);
    expect(closed.status).toBe(409);
    expect(closed.body.error.code).toBe("GROUP_CLOSED");
    expect((await request(t.app).get(`/api/groups/${group.code}`)).body.group.status).toBe("CHECKED_OUT");

    // The host can still change a guest's line; it stays attributed to the guest.
    const more = await request(t.app)
      .patch(`/api/cart/items/${vegSafe.id}`)
      .set(auth(host))
      .send({ quantity: 3 });
    expect(more.status).toBe(200);
    expect(more.body.line).toMatchObject({ quantity: 3, added_by: "Asha" });

    const preview = await request(t.app).post("/api/orders/preview").set(auth(host)).send({});
    expect(preview.status).toBe(200);
    const placed = await request(t.app)
      .post("/api/orders")
      .set(auth(host))
      .send({ confirmation_id: preview.body.confirmation_id });
    expect(placed.status).toBe(201);
    const [row] = await t.ctx.db.select().from(orders).where(eq(orders.id, placed.body.order_id));
    expect(row?.groupCode).toBe(group.code);
  });

  it("asks before replacing a cart from another restaurant", async () => {
    const host = await evalUser(t.app, HOST);
    await request(t.app).post("/api/cart/items").set(auth(host)).send({ dish_id: otherRestaurantDish.id });
    const { group, participant } = await startGroup(host);
    await request(t.app)
      .put(`/api/groups/${group.code}/items/${vegSafe.id}`)
      .set(participantHeader(participant))
      .send({ quantity: 1 });

    const conflict = await request(t.app).post(`/api/groups/${group.code}/checkout`).set(auth(host)).send({});
    expect(conflict.status).toBe(409);
    expect(conflict.body.error.code).toBe("CART_RESTAURANT_CONFLICT");

    const replaced = await request(t.app)
      .post(`/api/groups/${group.code}/checkout`)
      .set(auth(host))
      .send({ replace_cart: true });
    expect(replaced.status).toBe(200);
    expect(replaced.body.replaced_cart).toBe(true);
    expect(replaced.body.cart.items.map((i: { dish_id: string }) => i.dish_id)).toEqual([vegSafe.id]);
  });

  it("refuses closed restaurants, empty checkouts and expired links", async () => {
    const host = await evalUser(t.app, HOST);
    const closedRestaurant = RAW_RESTAURANTS.find((r) => !r.is_open)!;
    const closed = await request(t.app)
      .post("/api/groups")
      .set(auth(host))
      .send({ restaurant_id: closedRestaurant.id });
    expect(closed.status).toBe(409);
    expect(closed.body.error.code).toBe("RESTAURANT_CLOSED");

    const { group } = await startGroup(host);
    const empty = await request(t.app).post(`/api/groups/${group.code}/checkout`).set(auth(host)).send({});
    expect(empty.body.error.code).toBe("GROUP_EMPTY");

    const current = await request(t.app).get("/api/groups/current").set(auth(host));
    expect(current.body.group.code).toBe(group.code);

    t.clock.advance(3 * 60 * 60 * 1000 + 1000);
    expect((await request(t.app).get(`/api/groups/${group.code}`)).body.group.status).toBe("EXPIRED");
    const late = await request(t.app).post(`/api/groups/${group.code}/join`).send({ name: "Ravi" });
    expect(late.status).toBe(409);
    expect(late.body.error.code).toBe("GROUP_CLOSED");
    expect((await request(t.app).get("/api/groups/current").set(auth(host))).body.group).toBeNull();
    expect((await request(t.app).get("/api/groups/NOPE42")).status).toBe(404);
  });

  it("lets the host's browser take over the host seat and streams the final state", async () => {
    const host = await evalUser(t.app, HOST);
    const { group, participant } = await startGroup(host);
    const fresh = await request(t.app).post(`/api/groups/${group.code}/host`).set(auth(host)).send({});
    expect(fresh.status).toBe(200);
    expect(fresh.body.participant.participant_id).toBe(participant.participant_id);
    const old = await request(t.app)
      .put(`/api/groups/${group.code}/items/${vegSafe.id}`)
      .set(participantHeader(participant))
      .send({ quantity: 1 });
    expect(old.status).toBe(401);

    const cancelled = await request(t.app).delete(`/api/groups/${group.code}`).set(auth(host));
    expect(cancelled.body.group.status).toBe("CANCELLED");
    const events = await request(t.app).get(`/api/groups/${group.code}/events`);
    expect(events.headers["content-type"]).toContain("text/event-stream");
    expect(events.text).toContain("event: group");
    expect(events.text).toContain('"status":"CANCELLED"');
    expect(events.text).toContain("event: end");
  });
});

describe("suggestions", () => {
  it("only suggests safe dishes from open restaurants in the user's city", async () => {
    const token = await evalUser(t.app, {
      diet: "veg",
      allergens: ["peanut", "dairy"],
      city: "Mumbai",
      budget: 400,
    });
    const res = await request(t.app).get("/api/suggestions").set(auth(token));
    expect(res.status).toBe(200);
    expect(res.body.slot).toBeTruthy();
    expect(res.body.suggestions.length).toBeGreaterThan(0);
    const byId = new Map(RAW_DISHES.map((d) => [d.id, d]));
    const restaurants = new Map(RAW_RESTAURANTS.map((r) => [r.id, r]));
    for (const s of res.body.suggestions.filter((x: { dish?: unknown }) => x.dish)) {
      const dish = byId.get(s.dish.dish_id)!;
      const restaurant = restaurants.get(dish.restaurant_id)!;
      expect(dish.veg_type).toBe("veg");
      expect(dish.allergens).not.toContain("peanut");
      expect(dish.allergens).not.toContain("dairy");
      expect(dish.price).toBeLessThanOrEqual(400);
      expect(restaurant.city).toBe("Mumbai");
      expect(restaurant.is_open).toBe(true);
    }
  });
});

describe("voice", () => {
  it("transcribes speech and romanizes Hindi for the rule-based parts", async () => {
    const token = await evalUser(t.app, HOST);
    const res = await request(t.app)
      .post("/api/voice/transcribe")
      .set(auth(token))
      .set("Content-Type", "audio/webm;codecs=opus")
      .send(Buffer.alloc(2048, 1));
    expect(res.status).toBe(200);
    expect(res.body.text).toBe("haan, order kar do");

    const empty = await request(t.app)
      .post("/api/voice/transcribe")
      .set(auth(token))
      .set("Content-Type", "audio/webm")
      .send(Buffer.alloc(10));
    expect(empty.body.error.code).toBe("AUDIO_EMPTY");
  });

  it("speaks replies and needs a signed-in user", async () => {
    const token = await evalUser(t.app, HOST);
    const res = await request(t.app)
      .post("/api/voice/speak")
      .set(auth(token))
      .send({ text: "Your order is placed." });
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toContain("audio/wav");
    expect(spoken).toContain("Your order is placed.");
    expect((await request(t.app).post("/api/voice/speak").send({ text: "hi" })).status).toBe(401);
  });

  it("reports when server speech is not configured", async () => {
    const plain = await startTestApp();
    try {
      const token = await evalUser(plain.app, HOST);
      const res = await request(plain.app).post("/api/voice/speak").set(auth(token)).send({ text: "hello" });
      expect(res.status).toBe(503);
      expect(res.body.error.code).toBe("VOICE_UNAVAILABLE");
    } finally {
      await plain.handle.close();
    }
  });
});
