import {
  ALLERGEN_LABELS,
  ALLERGENS,
  CITIES,
  CUISINES,
  DIET_LABELS,
  DIETS,
  HIGH_VALUE_THRESHOLD,
  LOCALITIES,
} from "@twiggy/shared";
import { sql } from "drizzle-orm";
import { Router } from "express";
import type { AppContext } from "../context";
import { REQUIRED_TOOLS } from "../mcp/tools";
import { PERSONAS } from "../services/personas";

export function systemRouter(ctx: AppContext): Router {
  const router = Router();

  router.get("/", (_req, res) => {
    res.json({
      name: "Twiggy Commerce API",
      mcp: {
        endpoint: "/mcp",
        transport: "streamable-http",
        auth: "Authorization: Bearer <token>",
        tools: REQUIRED_TOOLS,
      },
      get_a_test_token:
        'POST /api/eval/token {"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}',
      health: "/health",
    });
  });

  router.get("/health", async (_req, res) => {
    const started = Date.now();
    try {
      await ctx.db.execute(sql`select 1`);
      res.json({
        ok: true,
        db: ctx.dbKind,
        db_ms: Date.now() - started,
        llm: Boolean(ctx.llm),
        time: ctx.now().toISOString(),
      });
    } catch (err) {
      ctx.log.error({ err }, "health check failed");
      res.status(503).json({ ok: false, db: ctx.dbKind });
    }
  });

  /** Static options the web app needs for its forms. */
  router.get("/api/meta", (_req, res) => {
    res.json({
      cities: CITIES,
      localities: LOCALITIES,
      cuisines: CUISINES,
      diets: DIETS.map((d) => ({ value: d, label: DIET_LABELS[d] })),
      allergens: ALLERGENS.map((a) => ({ value: a, label: ALLERGEN_LABELS[a] })),
      high_value_threshold: HIGH_VALUE_THRESHOLD,
      demo_personas: PERSONAS.map((p) => ({
        key: p.key,
        name: p.name,
        email: p.email,
        blurb: p.blurb,
        diet: p.profile.diet,
        allergens: p.profile.allergens,
        city: p.profile.city,
        locality: p.profile.locality,
        default_budget: p.profile.defaultBudget,
      })),
      voice: { transcription: Boolean(ctx.speech), speech: Boolean(ctx.speech) },
      llm: Boolean(ctx.llm),
    });
  });

  return router;
}
