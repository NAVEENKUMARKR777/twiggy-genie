import type { ErrorRequestHandler, NextFunction, Request, RequestHandler, Response } from "express";
import { ipKeyGenerator, rateLimit } from "express-rate-limit";
import { ZodError } from "zod";
import type { AppContext } from "../context";
import { authenticateToken, type UserContext } from "../services/users";
import { AppError, isAppError } from "./errors";

declare global {
  namespace Express {
    interface Request {
      /** The signed-in user, set by requireAuth. */
      user?: UserContext;
      /** MCP auth info, forwarded to the MCP handler by the node adapter. */
      auth?: import("@modelcontextprotocol/server").AuthInfo;
    }
  }
}

// ---------------------------------------------------------------- body parsing

const SKIP_BODY = /^(audio|video|image)\/|^multipart\/|^application\/octet-stream/;

async function readBody(req: Request, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === "string" ? Buffer.from(chunk) : (chunk as Buffer);
    size += buf.length;
    if (size > limit)
      throw new AppError("PAYLOAD_TOO_LARGE", `Request body is larger than ${limit} bytes.`, 413);
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

/**
 * Lenient body parser. A body that looks like JSON is parsed as JSON whatever the content type
 * says: `curl -d '{…}'` without a header labels it url-encoded. Real forms are still accepted, an
 * empty body becomes {}, and binary uploads are left alone.
 */
export function parseLooseBody(text: string, contentType: string): unknown {
  const body = text.replace(/^\uFEFF/, "").trim();
  if (!body) return {};
  const looksJson = body.startsWith("{") || body.startsWith("[") || body.startsWith('"');
  if (!looksJson && contentType.includes("application/x-www-form-urlencoded")) {
    return Object.fromEntries(new URLSearchParams(body));
  }
  try {
    return JSON.parse(body);
  } catch {
    throw new AppError("INVALID_JSON", "The request body is not valid JSON.", 400);
  }
}

export function jsonBody(limit = 1_000_000): RequestHandler {
  return async (req, _res, next) => {
    if (req.body !== undefined || req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") {
      return next();
    }
    const type = String(req.headers["content-type"] ?? "").toLowerCase();
    if (SKIP_BODY.test(type)) return next();
    req.body = parseLooseBody((await readBody(req, limit)).toString("utf8"), type);
    next();
  };
}

/** Reads a raw binary body (voice uploads). */
export function rawBody(limit: number): RequestHandler {
  return async (req, _res, next) => {
    if (!Buffer.isBuffer(req.body)) req.body = await readBody(req, limit);
    next();
  };
}

// ---------------------------------------------------------------- rate limits

/** A per-minute limit keyed by the signed-in user when there is one, otherwise by client IP. */
export function perMinuteLimit(
  limit: number,
  message = "Too many requests. Try again in a minute.",
): RequestHandler {
  return rateLimit({
    windowMs: 60_000,
    limit,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    keyGenerator: (req) => (req.user ? `u:${req.user.id}` : `ip:${ipKeyGenerator(req.ip ?? "unknown")}`),
    handler: (_req, res) => {
      res.status(429).json({ error: { code: "RATE_LIMITED", message } });
    },
  });
}

// ---------------------------------------------------------------- auth

export function bearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (typeof header !== "string") return null;
  const match = /^Bearer\s+(\S+)\s*$/i.exec(header.trim());
  return match?.[1] ?? null;
}

/** Requires a valid bearer token (web, MCP or eval) and loads the user. */
export function requireAuth(ctx: AppContext): RequestHandler {
  return async (req, res, next) => {
    const token = bearerToken(req);
    const user = token ? await authenticateToken(ctx.db, token, ctx.now()) : null;
    if (!user) {
      res.set("WWW-Authenticate", 'Bearer realm="twiggy"');
      res.status(401).json({
        error: {
          code: "UNAUTHORIZED",
          message: token
            ? "This token is invalid, expired or revoked."
            : "Sign in first (Authorization: Bearer <token>).",
        },
      });
      return;
    }
    req.user = user;
    next();
  };
}

/** The user requireAuth attached. */
export function currentUser(req: Request): UserContext {
  if (!req.user) throw new AppError("UNAUTHORIZED", "Sign in first.", 401);
  return req.user;
}

// ---------------------------------------------------------------- errors

export function notFoundHandler(): RequestHandler {
  return (req, res) => {
    res
      .status(404)
      .json({ error: { code: "NOT_FOUND", message: `No route for ${req.method} ${req.path}.` } });
  };
}

/** Maps AppError and validation errors to JSON bodies; anything else is a logged 500. */
export function errorHandler(ctx: AppContext): ErrorRequestHandler {
  return (err: unknown, req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) {
      ctx.log.warn({ err, path: req.path }, "error after response started");
      res.end();
      return;
    }
    if (isAppError(err)) {
      res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details } });
      return;
    }
    if (err instanceof ZodError) {
      const issues = err.issues.map((i) => ({ path: i.path.join("."), message: i.message }));
      const summary = issues.map((i) => (i.path ? `${i.path}: ${i.message}` : i.message)).join("; ");
      res.status(400).json({ error: { code: "VALIDATION_ERROR", message: summary, details: { issues } } });
      return;
    }
    const status =
      (err as { status?: number; statusCode?: number })?.status ??
      (err as { statusCode?: number })?.statusCode;
    if (status && status >= 400 && status < 500) {
      res
        .status(status)
        .json({ error: { code: "BAD_REQUEST", message: (err as Error).message || "Bad request." } });
      return;
    }
    ctx.log.error({ err, path: req.path, method: req.method }, "unhandled error");
    res.status(500).json({
      error: { code: "INTERNAL_ERROR", message: "Something went wrong on our side. Please try again." },
    });
  };
}

// ---------------------------------------------------------------- query helpers

/** Turns query-string values into typed-ish values: "true"/"false" → booleans, a,b → arrays for list keys. */
export function queryObject(query: Request["query"], listKeys: string[] = []): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, raw] of Object.entries(query)) {
    const value = Array.isArray(raw) ? raw.map(String) : raw === undefined ? undefined : String(raw);
    if (value === undefined || value === "") continue;
    if (listKeys.includes(key)) {
      const parts = (Array.isArray(value) ? value : [value])
        .flatMap((v) => v.split(","))
        .map((v) => v.trim());
      out[key] = parts.filter(Boolean);
    } else if (value === "true" || value === "false") {
      out[key] = value === "true";
    } else {
      out[key] = Array.isArray(value) ? value[0] : value;
    }
  }
  return out;
}

// ---------------------------------------------------------------- server-sent events

export interface SseStream {
  send(event: string, data: unknown): void;
  readonly closed: boolean;
  close(): void;
  /** Resolves when the client disconnects or close() is called. */
  readonly done: Promise<void>;
  readonly signal: AbortSignal;
}

/** Opens an SSE response with heartbeats; writes stop once the client goes away. */
export function openSse(res: Response, heartbeatMs = 15_000): SseStream {
  res.status(200);
  res.set({
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-store, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  res.flushHeaders();
  res.write(": connected\n\n");

  const controller = new AbortController();
  let closed = false;
  let resolveDone: () => void = () => {};
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve;
  });
  const heartbeat = setInterval(() => {
    if (!closed) res.write(": ping\n\n");
  }, heartbeatMs);
  heartbeat.unref?.();

  const finish = () => {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    controller.abort();
    resolveDone();
  };
  // Only the response's close event: a request stream may close as soon as its body is read.
  res.on("close", finish);

  return {
    send(event, data) {
      if (closed) return;
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    },
    get closed() {
      return closed;
    },
    close() {
      if (closed) return;
      finish();
      res.end();
    },
    done,
    signal: controller.signal,
  };
}
