import { Router } from "express";
import { ipKeyGenerator, rateLimit } from "express-rate-limit";
import type { AppContext } from "../context";
import { seedHistory } from "../db/seed";
import { cleanDisplayText } from "../domain/injection";
import { AppError, conflict, notFound } from "../lib/errors";
import { currentUser, requireAuth } from "../lib/http";
import { loadCatalog } from "../services/catalog";
import { PERSONAS, personaByKey } from "../services/personas";
import {
  assertEmail,
  assertPassword,
  buildProfile,
  createUser,
  findUserByEmail,
  issueToken,
  loadUser,
  type ProfileInput,
  revokeToken,
  toProfileView,
  verifyPassword,
} from "../services/users";

function limiter(perMinute: number) {
  return rateLimit({
    windowMs: 60_000,
    limit: perMinute,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    keyGenerator: (req) => ipKeyGenerator(req.ip ?? "unknown"),
    handler: (_req, res) => {
      res
        .status(429)
        .json({ error: { code: "RATE_LIMITED", message: "Too many attempts. Try again in a minute." } });
    },
  });
}

function asRecord(body: unknown): Record<string, unknown> {
  return body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
}

/** Profile fields accepted from any form or client, including common alternative names. */
export function profileInputFrom(body: Record<string, unknown>): ProfileInput {
  const nested = asRecord(body.profile);
  const src = { ...body, ...nested };
  return {
    name: src.name,
    diet: src.diet,
    allergens: src.allergens ?? src.allergies,
    avoid: src.avoid ?? src.avoid_keywords,
    city: src.city,
    locality: src.locality ?? src.area,
    address: src.address,
    address_line: src.address_line,
    lat: src.lat ?? src.latitude,
    lng: src.lng ?? src.lon ?? src.longitude,
    budget: src.budget ?? src.max_budget,
    default_budget: src.default_budget,
  };
}

async function sessionFor(ctx: AppContext, userId: string) {
  const issued = await issueToken(ctx.db, userId, "web", ctx.now());
  const user = await loadUser(ctx.db, userId);
  if (!user) throw new AppError("INTERNAL_ERROR", "User vanished after sign-in.", 500);
  return { token: issued.token, expires_at: issued.expiresAt.toISOString(), user: toProfileView(user) };
}

export function authRouter(ctx: AppContext): Router {
  const router = Router();
  const strict = limiter(30);

  router.post("/auth/signup", strict, async (req, res) => {
    const body = asRecord(req.body);
    const email = assertEmail(body.email);
    const password = assertPassword(body.password);
    const name = typeof body.name === "string" ? cleanDisplayText(body.name, 60) : "";
    if (!name) throw new AppError("VALIDATION_ERROR", "Tell us your name.", 400);
    if (await findUserByEmail(ctx.db, email)) {
      throw conflict("EMAIL_TAKEN", "An account with this email already exists. Sign in instead.");
    }
    const profile = buildProfile(profileInputFrom(body));
    const userId = await createUser(ctx.db, { name, email, password, profile });
    res.status(201).json(await sessionFor(ctx, userId));
  });

  router.post("/auth/login", strict, async (req, res) => {
    const body = asRecord(req.body);
    const email = typeof body.email === "string" ? body.email : "";
    const password = typeof body.password === "string" ? body.password : "";
    const user = email ? await findUserByEmail(ctx.db, email) : null;
    if (!user || !(await verifyPassword(user.passwordHash, password))) {
      throw new AppError("INVALID_CREDENTIALS", "Wrong email or password.", 401);
    }
    res.json(await sessionFor(ctx, user.id));
  });

  /**
   * One-click demo: a fresh private copy of a demo persona, past orders included, so several
   * people trying the demo at once never share a cart.
   */
  router.post("/auth/demo", strict, async (req, res) => {
    const key = String(asRecord(req.body).persona ?? "veg");
    const persona = personaByKey(key);
    if (!persona) {
      throw notFound("PERSONA_NOT_FOUND", `Unknown demo persona "${key}".`, {
        personas: PERSONAS.map((p) => p.key),
      });
    }
    const userId = await createUser(ctx.db, { name: persona.name, isDemo: true, profile: persona.profile });
    await seedHistory(ctx.db, await loadCatalog(ctx.db), userId, persona, ctx.now());
    res.status(201).json(await sessionFor(ctx, userId));
  });

  router.post("/auth/logout", requireAuth(ctx), async (req, res) => {
    const user = currentUser(req);
    await revokeToken(ctx.db, user.id, user.token.id, ctx.now());
    res.status(204).end();
  });

  router.post("/eval/token", limiter(120), async (req, res) => {
    const body = asRecord(req.body);
    const input = profileInputFrom(body);
    const profile = buildProfile(input);
    const name = typeof input.name === "string" && input.name.trim() ? input.name : "Eval user";
    const userId = await createUser(ctx.db, { name, isEval: true, profile });
    const issued = await issueToken(ctx.db, userId, "eval", ctx.now(), {
      label: "eval",
      ttlDays: ctx.env.EVAL_TOKEN_TTL_DAYS,
    });
    const user = await loadUser(ctx.db, userId);
    const base = ctx.env.PUBLIC_API_URL ?? `${req.protocol}://${req.get("host")}`;
    res.status(200).json({
      token: issued.token,
      token_type: "Bearer",
      expires_at: issued.expiresAt.toISOString(),
      user_id: userId,
      profile: user ? toProfileView(user) : null,
      mcp: { url: `${base.replace(/\/$/, "")}/mcp`, transport: "streamable-http" },
    });
  });

  return router;
}
