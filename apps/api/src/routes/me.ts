import { Router } from "express";
import type { AppContext } from "../context";
import { cleanDisplayText } from "../domain/injection";
import { AppError, notFound } from "../lib/errors";
import { currentUser, requireAuth } from "../lib/http";
import { preferenceSummary } from "../services/memory";
import {
  buildProfile,
  issueToken,
  listTokens,
  loadUser,
  revokeToken,
  toProfileView,
  updateProfile,
} from "../services/users";
import { profileInputFrom } from "./auth";

const MAX_ACTIVE_MCP_TOKENS = 10;

export function meRouter(ctx: AppContext): Router {
  const router = Router();
  const auth = requireAuth(ctx);

  router.get("/me", auth, (req, res) => {
    res.json({ user: toProfileView(currentUser(req)) });
  });

  router.patch("/me", auth, async (req, res) => {
    const user = currentUser(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const profile = buildProfile(profileInputFrom(body), user.profile);
    const name =
      typeof body.name === "string" && body.name.trim() ? cleanDisplayText(body.name, 60) : undefined;
    await updateProfile(ctx.db, user.id, profile, name);
    const updated = await loadUser(ctx.db, user.id);
    res.json({ user: updated ? toProfileView(updated) : null });
  });

  router.get("/me/preferences", auth, async (req, res) => {
    res.json(await preferenceSummary(ctx, currentUser(req)));
  });

  // Personal access tokens for connecting an AI assistant over MCP.
  router.get("/me/tokens", auth, async (req, res) => {
    const tokens = await listTokens(ctx.db, currentUser(req).id, "mcp");
    res.json({ tokens });
  });

  router.post("/me/tokens", auth, async (req, res) => {
    const user = currentUser(req);
    const now = ctx.now();
    const active = (await listTokens(ctx.db, user.id, "mcp")).filter(
      (t) => !t.revoked_at && t.expires_at.getTime() > now.getTime(),
    );
    if (active.length >= MAX_ACTIVE_MCP_TOKENS) {
      throw new AppError(
        "TOKEN_LIMIT",
        `At most ${MAX_ACTIVE_MCP_TOKENS} active tokens. Revoke one first.`,
        409,
      );
    }
    const label =
      typeof req.body?.label === "string" && req.body.label.trim() ? req.body.label : "AI assistant";
    const issued = await issueToken(ctx.db, user.id, "mcp", now, { label });
    res
      .status(201)
      .json({ id: issued.id, token: issued.token, label, expires_at: issued.expiresAt.toISOString() });
  });

  router.delete("/me/tokens/:id", auth, async (req, res) => {
    const id = String(req.params.id);
    if (!/^[0-9a-f-]{36}$/i.test(id) || !(await revokeToken(ctx.db, currentUser(req).id, id, ctx.now()))) {
      throw notFound("TOKEN_NOT_FOUND", "No active token with that id.");
    }
    res.status(204).end();
  });

  return router;
}
