"use client";

import type { ChatUsage, ToolTraceEntry } from "@twiggy/shared";
import { Bot, ChevronRight, CircleX, LoaderCircle, ShieldCheck, Wrench } from "lucide-react";
import { useState } from "react";
import { cx } from "@/lib/format";

export type TraceRow = ToolTraceEntry & { pending?: boolean };

const TOOL_LABELS: Record<string, string> = {
  search_restaurants: "Search",
  get_menu: "Menu",
  add_to_cart: "Add to cart",
  update_cart_item: "Update cart",
  replace_cart_item: "Swap dish",
  view_cart: "View cart",
  clear_cart: "Clear cart",
  preview_order: "Preview order",
  place_order: "Place order",
  track_order: "Track order",
  cancel_order: "Cancel order",
  get_order_history: "Order history",
  get_suggestions: "Suggestions",
  start_group_order: "Start group order",
  checkout_group_order: "Group checkout",
};

function Row({ row }: { row: TraceRow }) {
  const [open, setOpen] = useState(false);
  const Icon = row.pending ? LoaderCircle : !row.ok ? CircleX : row.actor === "genie" ? ShieldCheck : Wrench;
  return (
    <li>
      <button
        type="button"
        className="flex w-full items-start gap-2 rounded-md px-2 py-1 text-left hover:bg-stone-100"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
      >
        <Icon
          className={cx(
            "mt-0.5 size-3.5 shrink-0",
            row.pending && "animate-spin text-stone-400",
            !row.pending && !row.ok && "text-red-500",
            !row.pending && row.ok && (row.actor === "genie" ? "text-green-600" : "text-stone-500"),
          )}
          aria-hidden
        />
        <span className="min-w-0 flex-1">
          <span className="font-mono text-[12px] font-medium text-stone-800">
            {TOOL_LABELS[row.name] ?? row.name}
          </span>
          {row.actor === "genie" && (
            <span
              className="ml-1.5 rounded bg-green-50 px-1 text-[10px] font-medium text-green-700"
              title="Made by Genie's code, not the model"
            >
              code
            </span>
          )}
          <span className="block text-[12px] text-stone-600">{row.pending ? "Running…" : row.summary}</span>
          {row.guardrail && (
            <span
              className={cx(
                "mt-0.5 inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium",
                row.ok ? "bg-sky-50 text-sky-800" : "bg-amber-50 text-amber-800",
              )}
            >
              <ShieldCheck className="size-3" aria-hidden />
              {row.guardrail}
            </span>
          )}
        </span>
        {!row.pending && (
          <span className="shrink-0 text-[11px] text-stone-400 tabular-nums">{row.ms} ms</span>
        )}
        <ChevronRight
          className={cx("mt-0.5 size-3.5 shrink-0 text-stone-400 transition-transform", open && "rotate-90")}
          aria-hidden
        />
      </button>
      {open && (
        <pre className="mx-2 mt-1 mb-2 max-h-48 overflow-auto rounded-md bg-stone-900 p-2 text-[11px] text-stone-100">
          {JSON.stringify(row.args, null, 2)}
        </pre>
      )}
    </li>
  );
}

/** What Genie did to answer: every MCP tool call, with the guardrails that applied (G1). */
export function ToolTrace({ rows, usage, live }: { rows: TraceRow[]; usage?: ChatUsage; live?: boolean }) {
  const [open, setOpen] = useState(true);
  if (!rows.length && !usage) return null;
  const failed = rows.filter((r) => !r.pending && !r.ok).length;
  return (
    <div className="rounded-lg border border-stone-200 bg-stone-50/80">
      <button
        type="button"
        className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-stone-600"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
      >
        <Bot className="size-3.5" aria-hidden />
        <span className="font-medium">
          {rows.length} tool call{rows.length === 1 ? "" : "s"}
          {failed > 0 && <span className="text-amber-700"> · {failed} refused</span>}
        </span>
        {live && rows.some((r) => r.pending) && <LoaderCircle className="size-3 animate-spin" aria-hidden />}
        {usage && (
          <span className="ml-auto text-[11px] text-stone-400">
            {usage.llm_calls} model call{usage.llm_calls === 1 ? "" : "s"} ·{" "}
            {(usage.latency_ms / 1000).toFixed(1)} s
            {usage.prompt_tokens > 0 &&
              ` · ${((usage.prompt_tokens + usage.completion_tokens) / 1000).toFixed(1)}k tokens`}
          </span>
        )}
        <ChevronRight
          className={cx("size-3.5 transition-transform", open && "rotate-90", !usage && "ml-auto")}
          aria-hidden
        />
      </button>
      {open && rows.length > 0 && (
        <ul className="space-y-0.5 border-t border-stone-200 p-1">
          {rows.map((row) => (
            <Row key={row.id} row={row} />
          ))}
        </ul>
      )}
    </div>
  );
}
