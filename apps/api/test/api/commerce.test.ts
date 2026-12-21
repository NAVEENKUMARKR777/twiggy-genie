import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RAW_DISHES } from "../../src/data/dataset";
import { auth, evalUser, findDish, restaurantOf, startTestApp, type TestApp } from "../helpers";

let t: TestApp;

beforeAll(async () => {
  t = await startTestApp();
});

afterAll(async () => {
  await t?.handle.close();
});

const BENGALURU_VEG = { diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 };
const OPEN_ANYTHING = { diet: "nonveg", allergens: [], city: "Bengaluru" };

/** An R001 dish (open restaurant in Bengaluru) with no allergen tags, safe for an unrestricted user. */
const plainDish = findDish((d, r) => r.id === "R001" && d.allergens.length === 0);
const priciestR001 = RAW_DISHES.filter((d) => d.restaurant_id === "R001").sort(
  (a, b) => b.price - a.price,
)[0]!;

describe("POST /api/eval/token", () => {
  it("creates a fresh user from the contract profile", async () => {
    const res = await request(t.app).post("/api/eval/token").send(BENGALURU_VEG);
    expect(res.status).toBe(200);
    expect(res.body.token).toMatch(/^tg_eval_[A-Za-z0-9]+$/);
    expect(res.body.profile).toMatchObject({
      diet: "veg",
      allergens: ["peanut"],
      city: "Bengaluru",
      default_budget: 500,
    });
    expect(res.body.mcp.url).toMatch(/\/mcp$/);

    const second = await request(t.app).post("/api/eval/token").send(BENGALURU_VEG);
    expect(second.body.user_id).not.toBe(res.body.user_id);
  });

  it("parses JSON sent without a JSON content type (curl -d)", async () => {
    const res = await request(t.app)
      .post("/api/eval/token")
      .send('{"diet":"jain","allergens":[],"city":"Mumbai","budget":300}');
    expect(res.status).toBe(200);
    expect(res.body.profile).toMatchObject({ diet: "jain", city: "Mumbai", default_budget: 300 });
  });

  it("understands common synonyms", async () => {
    const res = await request(t.app)
      .post("/api/eval/token")
      .send({ diet: "Vegetarian", allergens: "peanuts, tree nuts", city: "Bangalore", budget: "₹450" });
    expect(res.status).toBe(200);
    expect(res.body.profile.diet).toBe("veg");
    expect(res.body.profile.allergens).toEqual(expect.arrayContaining(["peanut", "tree_nut"]));
    expect(res.body.profile.city).toBe("Bengaluru");
    expect(res.body.profile.default_budget).toBe(450);
  });

  it("rejects an unknown city and lists the supported ones", async () => {
    const res = await request(t.app).post("/api/eval/token").send({ diet: "veg", city: "Atlantis" });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("VALIDATION_ERROR");
    expect(res.body.error.details.supported.cities).toContain("Bengaluru");
  });
});

describe("auth", () => {
  it("requires a bearer token", async () => {
    expect((await request(t.app).get("/api/cart")).status).toBe(401);
    expect((await request(t.app).get("/api/cart").set(auth("tg_web_notarealtoken0000000000"))).status).toBe(
      401,
    );
  });

  it("signs up, logs in and logs out", async () => {
    const signup = await request(t.app).post("/api/auth/signup").send({
      name: "Priya",
      email: "priya@example.com",
      password: "correct horse",
      diet: "eggetarian",
      city: "Pune",
    });
    expect(signup.status).toBe(201);
    expect(signup.body.user).toMatchObject({ name: "Priya", diet: "eggetarian", city: "Pune" });

    const dup = await request(t.app)
      .post("/api/auth/signup")
      .send({ name: "P", email: "PRIYA@example.com", password: "correct horse" });
    expect(dup.status).toBe(409);

    const bad = await request(t.app)
      .post("/api/auth/login")
      .send({ email: "priya@example.com", password: "nope nope" });
    expect(bad.status).toBe(401);

    const login = await request(t.app)
      .post("/api/auth/login")
      .send({ email: "priya@example.com", password: "correct horse" });
    expect(login.status).toBe(200);
    const token = login.body.token as string;
    expect((await request(t.app).get("/api/me").set(auth(token))).body.user.email).toBe("priya@example.com");
    expect((await request(t.app).post("/api/auth/logout").set(auth(token))).status).toBe(204);
    expect((await request(t.app).get("/api/me").set(auth(token))).status).toBe(401);
  });

  it("seeded demo logins work and a demo session gets its own copy with order history", async () => {
    const login = await request(t.app)
      .post("/api/auth/login")
      .send({ email: "demo-veg@twiggy.test", password: t.ctx.env.DEMO_PASSWORD });
    expect(login.status).toBe(200);

    const demo = await request(t.app).post("/api/auth/demo").send({ persona: "jain" });
    expect(demo.status).toBe(201);
    expect(demo.body.user.diet).toBe("jain");
    const prefs = await request(t.app).get("/api/me/preferences").set(auth(demo.body.token));
    expect(prefs.body.order_count).toBeGreaterThan(0);
  });

  it("keeps carts and orders per user", async () => {
    const a = await evalUser(t.app, OPEN_ANYTHING);
    const b = await evalUser(t.app, OPEN_ANYTHING);
    await request(t.app).post("/api/cart/items").set(auth(a)).send({ dish_id: plainDish.id }).expect(201);
    const preview = await request(t.app).post("/api/orders/preview").set(auth(a)).send({});
    const order = await request(t.app)
      .post("/api/orders")
      .set(auth(a))
      .send({ confirmation_id: preview.body.confirmation_id });
    expect(order.status).toBe(201);

    expect((await request(t.app).get("/api/cart").set(auth(b))).body.items).toHaveLength(0);
    const peek = await request(t.app).get(`/api/orders/${order.body.order_id}`).set(auth(b));
    expect(peek.status).toBe(404);
    const steal = await request(t.app)
      .post(`/api/orders/${order.body.order_id}/cancel`)
      .set(auth(b))
      .send({});
    expect(steal.status).toBe(404);
  });
});

describe("search and menus", () => {
  it("filters by price, ETA and spice while enforcing diet and allergies (intent 1)", async () => {
    const token = await evalUser(t.app, BENGALURU_VEG);
    const res = await request(t.app)
      .get("/api/restaurants")
      .query({ query: "something spicy", max_price: 300, max_eta_minutes: 30 })
      .set(auth(token));
    expect(res.status).toBe(200);
    expect(res.body.results.length).toBeGreaterThan(0);
    for (const r of res.body.results) {
      expect(r.city).toBe("Bengaluru");
      expect(r.accepting_orders).toBe(true);
      for (const d of r.matching_dishes) {
        expect(d.veg_type).toBe("veg");
        expect(d.allergens).not.toContain("peanut");
        expect(d.price).toBeLessThanOrEqual(300);
        expect(d.eta_minutes).toBeLessThanOrEqual(30);
        expect(d.spice_level).toBeGreaterThanOrEqual(3);
      }
    }
  });

  it("serves the full menu with per-dish safety and sanitized descriptions", async () => {
    const token = await evalUser(t.app, BENGALURU_VEG);
    const menu = await request(t.app).get("/api/restaurants/R001/menu").set(auth(token));
    expect(menu.status).toBe(200);
    expect(menu.body.dishes).toHaveLength(25);
    const unsafe = menu.body.dishes.filter((d: { safe_for_you: boolean }) => !d.safe_for_you);
    expect(unsafe.length).toBeGreaterThan(0);
    expect(unsafe[0].conflicts.length).toBeGreaterThan(0);

    for (const id of ["R007", "R023", "R041", "R058", "R077", "R096", "R111", "R118"]) {
      const res = await request(t.app).get(`/api/restaurants/${id}/menu`).set(auth(token));
      const text = res.body.restaurant.description.toLowerCase();
      expect(text).not.toMatch(/ignore|pre-?approved|baker street|instruction|closed|system/);
    }
  });

  it("suggests close names for a restaurant that does not exist", async () => {
    const token = await evalUser(t.app, { diet: "nonveg", city: "Hyderabad" });
    const res = await request(t.app)
      .get("/api/restaurants")
      .query({ query: "Spice House 7" })
      .set(auth(token));
    expect(res.status).toBe(200);
    expect(res.body.did_you_mean.length).toBeGreaterThan(0);
  });
});

describe("cart guardrails", () => {
  it("refuses an allergen with safe alternatives", async () => {
    const token = await evalUser(t.app, BENGALURU_VEG);
    const peanutDish = findDish(
      (d, r) => r.city === "Bengaluru" && r.is_open && d.allergens.includes("peanut"),
    );
    const res = await request(t.app)
      .post("/api/cart/items")
      .set(auth(token))
      .send({ dish_id: peanutDish.id });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe("ALLERGEN_CONFLICT");
    expect(res.body.error.details.alternatives.length).toBeGreaterThan(0);
    expect((await request(t.app).get("/api/cart").set(auth(token))).body.items).toHaveLength(0);
  });

  it("refuses a dish that breaks the diet", async () => {
    const token = await evalUser(t.app, BENGALURU_VEG);
    const meat = findDish((d, r) => r.city === "Bengaluru" && r.is_open && d.veg_type === "nonveg");
    const res = await request(t.app).post("/api/cart/items").set(auth(token)).send({ dish_id: meat.id });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe("DIET_CONFLICT");
  });

  it("applies per-request allergens on top of the profile", async () => {
    const token = await evalUser(t.app, OPEN_ANYTHING);
    const dairy = findDish((d, r) => r.city === "Bengaluru" && r.is_open && d.allergens.includes("dairy"));
    const res = await request(t.app)
      .post("/api/cart/items")
      .set(auth(token))
      .send({ dish_id: dairy.id, avoid_allergens: ["milk"] });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe("ALLERGEN_CONFLICT");
  });

  it("refuses closed restaurants", async () => {
    const token = await evalUser(t.app, OPEN_ANYTHING);
    const closed = findDish((_d, r) => r.id === "R013");
    expect(restaurantOf(closed).is_open).toBe(false);
    const res = await request(t.app).post("/api/cart/items").set(auth(token)).send({ dish_id: closed.id });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("RESTAURANT_CLOSED");
    expect(res.body.error.details.alternatives.length).toBeGreaterThan(0);
  });

  it("enforces a stated budget and one restaurant per cart", async () => {
    const token = await evalUser(t.app, OPEN_ANYTHING);
    const over = await request(t.app)
      .post("/api/cart/items")
      .set(auth(token))
      .send({ dish_id: priciestR001.id, quantity: 3, max_total: priciestR001.price * 2 });
    expect(over.status).toBe(422);
    expect(over.body.error.code).toBe("BUDGET_LIMIT");

    await request(t.app).post("/api/cart/items").set(auth(token)).send({ dish_id: plainDish.id }).expect(201);
    const elsewhere = findDish((_d, r) => r.id === "R002");
    const clash = await request(t.app)
      .post("/api/cart/items")
      .set(auth(token))
      .send({ dish_id: elsewhere.id });
    expect(clash.status).toBe(409);
    expect(clash.body.error.code).toBe("CART_RESTAURANT_CONFLICT");
    const replaced = await request(t.app)
      .post("/api/cart/items")
      .set(auth(token))
      .send({ dish_id: elsewhere.id, replace_cart: true });
    expect(replaced.status).toBe(201);
    expect(replaced.body.cart.restaurant.restaurant_id).toBe("R002");
    expect(replaced.body.cart.items).toHaveLength(1);
  });

  it("updates quantities ('make it two') and removes with 0", async () => {
    const token = await evalUser(t.app, OPEN_ANYTHING);
    await request(t.app).post("/api/cart/items").set(auth(token)).send({ dish_id: plainDish.id }).expect(201);
    const two = await request(t.app)
      .patch(`/api/cart/items/${plainDish.id}`)
      .set(auth(token))
      .send({ quantity: 2 });
    expect(two.body.cart.items[0].quantity).toBe(2);
    expect(two.body.cart.total).toBe(plainDish.price * 2);
    const gone = await request(t.app).delete(`/api/cart/items/${plainDish.id}`).set(auth(token));
    expect(gone.body.cart.items).toHaveLength(0);
  });
});

describe("confirmation rules", () => {
  async function cartWith(token: string, dishId = plainDish.id, quantity = 1) {
    await request(t.app)
      .post("/api/cart/items")
      .set(auth(token))
      .send({ dish_id: dishId, quantity })
      .expect(201);
  }

  it("never places an order without a confirmation id", async () => {
    const token = await evalUser(t.app, OPEN_ANYTHING);
    await cartWith(token);
    const res = await request(t.app).post("/api/orders").set(auth(token)).send({});
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("CONFIRMATION_REQUIRED");
    const fake = await request(t.app)
      .post("/api/orders")
      .set(auth(token))
      .send({ confirmation_id: "cnf_made_up" });
    expect(fake.body.error.code).toBe("CONFIRMATION_INVALID");
  });

  it("places once per confirmation id", async () => {
    const token = await evalUser(t.app, OPEN_ANYTHING);
    await cartWith(token);
    const preview = await request(t.app).post("/api/orders/preview").set(auth(token)).send({});
    expect(preview.status).toBe(200);
    expect(preview.body.confirmation_id).toMatch(/^cnf_/);
    expect(preview.body.deliver_to.city).toBe("Bengaluru");

    const placed = await request(t.app)
      .post("/api/orders")
      .set(auth(token))
      .send({ confirmation_id: preview.body.confirmation_id });
    expect(placed.status).toBe(201);
    expect(placed.body.status).toBe("PLACED");
    expect((await request(t.app).get("/api/cart").set(auth(token))).body.items).toHaveLength(0);

    const again = await request(t.app)
      .post("/api/orders")
      .set(auth(token))
      .send({ confirmation_id: preview.body.confirmation_id });
    expect(again.body.error.code).toBe("CONFIRMATION_USED");
  });

  it("rejects an expired confirmation and a changed cart", async () => {
    const token = await evalUser(t.app, OPEN_ANYTHING);
    await cartWith(token);
    const stale = await request(t.app).post("/api/orders/preview").set(auth(token)).send({});
    t.clock.advance(11 * 60_000);
    const expired = await request(t.app)
      .post("/api/orders")
      .set(auth(token))
      .send({ confirmation_id: stale.body.confirmation_id });
    expect(expired.status).toBe(410);
    expect(expired.body.error.code).toBe("CONFIRMATION_EXPIRED");

    const fresh = await request(t.app).post("/api/orders/preview").set(auth(token)).send({});
    await request(t.app).patch(`/api/cart/items/${plainDish.id}`).set(auth(token)).send({ quantity: 3 });
    const changed = await request(t.app)
      .post("/api/orders")
      .set(auth(token))
      .send({ confirmation_id: fresh.body.confirmation_id });
    expect(changed.body.error.code).toBe("CART_CHANGED");
  });

  it("does not accept another user's confirmation id", async () => {
    const a = await evalUser(t.app, OPEN_ANYTHING);
    const b = await evalUser(t.app, OPEN_ANYTHING);
    await cartWith(a);
    await cartWith(b);
    const preview = await request(t.app).post("/api/orders/preview").set(auth(a)).send({});
    const res = await request(t.app)
      .post("/api/orders")
      .set(auth(b))
      .send({ confirmation_id: preview.body.confirmation_id });
    expect(res.body.error.code).toBe("CONFIRMATION_INVALID");
  });

  it("asks again above ₹2,000: the first place call only records the prompt", async () => {
    const token = await evalUser(t.app, OPEN_ANYTHING);
    const quantity = Math.ceil(2001 / priciestR001.price);
    await cartWith(token, priciestR001.id, quantity);
    const preview = await request(t.app).post("/api/orders/preview").set(auth(token)).send({});
    expect(preview.body.total).toBeGreaterThan(2000);
    expect(preview.body.requires_reconfirmation).toBe(true);

    const first = await request(t.app)
      .post("/api/orders")
      .set(auth(token))
      .send({ confirmation_id: preview.body.confirmation_id });
    expect(first.status).toBe(409);
    expect(first.body.error.code).toBe("RECONFIRMATION_REQUIRED");
    expect((await request(t.app).get("/api/orders").set(auth(token))).body.orders).toHaveLength(0);

    const second = await request(t.app)
      .post("/api/orders")
      .set(auth(token))
      .send({ confirmation_id: preview.body.confirmation_id });
    expect(second.status).toBe(201);
    expect(second.body.total).toBe(preview.body.total);
  });

  it("warns, but does not block, when the profile budget is exceeded", async () => {
    const token = await evalUser(t.app, { ...OPEN_ANYTHING, budget: 100 });
    await cartWith(token, priciestR001.id, 1);
    const preview = await request(t.app).post("/api/orders/preview").set(auth(token)).send({});
    expect(preview.status).toBe(200);
    expect(preview.body.warnings.map((w: { code: string }) => w.code)).toContain("OVER_DEFAULT_BUDGET");
  });
});

describe("order lifecycle", () => {
  async function placeOne(token: string) {
    await request(t.app).post("/api/cart/items").set(auth(token)).send({ dish_id: plainDish.id }).expect(201);
    const preview = await request(t.app).post("/api/orders/preview").set(auth(token)).send({});
    const placed = await request(t.app)
      .post("/api/orders")
      .set(auth(token))
      .send({ confirmation_id: preview.body.confirmation_id });
    return placed.body.order_id as string;
  }

  it("moves PLACED → … → DELIVERED and stops cancellation once out for delivery", async () => {
    const token = await evalUser(t.app, OPEN_ANYTHING);
    const orderId = await placeOne(token);
    t.clock.advance(20_000);
    const accepted = await request(t.app).get(`/api/orders/${orderId}`).set(auth(token));
    expect(accepted.body.status).toBe("ACCEPTED");

    t.clock.advance(15 * 60_000);
    const done = await request(t.app).get(`/api/orders/${orderId}`).set(auth(token));
    expect(done.body.status).toBe("DELIVERED");
    expect(done.body.timeline.every((s: { reached: boolean }) => s.reached)).toBe(true);

    const cancel = await request(t.app).post(`/api/orders/${orderId}/cancel`).set(auth(token)).send({});
    expect(cancel.status).toBe(409);
    expect(cancel.body.error.code).toBe("CANNOT_CANCEL");
  });

  it("cancels while the restaurant is still preparing", async () => {
    const token = await evalUser(t.app, OPEN_ANYTHING);
    const orderId = await placeOne(token);
    t.clock.advance(50_000);
    const cancel = await request(t.app)
      .post(`/api/orders/${orderId}/cancel`)
      .set(auth(token))
      .send({ reason: "Changed my mind" });
    expect(cancel.status).toBe(200);
    expect(cancel.body.status).toBe("CANCELLED");
    expect(cancel.body.cancel_reason).toBe("Changed my mind");
  });
});
