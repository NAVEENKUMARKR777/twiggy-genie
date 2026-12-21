"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ConversationSummary } from "@twiggy/shared";
import { MessageSquarePlus, Trash } from "lucide-react";
import Link from "next/link";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { cx, timeAgo } from "@/lib/format";

export function ConversationList({
  activeId,
  onNew,
  onDeleted,
  onNavigate,
}: {
  activeId: string | null;
  onNew(): void;
  onDeleted(id: string): void;
  onNavigate?(): void;
}) {
  const queryClient = useQueryClient();
  const { data } = useQuery({
    queryKey: ["conversations"],
    queryFn: () => api<{ conversations: ConversationSummary[] }>("/api/conversations"),
  });

  async function remove(id: string) {
    if (!window.confirm("Delete this conversation?")) return;
    try {
      await api(`/api/conversations/${id}`, { method: "DELETE" });
      queryClient.invalidateQueries({ queryKey: ["conversations"] });
      onDeleted(id);
    } catch {
      toast.error("Could not delete the conversation.");
    }
  }

  return (
    <div className="flex h-full flex-col">
      <div className="p-3">
        <button type="button" className="btn btn-secondary w-full" onClick={onNew}>
          <MessageSquarePlus className="size-4" aria-hidden /> New chat
        </button>
      </div>
      <nav className="flex-1 overflow-y-auto px-2 pb-3" aria-label="Conversations">
        {data?.conversations.length === 0 && (
          <p className="px-2 text-xs text-stone-500">No conversations yet.</p>
        )}
        <ul className="space-y-0.5">
          {data?.conversations.map((c) => (
            <li key={c.id} className="group relative">
              <Link
                href={`/chat/${c.id}`}
                onClick={onNavigate}
                className={cx(
                  "block rounded-lg px-3 py-2 pr-9 text-sm",
                  c.id === activeId ? "bg-brand-50 text-brand-800" : "text-stone-700 hover:bg-stone-100",
                )}
              >
                <span className="block truncate font-medium">{c.title}</span>
                <span className="text-[11px] text-stone-400">{timeAgo(c.updated_at)}</span>
              </Link>
              <button
                type="button"
                className="absolute top-2 right-1.5 hidden rounded p-1 text-stone-400 group-hover:block hover:bg-stone-200 hover:text-stone-700"
                aria-label={`Delete ${c.title}`}
                onClick={() => remove(c.id)}
              >
                <Trash className="size-3.5" />
              </button>
            </li>
          ))}
        </ul>
      </nav>
    </div>
  );
}
