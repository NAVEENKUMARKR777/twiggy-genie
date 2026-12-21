"use client";

import { LogOut, Receipt, Sparkles, UserRound } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import type { ReactNode } from "react";
import { useAuth } from "@/lib/auth";
import { cx } from "@/lib/format";

const LINKS = [
  { href: "/chat", label: "Genie", icon: Sparkles },
  { href: "/orders", label: "Orders", icon: Receipt },
  { href: "/profile", label: "Profile", icon: UserRound },
];

export function Logo() {
  return (
    <Link href="/" className="flex items-center gap-2 font-semibold text-stone-900">
      <span className="grid size-8 place-items-center rounded-lg bg-brand-600 text-white">
        <Sparkles className="size-4" aria-hidden />
      </span>
      <span>
        Twiggy <span className="text-brand-600">Genie</span>
      </span>
    </Link>
  );
}

export function AppHeader({ children }: { children?: ReactNode }) {
  const { user, signOut } = useAuth();
  const pathname = usePathname();
  const router = useRouter();
  return (
    <header className="sticky top-0 z-30 border-b border-stone-200 bg-white/90 backdrop-blur">
      <div className="mx-auto flex h-14 max-w-7xl items-center gap-3 px-3 sm:px-4">
        {children}
        <Logo />
        <nav className="ml-auto flex items-center gap-1" aria-label="Main">
          {LINKS.map(({ href, label, icon: Icon }) => (
            <Link
              key={href}
              href={href}
              className={cx(
                "flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-sm font-medium",
                pathname.startsWith(href)
                  ? "bg-brand-50 text-brand-700"
                  : "text-stone-600 hover:bg-stone-100 hover:text-stone-900",
              )}
            >
              <Icon className="size-4" aria-hidden />
              <span className="hidden sm:inline">{label}</span>
            </Link>
          ))}
          {user && (
            <button
              type="button"
              className="icon-btn"
              title={`Sign out ${user.name}`}
              aria-label="Sign out"
              onClick={async () => {
                await signOut();
                router.push("/login");
              }}
            >
              <LogOut className="size-4" />
            </button>
          )}
        </nav>
      </div>
    </header>
  );
}

export function FullPageSpinner() {
  return (
    <div className="grid min-h-[60vh] place-items-center text-stone-400" role="status">
      <span className="size-6 animate-spin rounded-full border-2 border-stone-300 border-t-brand-600" />
      <span className="sr-only">Loading</span>
    </div>
  );
}
