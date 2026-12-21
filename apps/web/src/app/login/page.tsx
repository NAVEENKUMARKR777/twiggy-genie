"use client";

import { DIET_LABELS } from "@twiggy/shared";
import { LoaderCircle, LogIn } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type FormEvent, useEffect, useState } from "react";
import { toast } from "sonner";
import { Logo } from "@/components/AppHeader";
import { ApiError, api } from "@/lib/api";
import { useAuth, useMeta } from "@/lib/auth";
import { rupees } from "@/lib/format";
import type { Session } from "@/lib/types";

function nextPath(): string {
  if (typeof window === "undefined") return "/chat";
  const next = new URLSearchParams(window.location.search).get("next");
  return next?.startsWith("/") && !next.startsWith("//") ? next : "/chat";
}

export default function LoginPage() {
  const auth = useAuth();
  const router = useRouter();
  const meta = useMeta();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    if (auth.ready && auth.token) router.replace(nextPath());
  }, [auth.ready, auth.token, router]);

  async function finish(promise: Promise<Session>, key: string) {
    setBusy(key);
    try {
      auth.signIn(await promise);
      router.replace(nextPath());
    } catch (error) {
      toast.error(error instanceof ApiError ? error.message : "Could not sign in.");
      setBusy(null);
    }
  }

  return (
    <main className="mx-auto flex min-h-dvh max-w-4xl flex-col px-4 py-8">
      <Logo />
      <div className="mt-10 grid gap-8 md:grid-cols-2">
        <section>
          <h1 className="text-2xl font-semibold">Try Genie instantly</h1>
          <p className="mt-1 text-sm text-stone-600">
            Each demo button creates your own private copy of a sample profile, with a few past orders so “my
            usual” works.
          </p>
          <div className="mt-5 grid gap-3">
            {meta.data?.demo_personas.map((p) => (
              <button
                key={p.key}
                type="button"
                className="card flex items-center gap-3 px-4 py-3 text-left transition hover:border-brand-300 hover:bg-brand-50/40 disabled:opacity-60"
                disabled={busy !== null}
                onClick={() =>
                  finish(
                    api<Session>("/api/auth/demo", {
                      method: "POST",
                      body: { persona: p.key },
                      anonymous: true,
                    }),
                    p.key,
                  )
                }
              >
                <span className="grid size-10 shrink-0 place-items-center rounded-full bg-brand-100 font-semibold text-brand-700">
                  {p.name[0]}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block font-medium text-stone-900">{p.name}</span>
                  <span className="block text-xs text-stone-500">
                    {DIET_LABELS[p.diet]}
                    {p.allergens.length > 0 && ` · no ${p.allergens.join(", ").replace(/_/g, " ")}`} ·{" "}
                    {p.locality}, {p.city}
                    {p.default_budget !== null && ` · ~${rupees(p.default_budget)}`}
                  </span>
                </span>
                {busy === p.key && <LoaderCircle className="size-4 animate-spin text-stone-400" />}
              </button>
            ))}
            {!meta.data && <div className="h-40 animate-pulse rounded-xl bg-stone-100" />}
          </div>
        </section>

        <section className="card h-fit p-6">
          <h2 className="text-lg font-semibold">Sign in</h2>
          <form
            className="mt-4 space-y-4"
            onSubmit={(e: FormEvent) => {
              e.preventDefault();
              void finish(
                api<Session>("/api/auth/login", {
                  method: "POST",
                  body: { email, password },
                  anonymous: true,
                }),
                "login",
              );
            }}
          >
            <div>
              <label className="label" htmlFor="email">
                Email
              </label>
              <input
                id="email"
                type="email"
                autoComplete="email"
                required
                className="input"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </div>
            <div>
              <label className="label" htmlFor="password">
                Password
              </label>
              <input
                id="password"
                type="password"
                autoComplete="current-password"
                required
                className="input"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </div>
            <button type="submit" className="btn btn-primary w-full" disabled={busy !== null}>
              {busy === "login" ? (
                <LoaderCircle className="size-4 animate-spin" />
              ) : (
                <LogIn className="size-4" />
              )}
              Sign in
            </button>
          </form>
          <p className="mt-4 text-center text-sm text-stone-600">
            New here?{" "}
            <Link href="/signup" className="font-medium text-brand-700 hover:underline">
              Create an account
            </Link>
          </p>
        </section>
      </div>
    </main>
  );
}
