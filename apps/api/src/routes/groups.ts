import { setTimeout as sleep } from "node:timers/promises";
import type { GroupOrderView } from "@twiggy/shared";
import { Router } from "express";
import { z } from "zod";
import type { AppContext } from "../context";
import { currentUser, openSse, perMinuteLimit, requireAuth } from "../lib/http";
import {
  authenticateParticipant,
  cancelGroup,
  checkoutGroup,
  groupMenu,
  groupView,
  hostCredentials,
  joinGroup,
  MAX_GROUP_LINE,
  openGroupOf,
  setGroupItem,
  startGroup,
} from "../services/groups";

const StartInput = z.object({ restaurant_id: z.string().trim().min(1).max(80) });
const ItemInput = z.object({ quantity: z.coerce.number().int().min(0).max(MAX_GROUP_LINE) });
const CheckoutInput = z.object({ replace_cart: z.boolean().optional() });

/** How long one live group stream stays open before the browser reconnects. */
const GROUP_STREAM_MS = 240_000;
const GROUP_POLL_MS = 2_000;

/**
 * Group orders: the host starts one from a restaurant and shares the link; friends join with their
 * own diet and allergies (no account needed) and add dishes that are checked against those.
 */
export function groupsRouter(ctx: AppContext): Router {
  const router = Router();
  const auth = requireAuth(ctx);
  const reads = perMinuteLimit(240);
  const writes = perMinuteLimit(60);
  const participantOf = (req: { get(name: string): string | undefined }, code: string) =>
    authenticateParticipant(ctx, code, req.get("x-group-participant"));

  router.post("/groups", auth, writes, async (req, res) => {
    const body = StartInput.parse(req.body ?? {});
    res.status(201).json(await startGroup(ctx, currentUser(req), body.restaurant_id));
  });

  /** The signed-in user's open group, so the host's tab can find it again. */
  router.get("/groups/current", auth, async (req, res) => {
    res.json({ group: await openGroupOf(ctx, currentUser(req)) });
  });

  router.get("/groups/:code", reads, async (req, res) => {
    res.json({ group: await groupView(ctx, String(req.params.code)) });
  });

  router.get("/groups/:code/menu", reads, async (req, res) => {
    const code = String(req.params.code);
    const participant = req.get("x-group-participant") ? await participantOf(req, code) : null;
    res.json(await groupMenu(ctx, code, participant));
  });

  /** The host's own participant credentials for this browser. */
  router.post("/groups/:code/host", auth, writes, async (req, res) => {
    res.json(await hostCredentials(ctx, currentUser(req), String(req.params.code)));
  });

  router.post("/groups/:code/join", writes, async (req, res) => {
    res.status(201).json(await joinGroup(ctx, String(req.params.code), req.body ?? {}));
  });

  router.put("/groups/:code/items/:dishId", writes, async (req, res) => {
    const code = String(req.params.code);
    const participant = await participantOf(req, code);
    const { quantity } = ItemInput.parse(req.body ?? {});
    res.json({ group: await setGroupItem(ctx, code, participant, String(req.params.dishId), quantity) });
  });

  router.post("/groups/:code/checkout", auth, writes, async (req, res) => {
    const body = CheckoutInput.parse(req.body ?? {});
    res.json(await checkoutGroup(ctx, currentUser(req), String(req.params.code), body));
  });

  router.delete("/groups/:code", auth, writes, async (req, res) => {
    res.json({ group: await cancelGroup(ctx, currentUser(req), String(req.params.code)) });
  });

  /** Live updates for everyone on the group page: a `group` event whenever anything changes. */
  router.get("/groups/:code/events", reads, async (req, res) => {
    let view: GroupOrderView = await groupView(ctx, String(req.params.code));
    const sse = openSse(res);
    const deadline = Date.now() + GROUP_STREAM_MS;
    let last = "";
    while (!sse.closed) {
      const key = JSON.stringify(view);
      if (key !== last) {
        sse.send("group", { type: "group", group: view });
        last = key;
      }
      if (view.status !== "OPEN") {
        sse.send("end", { type: "end", reason: "closed" });
        break;
      }
      if (Date.now() >= deadline) {
        sse.send("end", { type: "end", reason: "timeout" });
        break;
      }
      try {
        await sleep(GROUP_POLL_MS, undefined, { signal: sse.signal });
      } catch {
        break; // the browser went away
      }
      view = await groupView(ctx, view.code);
    }
    sse.close();
  });

  return router;
}
