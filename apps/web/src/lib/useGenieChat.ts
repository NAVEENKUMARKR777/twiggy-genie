"use client";

import { useQueryClient } from "@tanstack/react-query";
import type { CartView, ChatEvent, ChatUsage, StoredChatMessage, ToolTraceEntry } from "@twiggy/shared";
import { useCallback, useRef, useState } from "react";
import type { TraceRow } from "@/components/ToolTrace";
import { ApiError, api } from "./api";
import { streamEvents } from "./sse";
import type { ChatCard, ConversationDetail, PendingConfirmation } from "./types";

export interface UiMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  trace: TraceRow[];
  cards: ChatCard[];
  /** Live order updates posted under an order card (G3). */
  statusLines: string[];
  usage?: ChatUsage;
  error?: { code?: string; message: string; retryAfter?: number; retryText?: string };
  streaming?: boolean;
}

function newId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function fromStored(m: StoredChatMessage): UiMessage {
  return { id: m.id, role: m.role, content: m.content, trace: m.trace, cards: m.cards, statusLines: [] };
}

function upsertTrace(rows: TraceRow[], entry: ToolTraceEntry): TraceRow[] {
  return rows.some((r) => r.id === entry.id)
    ? rows.map((r) => (r.id === entry.id ? { ...entry, pending: false } : r))
    : [...rows, entry];
}

/** Previews that were confirmed: each order card belongs to the preview shown just before it. */
function placedPreviewIds(messages: UiMessage[]): Set<string> {
  const placed = new Set<string>();
  let lastPreview: string | null = null;
  for (const m of messages) {
    for (const card of m.cards) {
      if (card.kind === "preview") lastPreview = card.preview.confirmation_id;
      if (card.kind === "order" && lastPreview) {
        placed.add(lastPreview);
        lastPreview = null;
      }
    }
  }
  return placed;
}

interface Options {
  /** A new conversation got its id (to update the URL). */
  onConversation?(id: string): void;
  /** A reply finished streaming (to speak it aloud). */
  onReplyDone?(text: string): void;
}

/** Genie's chat: streams one turn at a time from POST /api/chat and keeps the visible state. */
export function useGenieChat(options: Options = {}) {
  const queryClient = useQueryClient();
  const [conversationId, setConversationIdState] = useState<string | null>(null);
  const [messages, setMessages] = useState<UiMessage[]>([]);
  const [pending, setPendingState] = useState<PendingConfirmation | null>(null);
  const [placed, setPlaced] = useState<Set<string>>(new Set());
  const [streaming, setStreaming] = useState(false);
  const [loading, setLoading] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const conversationRef = useRef<string | null>(null);
  const streamingRef = useRef(false);
  const pendingRef = useRef<PendingConfirmation | null>(null);
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const setPending = useCallback((next: PendingConfirmation | null) => {
    pendingRef.current = next;
    setPendingState(next);
  }, []);

  const setConversationId = useCallback((id: string | null) => {
    conversationRef.current = id;
    setConversationIdState(id);
  }, []);

  const reset = useCallback(() => {
    abortRef.current?.abort();
    setConversationId(null);
    setMessages([]);
    setPending(null);
    setPlaced(new Set());
  }, [setConversationId, setPending]);

  const load = useCallback(
    async (id: string) => {
      abortRef.current?.abort();
      setLoading(true);
      setConversationId(id);
      try {
        const detail = await api<ConversationDetail>(`/api/conversations/${encodeURIComponent(id)}`);
        const loaded = detail.messages.map(fromStored);
        setMessages(loaded);
        setPlaced(placedPreviewIds(loaded));
        const lastPreview = loaded
          .flatMap((m) => m.cards)
          .filter((c): c is Extract<ChatCard, { kind: "preview" }> => c.kind === "preview")
          .at(-1)?.preview;
        setPending(
          detail.awaiting_confirmation && lastPreview
            ? {
                confirmation_id: lastPreview.confirmation_id,
                total: detail.awaiting_confirmation.total,
                requires_reconfirmation: lastPreview.requires_reconfirmation,
                second: detail.awaiting_confirmation.second_confirmation,
              }
            : null,
        );
      } catch (error) {
        setConversationId(null);
        setMessages([]);
        setPending(null);
        throw error;
      } finally {
        setLoading(false);
      }
    },
    [setConversationId, setPending],
  );

  const addStatusLine = useCallback((messageId: string, line: string) => {
    setMessages((all) =>
      all.map((m) => (m.id === messageId ? { ...m, statusLines: [...m.statusLines, line] } : m)),
    );
  }, []);

  const send = useCallback(
    async (raw: string) => {
      const message = raw.trim();
      if (!message || streamingRef.current) return;
      streamingRef.current = true;
      setStreaming(true);
      const assistantId = newId();
      setMessages((all) => [
        ...all,
        { id: newId(), role: "user", content: message, trace: [], cards: [], statusLines: [] },
        {
          id: assistantId,
          role: "assistant",
          content: "",
          trace: [],
          cards: [],
          statusLines: [],
          streaming: true,
        },
      ]);
      const update = (fn: (m: UiMessage) => UiMessage) =>
        setMessages((all) => all.map((m) => (m.id === assistantId ? fn(m) : m)));
      const addCard = (card: ChatCard) => update((m) => ({ ...m, cards: [...m.cards, card] }));

      const controller = new AbortController();
      abortRef.current = controller;
      let text = "";
      let keptPending = false;
      try {
        await streamEvents("/api/chat", {
          method: "POST",
          body: { message, conversation_id: conversationRef.current },
          signal: controller.signal,
          onMessage: ({ data }) => {
            const event = data as ChatEvent;
            switch (event.type) {
              case "meta":
                if (event.conversation_id !== conversationRef.current) {
                  setConversationId(event.conversation_id);
                  optionsRef.current.onConversation?.(event.conversation_id);
                }
                break;
              case "text":
                text += event.delta;
                update((m) => ({ ...m, content: m.content + event.delta }));
                break;
              case "text_reset":
                text = event.text;
                update((m) => ({ ...m, content: event.text }));
                break;
              case "tool_start":
                update((m) => ({
                  ...m,
                  trace: [
                    ...m.trace,
                    {
                      id: event.id,
                      name: event.name,
                      args: event.args,
                      actor: event.actor,
                      ok: true,
                      summary: "",
                      ms: 0,
                      pending: true,
                    },
                  ],
                }));
                break;
              case "tool_end":
                update((m) => ({ ...m, trace: upsertTrace(m.trace, event.entry) }));
                break;
              case "notice":
                addCard({ kind: "notice", code: event.code, message: event.message });
                if (event.code === "RECONFIRMATION_REQUIRED" && pendingRef.current) {
                  keptPending = true;
                  setPending({ ...pendingRef.current, second: true });
                }
                break;
              case "cart":
                queryClient.setQueryData<CartView>(["cart"], event.cart);
                break;
              case "preview":
                keptPending = true;
                addCard({ kind: "preview", preview: event.preview });
                setPending({
                  confirmation_id: event.preview.confirmation_id,
                  total: event.preview.total,
                  requires_reconfirmation: event.preview.requires_reconfirmation,
                  second: false,
                });
                break;
              case "order":
                keptPending = false;
                addCard({ kind: "order", order: event.order });
                if (pendingRef.current) {
                  const confirmed = pendingRef.current.confirmation_id;
                  setPlaced((ids) => new Set(ids).add(confirmed));
                }
                setPending(null);
                queryClient.invalidateQueries({ queryKey: ["orders"] });
                queryClient.invalidateQueries({ queryKey: ["cart"] });
                break;
              case "group":
                addCard({ kind: "group", group: event.group });
                break;
              case "error":
                update((m) => ({
                  ...m,
                  error: {
                    code: event.code,
                    message: event.message,
                    retryAfter: event.retry_after_seconds,
                    retryText: message,
                  },
                }));
                break;
              case "done":
                update((m) => ({ ...m, usage: event.usage }));
                break;
            }
          },
        });
      } catch (error) {
        const aborted = controller.signal.aborted;
        update((m) => ({
          ...m,
          error: aborted
            ? { code: "STOPPED", message: "Stopped." }
            : {
                code: error instanceof ApiError ? error.code : "NETWORK",
                message: error instanceof ApiError ? error.message : "The connection dropped. Try again.",
                retryText: message,
              },
        }));
      } finally {
        // The server drops a waiting preview on any turn that did not show or confirm one.
        if (!keptPending) setPending(null);
        update((m) => ({
          ...m,
          streaming: false,
          trace: m.trace.map((r) => (r.pending ? { ...r, pending: false, summary: "Interrupted" } : r)),
        }));
        streamingRef.current = false;
        setStreaming(false);
        abortRef.current = null;
        queryClient.invalidateQueries({ queryKey: ["conversations"] });
        if (text.trim()) optionsRef.current.onReplyDone?.(text);
      }
    },
    [queryClient, setConversationId, setPending],
  );

  const stop = useCallback(() => abortRef.current?.abort(), []);

  return {
    conversationId,
    messages,
    pending,
    placed,
    streaming,
    loading,
    send,
    stop,
    reset,
    load,
    addStatusLine,
  };
}
