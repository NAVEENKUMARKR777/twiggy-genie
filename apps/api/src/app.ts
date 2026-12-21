import cors from "cors";
import express, { type Express } from "express";
import helmet from "helmet";
import { pinoHttp } from "pino-http";
import type { AppContext } from "./context";
import { errorHandler, jsonBody, notFoundHandler } from "./lib/http";
import { mcpRouter } from "./mcp/http";
import { authRouter } from "./routes/auth";
import { chatRouter } from "./routes/chat";
import { commerceRouter } from "./routes/commerce";
import { meRouter } from "./routes/me";
import { systemRouter } from "./routes/system";

export type ApiExtension = (app: Express, ctx: AppContext) => void;

/**
 * Builds the Express app. `extensions` mount extra /api routers (chat, voice, groups,
 * suggestions) before the 404 handler.
 */
export function createApp(ctx: AppContext, extensions: ApiExtension[] = []): Express {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1);
  app.set("etag", false);

  app.use(helmet({ crossOriginResourcePolicy: { policy: "cross-origin" } }));
  app.use(
    pinoHttp({
      logger: ctx.log,
      redact: ["req.headers.authorization", "req.headers.cookie", 'res.headers["set-cookie"]'],
      autoLogging: { ignore: (req) => req.url === "/health" },
      customLogLevel: (_req, res, err) =>
        err || res.statusCode >= 500 ? "error" : res.statusCode >= 400 ? "warn" : "info",
    }),
  );
  app.use((_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });

  // MCP reads its own body stream, so it is mounted before the JSON parser.
  app.use("/mcp", mcpRouter(ctx));

  // Tokens travel in the Authorization header, never in cookies, so any origin may call the API.
  app.use(
    cors({
      origin: "*",
      exposedHeaders: ["Retry-After", "RateLimit", "RateLimit-Policy"],
      maxAge: 600,
    }),
  );
  app.use(jsonBody());

  app.use(systemRouter(ctx));
  app.use("/api", authRouter(ctx));
  app.use("/api", meRouter(ctx));
  app.use("/api", commerceRouter(ctx));
  app.use("/api", chatRouter(ctx));
  for (const extend of extensions) extend(app, ctx);

  app.use(notFoundHandler());
  app.use(errorHandler(ctx));
  return app;
}
