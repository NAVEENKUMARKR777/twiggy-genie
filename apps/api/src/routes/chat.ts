import type { ConversationSummary, StoredChatMessage } from "@twiggy/shared";
import { and, asc, desc, eq } from "drizzle-orm";
import { Router } from "express";
import { ipKeyGenerator, rateLimit } from "express-rate-limit";
import { z } from "zod";
import { runTurn } from "../agent/runtime";
import { readState } from "../agent/state";
import type { AppContext } from "../context";
import { conversations, messages } from "../db/schema";
import { isAppError, notFound } from "../lib/errors";
import { currentUser, openSse, requireAuth } from "../lib/http";

const ChatInput = z.object({
  conversation_id: z.string().max(64).nullish(),
  message: z.string().trim().min(1, "Type a message.").max(1000, "Keep messages under 1,000 characters."),
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function chatRouter(ctx: AppContext): Router {
  const router = Router();
  const auth = requireAuth(ctx);
  const perUser = rateLimit({
    windowMs: 60_000,
    limit: 20,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    keyGenerator: (req) => (req.user ? `u:${req.user.id}` : `ip:${ipKeyGenerator(req.ip ?? "unknown")}`),
    handler: (_req, res) => {
      res.status(429).json({
        error: { code: "RATE_LIMITED", message: "Slow down a little: too many messages this minute." },
      });
    },
  });

  /** One Genie turn, streamed as server-sent events (see ChatEvent). */
  router.post("/chat", auth, perUser, async (req, res) => {
    const body = ChatInput.parse(req.body ?? {});
    const user = currentUser(req);
    const sse = openSse(res);
    try {
      await runTurn(
        ctx,
        user,
        { conversationId: body.conversation_id, message: body.message, signal: sse.signal },
        (event) => sse.send(event.type, event),
      );
    } catch (error) {
      if (!isAppError(error)) ctx.log.error({ err: error }, "chat turn failed");
      const code = isAppError(error) ? error.code : "INTERNAL_ERROR";
      const message = isAppError(error) ? error.message : "Something went wrong. Please try again.";
      sse.send("error", { type: "error", code, message });
    }
    sse.close();
  });

  router.get("/conversations", auth, async (req, res) => {
    const rows = await ctx.db
      .select({ id: conversations.id, title: conversations.title, updatedAt: conversations.updatedAt })
      .from(conversations)
      .where(eq(conversations.userId, currentUser(req).id))
      .orderBy(desc(conversations.updatedAt))
      .limit(30);
    const list: ConversationSummary[] = rows.map((r) => ({
      id: r.id,
      title: r.title,
      updated_at: r.updatedAt.toISOString(),
    }));
    res.json({ conversations: list });
  });

  router.get("/conversations/:id", auth, async (req, res) => {
    const id = String(req.params.id);
    const [conversation] = UUID.test(id)
      ? await ctx.db
          .select()
          .from(conversations)
          .where(and(eq(conversations.id, id), eq(conversations.userId, currentUser(req).id)))
          .limit(1)
      : [];
    if (!conversation) throw notFound("CONVERSATION_NOT_FOUND", "No such conversation.");
    const rows = await ctx.db
      .select()
      .from(messages)
      .where(eq(messages.conversationId, id))
      .orderBy(asc(messages.createdAt))
      .limit(200);
    const list: StoredChatMessage[] = rows.map((m) => ({
      id: m.id,
      role: m.role === "assistant" ? "assistant" : "user",
      content: m.content,
      created_at: m.createdAt.toISOString(),
      trace: (m.trace ?? []) as StoredChatMessage["trace"],
      cards: (m.cards ?? []) as StoredChatMessage["cards"],
    }));
    const state = readState(conversation.state);
    res.json({
      conversation: { id, title: conversation.title, updated_at: conversation.updatedAt.toISOString() },
      messages: list,
      awaiting_confirmation: state.pending
        ? { total: state.pending.total, second_confirmation: state.pending.reconfirm_prompted }
        : null,
    });
  });

  router.delete("/conversations/:id", auth, async (req, res) => {
    const id = String(req.params.id);
    const deleted = UUID.test(id)
      ? await ctx.db
          .delete(conversations)
          .where(and(eq(conversations.id, id), eq(conversations.userId, currentUser(req).id)))
          .returning({ id: conversations.id })
      : [];
    if (!deleted.length) throw notFound("CONVERSATION_NOT_FOUND", "No such conversation.");
    res.status(204).end();
  });

  return router;
}
