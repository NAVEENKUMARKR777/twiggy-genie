"use client";

import type { OrderView } from "@twiggy/shared";
import { Info, RotateCcw, ShieldCheck, Sparkles, TriangleExclamationPoint } from "lucide-react";
import { useEffect, useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { cx } from "@/lib/format";
import type { PendingConfirmation } from "@/lib/types";
import type { UiMessage } from "@/lib/useGenieChat";
import { GroupShareCard } from "./GroupShareCard";
import { OrderTracker } from "./OrderTracker";
import { PreviewCard, type PreviewState } from "./PreviewCard";
import { ToolTrace } from "./ToolTrace";

const GUARDRAIL_NOTICES = new Set([
  "ALLERGEN_CONFLICT",
  "DIET_CONFLICT",
  "AVOID_CONFLICT",
  "BUDGET_LIMIT",
  "RESTAURANT_CLOSED",
  "RECONFIRMATION_REQUIRED",
]);

interface Props {
  message: UiMessage;
  pending: PendingConfirmation | null;
  placed: Set<string>;
  busy: boolean;
  onSend(text: string): void;
  onOrderStatus(messageId: string, order: OrderView): void;
}

function RetryButton({ seconds, onRetry }: { seconds?: number; onRetry(): void }) {
  const [left, setLeft] = useState(seconds ?? 0);
  useEffect(() => {
    if (left <= 0) return;
    const timer = setTimeout(() => setLeft((s) => s - 1), 1000);
    return () => clearTimeout(timer);
  }, [left]);
  return (
    <button type="button" className="btn btn-secondary btn-sm" onClick={onRetry} disabled={left > 0}>
      <RotateCcw className="size-3.5" aria-hidden />
      {left > 0 ? `Retry in ${left}s` : "Retry"}
    </button>
  );
}

export function ChatMessage({ message, pending, placed, busy, onSend, onOrderStatus }: Props) {
  if (message.role === "user") {
    return (
      <div className="flex justify-end">
        <p className="max-w-[85%] rounded-2xl rounded-br-md bg-brand-600 px-4 py-2 text-[15px] whitespace-pre-wrap text-white">
          {message.content}
        </p>
      </div>
    );
  }

  const previewState = (id: string): PreviewState =>
    pending?.confirmation_id === id
      ? pending.second
        ? "second"
        : "awaiting"
      : placed.has(id)
        ? "placed"
        : "inactive";
  const thinking = message.streaming && !message.content && !message.trace.length;

  return (
    <div className="flex gap-3">
      <span
        className="mt-1 grid size-8 shrink-0 place-items-center rounded-full bg-brand-100 text-brand-700"
        aria-hidden
      >
        <Sparkles className="size-4" />
      </span>
      <div className="min-w-0 flex-1 space-y-3">
        {(message.trace.length > 0 || message.usage) && (
          <ToolTrace rows={message.trace} usage={message.usage} live={message.streaming} />
        )}
        {thinking && <p className="typing-caret text-sm text-stone-500">Genie is thinking</p>}
        {message.content && (
          <div className={cx("md", message.streaming && "typing-caret")}>
            <Markdown remarkPlugins={[remarkGfm]}>{message.content}</Markdown>
          </div>
        )}
        {message.cards.map((card, i) => {
          const key = `${message.id}-${i}`;
          switch (card.kind) {
            case "preview":
              return (
                <PreviewCard
                  key={key}
                  preview={card.preview}
                  state={previewState(card.preview.confirmation_id)}
                  busy={busy}
                  onConfirm={() => onSend(pending?.second ? "yes, confirm again" : "yes")}
                  onDecline={() => onSend("no, not now")}
                />
              );
            case "order":
              return (
                <div key={key} className="space-y-1.5">
                  <OrderTracker order={card.order} onStatusChange={(o) => onOrderStatus(message.id, o)} />
                  {message.statusLines.map((line) => (
                    <p key={line} className="flex items-center gap-1.5 pl-1 text-xs text-stone-500">
                      <Info className="size-3.5" aria-hidden /> {line}
                    </p>
                  ))}
                </div>
              );
            case "group":
              return <GroupShareCard key={key} group={card.group} />;
            case "notice":
              return (
                <p
                  key={key}
                  className={cx(
                    "flex items-start gap-2 rounded-lg px-3 py-2 text-sm",
                    GUARDRAIL_NOTICES.has(card.code)
                      ? "bg-amber-50 text-amber-900"
                      : "bg-sky-50 text-sky-900",
                  )}
                >
                  {GUARDRAIL_NOTICES.has(card.code) ? (
                    <ShieldCheck className="mt-0.5 size-4 shrink-0" aria-hidden />
                  ) : (
                    <Info className="mt-0.5 size-4 shrink-0" aria-hidden />
                  )}
                  {card.message}
                </p>
              );
            default:
              return null;
          }
        })}
        {message.error && message.error.code !== "STOPPED" && (
          <div className="flex flex-wrap items-center gap-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">
            <TriangleExclamationPoint className="size-4 shrink-0" aria-hidden />
            <span className="flex-1">{message.error.message}</span>
            {message.error.retryText && (
              <RetryButton
                seconds={message.error.retryAfter}
                onRetry={() => onSend(message.error?.retryText ?? "")}
              />
            )}
          </div>
        )}
        {message.error?.code === "STOPPED" && <p className="text-xs text-stone-400">Stopped.</p>}
      </div>
    </div>
  );
}
