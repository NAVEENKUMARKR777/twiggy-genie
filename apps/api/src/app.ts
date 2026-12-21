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
import { groupsRouter } from "./routes/groups";
import { meRouter } from "./routes/me";
import { suggestionsRouter } from "./routes/suggestions";
import { systemRouter } from "./routes/system";
import { voiceRouter } from "./routes/voice";

/** Builds the Express app: REST under /api, the MCP endpoint at /mcp, health at /health. */
export function createApp(ctx: AppContext): Express {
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
  app.use("/api", groupsRouter(ctx));
  app.use("/api", suggestionsRouter(ctx));
  app.use("/api", voiceRouter(ctx));

  app.use(notFoundHandler());
  app.use(errorHandler(ctx));
  return app;
}
