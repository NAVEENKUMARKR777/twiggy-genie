"use client";

import { Bot, Mic, ShieldCheck, Sparkles, Users, Wrench } from "lucide-react";
import Link from "next/link";
import { AppHeader } from "@/components/AppHeader";
import { useAuth } from "@/lib/auth";

const FEATURES = [
  {
    icon: ShieldCheck,
    title: "Safe by construction",
    body: "Your diet and allergies are enforced by the server on every call. Nothing is ordered without a preview and your yes, and orders above ₹2,000 need a second yes.",
  },
  {
    icon: Wrench,
    title: "See every step",
    body: "Genie streams its answer with a readable trace of each tool call, the guardrails that applied, and a live cart.",
  },
  {
    icon: Bot,
    title: "Works with your assistant",
    body: "The same tools are a remote MCP server. Connect Claude, Cursor or VS Code with a personal token and order from there.",
  },
  {
    icon: Mic,
    title: "Talk in Hinglish",
    body: "“Kuch teekha chahiye 300 ke andar” works, typed or spoken. Replies can be read aloud.",
  },
  {
    icon: Users,
    title: "Group orders",
    body: "Share a link; friends add dishes checked against their own allergies, and you check out once.",
  },
  {
    icon: Sparkles,
    title: "Remembers your usual",
    body: "Suggestions follow the time of day, the weather in your city and what you usually order.",
  },
];

export default function HomePage() {
  const { token, ready } = useAuth();
  return (
    <>
      <AppHeader />
      <main>
        <section className="mx-auto max-w-5xl px-4 pt-14 pb-10 text-center">
          <p className="mx-auto inline-flex items-center gap-1.5 rounded-full bg-brand-50 px-3 py-1 text-xs font-medium text-brand-800">
            <Sparkles className="size-3.5" aria-hidden /> Food delivery you can chat with
          </p>
          <h1 className="mt-4 text-4xl font-bold tracking-tight text-stone-900 sm:text-5xl">
            Order food from any AI assistant, <span className="text-brand-600">safely</span>.
          </h1>
          <p className="mx-auto mt-4 max-w-2xl text-lg text-stone-600">
            Tell Genie what you feel like. It searches 120 restaurants across six cities, respects your diet,
            allergies and budget, previews the order and waits for your yes.
          </p>
          <div className="mt-8 flex flex-wrap justify-center gap-3">
            {ready && token ? (
              <Link href="/chat" className="btn btn-primary px-6 py-3 text-base">
                Open Genie
              </Link>
            ) : (
              <>
                <Link href="/login" className="btn btn-primary px-6 py-3 text-base">
                  Try the demo
                </Link>
                <Link href="/signup" className="btn btn-secondary px-6 py-3 text-base">
                  Create an account
                </Link>
              </>
            )}
          </div>
        </section>

        <section className="mx-auto grid max-w-5xl gap-4 px-4 pb-12 sm:grid-cols-2 lg:grid-cols-3">
          {FEATURES.map(({ icon: Icon, title, body }) => (
            <div key={title} className="card p-5">
              <Icon className="size-5 text-brand-600" aria-hidden />
              <h2 className="mt-3 font-semibold text-stone-900">{title}</h2>
              <p className="mt-1 text-sm text-stone-600">{body}</p>
            </div>
          ))}
        </section>

        <section className="border-t border-stone-200 bg-white">
          <div className="mx-auto max-w-5xl px-4 py-12">
            <h2 className="text-2xl font-semibold">Connect your AI assistant</h2>
            <ol className="mt-6 grid gap-4 sm:grid-cols-3">
              <li className="card p-5">
                <p className="text-sm font-semibold text-brand-700">1 · Get a token</p>
                <p className="mt-1 text-sm text-stone-600">
                  Sign in and create a personal MCP token on your profile page. It acts only for your account.
                </p>
              </li>
              <li className="card p-5">
                <p className="text-sm font-semibold text-brand-700">2 · Add the server</p>
                <p className="mt-1 text-sm text-stone-600">
                  Point your client at the <code className="rounded bg-stone-100 px-1">/mcp</code> endpoint
                  (Streamable HTTP) with the token as a bearer header. Copy-ready configs are on the profile
                  page.
                </p>
              </li>
              <li className="card p-5">
                <p className="text-sm font-semibold text-brand-700">3 · Just ask</p>
                <p className="mt-1 text-sm text-stone-600">
                  “Find me something spicy under ₹300 within 30 minutes.” The assistant previews, you confirm,
                  and the order is tracked live.
                </p>
              </li>
            </ol>
          </div>
        </section>
      </main>
    </>
  );
}
