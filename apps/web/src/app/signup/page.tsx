"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Logo } from "@/components/AppHeader";
import { fieldsFrom, ProfileForm, profileBody } from "@/components/ProfileForm";
import { ApiError, api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import type { Session } from "@/lib/types";

export default function SignupPage() {
  const auth = useAuth();
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (auth.ready && auth.token) router.replace("/chat");
  }, [auth.ready, auth.token, router]);

  return (
    <main className="mx-auto min-h-dvh max-w-2xl px-4 py-8">
      <Logo />
      <div className="card mt-8 p-6">
        <h1 className="text-2xl font-semibold">Create your account</h1>
        <p className="mt-1 mb-6 text-sm text-stone-600">
          Your diet, allergies and address apply everywhere you order: in Genie and in any AI assistant you
          connect.
        </p>
        <ProfileForm
          initial={fieldsFrom(null)}
          submitLabel="Create account"
          busy={busy}
          onSubmit={async (fields) => {
            setBusy(true);
            try {
              const session = await api<Session>("/api/auth/signup", {
                method: "POST",
                anonymous: true,
                body: { email, password, ...profileBody(fields) },
              });
              auth.signIn(session);
              router.replace("/chat");
            } catch (error) {
              toast.error(error instanceof ApiError ? error.message : "Could not create the account.");
              setBusy(false);
            }
          }}
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="label" htmlFor="email">
                Email
              </label>
              <input
                id="email"
                type="email"
                required
                autoComplete="email"
                className="input"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </div>
            <div>
              <label className="label" htmlFor="password">
                Password <span className="font-normal text-stone-500">(8+ characters)</span>
              </label>
              <input
                id="password"
                type="password"
                required
                minLength={8}
                autoComplete="new-password"
                className="input"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </div>
          </div>
        </ProfileForm>
        <p className="mt-6 text-sm text-stone-600">
          Already have an account?{" "}
          <Link href="/login" className="font-medium text-brand-700 hover:underline">
            Sign in
          </Link>
        </p>
      </div>
    </main>
  );
}
