"use client";

import { useQuery } from "@tanstack/react-query";
import type { PreferenceSummary, ProfileView } from "@twiggy/shared";
import { useState } from "react";
import { toast } from "sonner";
import { AppHeader, FullPageSpinner } from "@/components/AppHeader";
import { McpConnect } from "@/components/McpConnect";
import { fieldsFrom, ProfileForm, profileBody } from "@/components/ProfileForm";
import { ApiError, api } from "@/lib/api";
import { useRequireAuth } from "@/lib/auth";
import { rupees } from "@/lib/format";

export default function ProfilePage() {
  const auth = useRequireAuth();
  const [busy, setBusy] = useState(false);
  const prefs = useQuery({
    queryKey: ["preferences"],
    queryFn: () => api<PreferenceSummary>("/api/me/preferences"),
    enabled: Boolean(auth.token),
  });

  if (!auth.ready || !auth.user) {
    return (
      <>
        <AppHeader />
        <FullPageSpinner />
      </>
    );
  }
  const user = auth.user;

  return (
    <>
      <AppHeader />
      <main className="mx-auto grid max-w-6xl gap-6 px-4 py-8 lg:grid-cols-[1fr_1.1fr]">
        <section className="card h-fit p-6">
          <h1 className="text-xl font-semibold">Your profile</h1>
          <p className="mt-1 mb-6 text-sm text-stone-600">
            {user.email ?? "Test account"} · Changes apply to Genie and to every connected assistant.
          </p>
          <ProfileForm
            key={user.user_id}
            initial={fieldsFrom(user)}
            submitLabel="Save profile"
            busy={busy}
            onSubmit={async (fields) => {
              setBusy(true);
              try {
                const res = await api<{ user: ProfileView }>("/api/me", {
                  method: "PATCH",
                  body: profileBody(fields),
                });
                auth.setUser(res.user);
                toast.success("Profile saved");
              } catch (error) {
                toast.error(error instanceof ApiError ? error.message : "Could not save the profile.");
              } finally {
                setBusy(false);
              }
            }}
          />
        </section>

        <div className="space-y-6">
          <section className="card p-6">
            <h2 className="text-xl font-semibold">Connect your AI assistant</h2>
            <p className="mt-1 mb-5 text-sm text-stone-600">
              Order from Claude, Cursor, VS Code or any MCP client with a personal token for this account.
            </p>
            <McpConnect />
          </section>

          {prefs.data && prefs.data.order_count > 0 && (
            <section className="card p-6">
              <h2 className="text-lg font-semibold">What Genie remembers</h2>
              <p className="mt-1 text-sm text-stone-600">
                Learned from your{" "}
                {prefs.data.order_count === 1 ? "order" : `${prefs.data.order_count} orders`}, used for “my
                usual”.
              </p>
              <ul className="mt-4 space-y-2 text-sm">
                {prefs.data.usual_items.map((u) => (
                  <li key={u.dish_id} className="flex justify-between gap-2">
                    <span>
                      {u.name} <span className="text-stone-500">· {u.restaurant_name}</span>
                    </span>
                    <span className="text-stone-500">{u.times_ordered}×</span>
                  </li>
                ))}
              </ul>
              <p className="mt-4 flex flex-wrap gap-1.5 text-xs">
                {prefs.data.favourite_cuisines.map((c) => (
                  <span key={c} className="chip">
                    {c}
                  </span>
                ))}
                {prefs.data.typical_spend !== null && (
                  <span className="chip">typically {rupees(prefs.data.typical_spend)}</span>
                )}
              </p>
            </section>
          )}
        </div>
      </main>
    </>
  );
}
