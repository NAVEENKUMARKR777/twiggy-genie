import { setTimeout as sleep } from "node:timers/promises";
import type { OrderEvent, OrderView } from "@twiggy/shared";
import { Router } from "express";
import type { AppContext } from "../context";
import { isTerminal } from "../domain/lifecycle";
import { currentUser, openSse, queryObject, requireAuth } from "../lib/http";
import {
  AddToCartInputSchema,
  CancelInputSchema,
  MenuInputSchema,
  PlaceInputSchema,
  PreviewInputSchema,
  SearchInputSchema,
  UpdateCartInputSchema,
} from "../mcp/schemas";
import { getMenu, normalizeSafetyInput, searchRestaurants } from "../services/browse";
import { addToCart, buildCartView, clearCart, updateCartItem } from "../services/cart";
import { cancelOrder, getOrder, listOrders, placeOrder, previewOrder } from "../services/orders";

/** How long one order-tracking stream stays open before the client reconnects. */
const TRACK_STREAM_MS = 240_000;
const TRACK_POLL_MS = 2_000;

/** REST surface used by the web app. Same services, same guardrails as the MCP tools. */
export function commerceRouter(ctx: AppContext): Router {
  const router = Router();
  const auth = requireAuth(ctx);

  router.get("/restaurants", auth, async (req, res) => {
    const input = SearchInputSchema.parse(queryObject(req.query, ["avoid_allergens"]));
    res.json(await searchRestaurants(ctx, currentUser(req), input));
  });

  router.get("/restaurants/:id/menu", auth, async (req, res) => {
    const input = MenuInputSchema.parse({
      ...queryObject(req.query, ["avoid_allergens"]),
      restaurant_id: String(req.params.id),
    });
    res.json(await getMenu(ctx, currentUser(req), input));
  });

  router.get("/cart", auth, async (req, res) => {
    res.json(await buildCartView(ctx, currentUser(req)));
  });

  router.post("/cart/items", auth, async (req, res) => {
    const args = AddToCartInputSchema.parse(req.body);
    const result = await addToCart(ctx, currentUser(req), {
      dish_id: args.dish_id,
      quantity: args.quantity,
      max_total: args.max_total,
      replace_cart: args.replace_cart,
      ...normalizeSafetyInput(args),
    });
    res.status(201).json(result);
  });

  router.patch("/cart/items/:dishId", auth, async (req, res) => {
    const args = UpdateCartInputSchema.parse({ ...(req.body ?? {}), dish_id: String(req.params.dishId) });
    res.json(await updateCartItem(ctx, currentUser(req), args));
  });

  router.delete("/cart/items/:dishId", auth, async (req, res) => {
    res.json(
      await updateCartItem(ctx, currentUser(req), { dish_id: String(req.params.dishId), quantity: 0 }),
    );
  });

  router.delete("/cart", auth, async (req, res) => {
    res.json(await clearCart(ctx, currentUser(req)));
  });

  router.post("/orders/preview", auth, async (req, res) => {
    const args = PreviewInputSchema.parse(req.body ?? {});
    res.json(
      await previewOrder(ctx, currentUser(req), { max_total: args.max_total, ...normalizeSafetyInput(args) }),
    );
  });

  router.post("/orders", auth, async (req, res) => {
    const args = PlaceInputSchema.parse(req.body ?? {});
    res.status(201).json(await placeOrder(ctx, currentUser(req), args, "web"));
  });

  router.get("/orders", auth, async (req, res) => {
    const limit = Math.min(Math.max(Number(req.query.limit) || 20, 1), 50);
    res.json({ orders: await listOrders(ctx, currentUser(req), limit) });
  });

  router.get("/orders/:id", auth, async (req, res) => {
    res.json(await getOrder(ctx, currentUser(req), String(req.params.id)));
  });

  router.post("/orders/:id/cancel", auth, async (req, res) => {
    const args = CancelInputSchema.parse({ ...(req.body ?? {}), order_id: String(req.params.id) });
    res.json(await cancelOrder(ctx, currentUser(req), args.order_id, args.reason));
  });

  /**
   * Live order tracking (G3): pushes each status change as it happens, then closes once the
   * order is delivered or cancelled. Streams are capped so serverless functions recycle; the
   * client reconnects after an `end` event with reason "timeout".
   */
  router.get("/orders/:id/events", auth, async (req, res) => {
    const user = currentUser(req);
    let view: OrderView = await getOrder(ctx, user, String(req.params.id));
    const sse = openSse(res);
    const deadline = Date.now() + TRACK_STREAM_MS;
    let lastKey = "";
    const emit = (event: OrderEvent) => sse.send(event.type, event);

    while (!sse.closed) {
      const key = `${view.status}:${view.eta_remaining_minutes}`;
      if (key !== lastKey) {
        emit({ type: "status", order: view });
        lastKey = key;
      }
      if (isTerminal(view.status)) {
        emit({ type: "end", reason: "terminal" });
        break;
      }
      if (Date.now() >= deadline) {
        emit({ type: "end", reason: "timeout" });
        break;
      }
      try {
        await sleep(TRACK_POLL_MS, undefined, { signal: sse.signal });
      } catch {
        break; // client went away
      }
      view = await getOrder(ctx, user, view.order_id);
    }
    sse.close();
  });

  return router;
}
