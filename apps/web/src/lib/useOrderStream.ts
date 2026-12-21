"use client";

import type { OrderEvent, OrderView } from "@twiggy/shared";
import { useEffect, useRef, useState } from "react";
import { ApiError } from "./api";
import { streamEvents } from "./sse";

const TERMINAL = new Set(["DELIVERED", "CANCELLED"]);

/**
 * Follows an order over GET /api/orders/:id/events. The server closes each stream after a few
 * minutes (serverless limits), so this reconnects until the order is delivered or cancelled.
 */
export function useOrderStream(
  initial: OrderView,
  onChange?: (order: OrderView, previous: OrderView) => void,
) {
  const [order, setOrder] = useState(initial);
  const latest = useRef(initial);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const apply = (next: OrderView) => {
    const previous = latest.current;
    latest.current = next;
    setOrder(next);
    if (next.status !== previous.status) onChangeRef.current?.(next, previous);
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: one stream per order; apply only touches refs and state setters
  useEffect(() => {
    if (TERMINAL.has(initial.status)) return;
    const controller = new AbortController();
    let failures = 0;
    (async () => {
      while (!controller.signal.aborted && !TERMINAL.has(latest.current.status)) {
        try {
          await streamEvents(`/api/orders/${encodeURIComponent(initial.order_id)}/events`, {
            signal: controller.signal,
            onMessage: ({ data }) => {
              const event = data as OrderEvent;
              if (event.type === "status") apply(event.order);
            },
          });
          failures = 0;
        } catch (error) {
          if (controller.signal.aborted) return;
          if (error instanceof ApiError && error.status >= 400 && error.status < 500 && error.status !== 429)
            return;
          failures++;
        }
        const wait = failures ? Math.min(30_000, 1000 * 2 ** failures) : 500;
        await new Promise((resolve) => setTimeout(resolve, wait));
      }
    })();
    return () => controller.abort();
  }, [initial.order_id, initial.status]);

  return { order, setOrder: apply };
}
