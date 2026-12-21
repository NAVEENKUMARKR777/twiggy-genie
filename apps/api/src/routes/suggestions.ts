import { Router } from "express";
import type { AppContext } from "../context";
import { currentUser, requireAuth } from "../lib/http";
import { getSuggestions } from "../services/suggestions";

/** Picks for right now (meal time in India, local weather, the user's usual), all safe for the user. */
export function suggestionsRouter(ctx: AppContext): Router {
  const router = Router();
  router.get("/suggestions", requireAuth(ctx), async (req, res) => {
    res.json(await getSuggestions(ctx, currentUser(req)));
  });
  return router;
}
