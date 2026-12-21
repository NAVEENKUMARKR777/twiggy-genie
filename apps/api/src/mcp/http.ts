import { toNodeHandler } from "@modelcontextprotocol/node";
import { createMcpHandler, type McpHttpHandler } from "@modelcontextprotocol/server";
import cors from "cors";
import { type RequestHandler, Router } from "express";
import { ipKeyGenerator, rateLimit } from "express-rate-limit";
import type { AppContext } from "../context";
import { sha256 } from "../domain/ids";
import { bearerToken } from "../lib/http";
import type { OrderSource } from "../services/orders";
import { authenticateToken, type UserContext } from "../services/users";
import { buildMcpServer, sdkLogger } from "./server";

const MCP_HEADERS = [
  "Mcp-Session-Id",
  "Mcp-Protocol-Version",
  "Mcp-Method",
  "Mcp-Name",
  "WWW-Authenticate",
  "Last-Event-ID",
];

function jsonRpcError(code: number, message: string) {
  return { jsonrpc: "2.0", error: { code, message }, id: null };
}

export interface McpAuthExtra {
  user: UserContext;
  source?: OrderSource;
}

const handlers = new WeakMap<AppContext, McpHttpHandler>();

/**
 * The stateless MCP handler: one fresh server per request, bound to the authenticated user.
 * Shared by the /mcp route and Genie's in-process client.
 */
export function mcpHandlerFor(ctx: AppContext): McpHttpHandler {
  let handler = handlers.get(ctx);
  if (!handler) {
    handler = createTwiggyMcpHandler(ctx);
    handlers.set(ctx, handler);
  }
  return handler;
}

function createTwiggyMcpHandler(ctx: AppContext): McpHttpHandler {
  return createMcpHandler(
    ({ authInfo }) => {
      const extra = authInfo?.extra as McpAuthExtra | undefined;
      if (!extra?.user) throw new Error("MCP request reached the handler without an authenticated user");
      return buildMcpServer(ctx, extra.user, extra.source ?? "mcp");
    },
    {
      onerror: (error) => ctx.log.warn({ err: error }, "mcp request error"),
      logger: sdkLogger(ctx.log),
    },
  );
}

/** Bearer auth for /mcp. A missing or invalid token gets a 401 with a WWW-Authenticate challenge. */
function mcpAuth(ctx: AppContext): RequestHandler {
  return async (req, res, next) => {
    const token = bearerToken(req);
    const user = token ? await authenticateToken(ctx.db, token, ctx.now()) : null;
    if (!token || !user) {
      const description = token
        ? "The token is invalid, expired or revoked"
        : "Send Authorization: Bearer <token>. Get a token from POST /api/eval/token or the Twiggy profile page";
      res.set(
        "WWW-Authenticate",
        `Bearer realm="twiggy", error="invalid_token", error_description="${description}"`,
      );
      res.status(401).json(jsonRpcError(-32001, `Unauthorized. ${description}.`));
      return;
    }
    req.auth = {
      token,
      clientId: user.token.kind === "eval" ? "eval" : user.id,
      scopes: ["orders"],
      extra: { user, source: "mcp" } satisfies McpAuthExtra,
    };
    next();
  };
}

/** Mounts POST /mcp (Streamable HTTP). GET and DELETE answer 405: the endpoint keeps no sessions. */
export function mcpRouter(ctx: AppContext): Router {
  const node = toNodeHandler(mcpHandlerFor(ctx), {
    onerror: (error) => ctx.log.error({ err: error }, "mcp adapter error"),
  });
  const router = Router();

  // Any origin: auth is a bearer header, never cookies, so browser clients like the MCP Inspector work.
  router.use(cors({ origin: "*", exposedHeaders: MCP_HEADERS, maxAge: 600 }));

  const limiter = rateLimit({
    windowMs: 60_000,
    limit: 600,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    keyGenerator: (req) => {
      const token = bearerToken(req);
      return token ? `t:${sha256(token).slice(0, 32)}` : `ip:${ipKeyGenerator(req.ip ?? "unknown")}`;
    },
    handler: (_req, res) => {
      res.status(429).json(jsonRpcError(-32000, "Too many requests. Slow down and retry shortly."));
    },
  });

  router.post("/", limiter, mcpAuth(ctx), async (req, res) => {
    // A platform may already have parsed the body; otherwise the adapter reads the stream itself.
    await node(req as never, res as never, req.body);
  });

  router.all("/", (_req, res) => {
    res.set("Allow", "POST, OPTIONS");
    res
      .status(405)
      .json(jsonRpcError(-32000, "Method not allowed. This MCP endpoint is stateless: use POST."));
  });

  return router;
}
