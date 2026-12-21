"use client";

import type { GroupOrderView } from "@twiggy/shared";
import { Check, Copy, ExternalLink, Users } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { clockTime } from "@/lib/format";

export function groupLink(group: Pick<GroupOrderView, "share_url" | "share_path">): string {
  if (group.share_url) return group.share_url;
  return typeof window === "undefined" ? group.share_path : `${window.location.origin}${group.share_path}`;
}

/** Shown in the chat when Genie starts a group order: the link to send to friends. */
export function GroupShareCard({ group }: { group: GroupOrderView }) {
  const [copied, setCopied] = useState(false);
  const link = groupLink(group);
  return (
    <div className="card overflow-hidden">
      <div className="flex items-center gap-3 border-b border-stone-100 bg-brand-50/60 px-4 py-3">
        <span className="grid size-9 place-items-center rounded-full bg-brand-600 text-white">
          <Users className="size-4" aria-hidden />
        </span>
        <div>
          <p className="text-xs font-medium tracking-wide text-brand-800 uppercase">
            Group order · {group.code}
          </p>
          <p className="font-semibold text-stone-900">{group.restaurant.name}</p>
        </div>
      </div>
      <div className="space-y-3 px-4 py-3 text-sm">
        <p className="text-stone-600">
          Friends open this link, add their diet and allergies, and pick dishes. Each person's dishes are
          checked against their own restrictions. Open until {clockTime(group.expires_at)}.
        </p>
        <div className="flex items-center gap-2">
          <input className="input font-mono text-xs" value={link} readOnly aria-label="Group order link" />
          <button
            type="button"
            className="btn btn-secondary shrink-0"
            onClick={async () => {
              await navigator.clipboard.writeText(link);
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            }}
          >
            {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
            {copied ? "Copied" : "Copy"}
          </button>
        </div>
        <Link href={group.share_path} className="btn btn-primary w-full" target="_blank">
          <ExternalLink className="size-4" aria-hidden /> Open the group page
        </Link>
      </div>
    </div>
  );
}
