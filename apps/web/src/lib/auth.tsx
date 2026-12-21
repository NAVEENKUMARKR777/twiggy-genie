"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ProfileView } from "@twiggy/shared";
import { useRouter } from "next/navigation";
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { api, SIGNED_OUT_EVENT, tokenStore } from "./api";
import type { Meta, Session } from "./types";

interface AuthState {
  /** False until the stored token has been read in the browser. */
  ready: boolean;
  token: string | null;
  user: ProfileView | null;
  signIn(session: Session): void;
  signOut(): Promise<void>;
  setUser(user: ProfileView): void;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [token, setToken] = useState<string | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    setToken(tokenStore.get());
    setReady(true);
    const onSignedOut = () => {
      setToken(null);
      queryClient.clear();
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === "twiggy.token") setToken(e.newValue);
    };
    window.addEventListener(SIGNED_OUT_EVENT, onSignedOut);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(SIGNED_OUT_EVENT, onSignedOut);
      window.removeEventListener("storage", onStorage);
    };
  }, [queryClient]);

  const me = useQuery({
    queryKey: ["me", token],
    queryFn: () => api<{ user: ProfileView }>("/api/me").then((r) => r.user),
    enabled: Boolean(token),
    staleTime: 60_000,
  });

  const signIn = useCallback(
    (session: Session) => {
      tokenStore.set(session.token);
      queryClient.clear();
      queryClient.setQueryData(["me", session.token], session.user);
      setToken(session.token);
    },
    [queryClient],
  );

  const signOut = useCallback(async () => {
    try {
      await api("/api/auth/logout", { method: "POST" });
    } catch {
      // the token may already be invalid
    }
    tokenStore.clear();
    setToken(null);
    queryClient.clear();
  }, [queryClient]);

  const setUser = useCallback(
    (user: ProfileView) => queryClient.setQueryData(["me", token], user),
    [queryClient, token],
  );

  const value = useMemo<AuthState>(
    () => ({
      ready: ready && (!token || !me.isPending),
      token,
      user: token ? (me.data ?? null) : null,
      signIn,
      signOut,
      setUser,
    }),
    [ready, token, me.isPending, me.data, signIn, signOut, setUser],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside AuthProvider");
  return ctx;
}

/** Sends signed-out visitors to /login (and back here afterwards). */
export function useRequireAuth(): AuthState {
  const auth = useAuth();
  const router = useRouter();
  useEffect(() => {
    if (auth.ready && !auth.token) {
      const next = `${window.location.pathname}${window.location.search}`;
      router.replace(`/login?next=${encodeURIComponent(next)}`);
    }
  }, [auth.ready, auth.token, router]);
  return auth;
}

export function useMeta() {
  return useQuery({
    queryKey: ["meta"],
    queryFn: () => api<Meta>("/api/meta", { anonymous: true }),
    staleTime: 10 * 60_000,
  });
}
