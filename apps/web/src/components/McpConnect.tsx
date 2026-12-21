"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, KeyRound, Plus, Trash } from "lucide-react";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import { ApiError, api, mcpUrl } from "@/lib/api";
import { cx, dateTime, timeAgo } from "@/lib/format";
import type { McpTokenInfo } from "@/lib/types";

const TOKEN_PLACEHOLDER = "YOUR_TOKEN";

function configs(url: string, token: string) {
  return [
    {
      id: "claude-desktop",
      label: "Claude Desktop",
      hint: "Settings → Developer → Edit config (claude_desktop_config.json), then restart the app.",
      code: JSON.stringify(
        {
          mcpServers: {
            twiggy: {
              command: "npx",
              // biome-ignore lint/suspicious/noTemplateCurlyInString: mcp-remote expands ${TWIGGY_AUTH} from env
              args: ["-y", "mcp-remote", url, "--header", "Authorization:${TWIGGY_AUTH}"],
              env: { TWIGGY_AUTH: `Bearer ${token}` },
            },
          },
        },
        null,
        2,
      ),
    },
    {
      id: "cursor",
      label: "Cursor",
      hint: "Add to ~/.cursor/mcp.json (or .cursor/mcp.json in a project).",
      code: JSON.stringify(
        { mcpServers: { twiggy: { url, headers: { Authorization: `Bearer ${token}` } } } },
        null,
        2,
      ),
    },
    {
      id: "vscode",
      label: "VS Code",
      hint: "Add to .vscode/mcp.json, then start the server from the MCP view.",
      code: JSON.stringify(
        { servers: { twiggy: { type: "http", url, headers: { Authorization: `Bearer ${token}` } } } },
        null,
        2,
      ),
    },
    {
      id: "cli",
      label: "Claude Code",
      hint: "Run in a terminal.",
      code: `claude mcp add --transport http twiggy ${url} --header "Authorization: Bearer ${token}"`,
    },
    {
      id: "inspector",
      label: "MCP Inspector",
      hint: "Run, then choose Transport: Streamable HTTP, paste the URL, and add the token under Authentication (Bearer).",
      code: `npx @modelcontextprotocol/inspector\n\nURL:   ${url}\nToken: ${token}`,
    },
  ];
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="btn btn-secondary btn-sm"
      onClick={async () => {
        await navigator.clipboard.writeText(text);
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }}
    >
      {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
      {copied ? "Copied" : "Copy"}
    </button>
  );
}

/** Lets a user connect any MCP client to their own account with a personal token. */
export function McpConnect() {
  const queryClient = useQueryClient();
  const url = mcpUrl();
  const [label, setLabel] = useState("");
  const [fresh, setFresh] = useState<string | null>(null);
  const [tab, setTab] = useState("claude-desktop");
  const tokens = useQuery({
    queryKey: ["mcp-tokens"],
    queryFn: () => api<{ tokens: McpTokenInfo[] }>("/api/me/tokens").then((r) => r.tokens),
  });

  async function create(e: FormEvent) {
    e.preventDefault();
    try {
      const res = await api<{ token: string }>("/api/me/tokens", {
        method: "POST",
        body: { label: label.trim() || "AI assistant" },
      });
      setFresh(res.token);
      setLabel("");
      queryClient.invalidateQueries({ queryKey: ["mcp-tokens"] });
    } catch (error) {
      toast.error(error instanceof ApiError ? error.message : "Could not create a token.");
    }
  }

  async function revoke(id: string) {
    if (!window.confirm("Revoke this token? Assistants using it stop working immediately.")) return;
    try {
      await api(`/api/me/tokens/${id}`, { method: "DELETE" });
      queryClient.invalidateQueries({ queryKey: ["mcp-tokens"] });
    } catch {
      toast.error("Could not revoke the token.");
    }
  }

  const active = (tokens.data ?? []).filter(
    (t) => !t.revoked_at && new Date(t.expires_at).getTime() > Date.now(),
  );
  const list = configs(url, fresh ?? TOKEN_PLACEHOLDER);
  const current = list.find((c) => c.id === tab) ?? list[0]!;

  return (
    <div className="space-y-5">
      <div>
        <p className="label">MCP endpoint (Streamable HTTP)</p>
        <div className="flex items-center gap-2">
          <input className="input font-mono text-xs" value={url} readOnly aria-label="MCP endpoint" />
          <CopyButton text={url} />
        </div>
        <p className="mt-1 text-xs text-stone-500">
          Tools: search_restaurants, get_menu, add_to_cart, view_cart, preview_order, place_order,
          track_order, cancel_order and more. Your diet, allergies and address are enforced on every call;
          orders always need a preview and your confirmation.
        </p>
      </div>

      <form onSubmit={create} className="flex flex-wrap items-end gap-2">
        <div className="min-w-48 flex-1">
          <label className="label" htmlFor="token-label">
            New token for
          </label>
          <input
            id="token-label"
            className="input"
            maxLength={40}
            placeholder="e.g. Claude Desktop on my laptop"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
          />
        </div>
        <button type="submit" className="btn btn-primary">
          <Plus className="size-4" /> Create token
        </button>
      </form>

      {fresh && (
        <div className="rounded-lg border border-green-200 bg-green-50 p-3">
          <p className="text-sm font-medium text-green-900">Copy your token now. It is shown only once.</p>
          <div className="mt-2 flex items-center gap-2">
            <input className="input font-mono text-xs" value={fresh} readOnly aria-label="New token" />
            <CopyButton text={fresh} />
          </div>
        </div>
      )}

      <div className="card overflow-hidden">
        <div className="flex flex-wrap gap-1 border-b border-stone-200 bg-stone-50 p-1.5" role="tablist">
          {list.map((c) => (
            <button
              key={c.id}
              type="button"
              role="tab"
              aria-selected={tab === c.id}
              className={cx(
                "rounded-md px-2.5 py-1 text-xs font-medium",
                tab === c.id ? "bg-white text-stone-900 shadow-sm" : "text-stone-600 hover:text-stone-900",
              )}
              onClick={() => setTab(c.id)}
            >
              {c.label}
            </button>
          ))}
        </div>
        <div className="space-y-2 p-3">
          <div className="flex items-start justify-between gap-2">
            <p className="text-xs text-stone-600">{current.hint}</p>
            <CopyButton text={current.code} />
          </div>
          <pre className="overflow-x-auto rounded-md bg-stone-900 p-3 text-[12px] leading-relaxed text-stone-100">
            {current.code}
          </pre>
          {!fresh && (
            <p className="text-xs text-stone-500">
              Create a token above to fill it in, or replace {TOKEN_PLACEHOLDER}.
            </p>
          )}
        </div>
      </div>

      <div>
        <p className="mb-2 text-sm font-semibold text-stone-900">Active tokens</p>
        {active.length === 0 ? (
          <p className="text-sm text-stone-500">No active tokens.</p>
        ) : (
          <ul className="divide-y divide-stone-100 rounded-lg border border-stone-200 bg-white">
            {active.map((t) => (
              <li key={t.id} className="flex items-center gap-3 px-3 py-2.5 text-sm">
                <KeyRound className="size-4 shrink-0 text-stone-400" aria-hidden />
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">{t.label}</p>
                  <p className="text-xs text-stone-500">
                    <span className="font-mono">{t.display_prefix}…</span> · created {dateTime(t.created_at)}{" "}
                    · {t.last_used_at ? `used ${timeAgo(t.last_used_at)}` : "never used"}
                  </p>
                </div>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label={`Revoke ${t.label}`}
                  onClick={() => revoke(t.id)}
                >
                  <Trash className="size-4" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
