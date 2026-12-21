"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  type Allergen,
  type CartLine,
  DIET_LABELS,
  type Diet,
  type GroupOrderView,
  type MenuDish,
} from "@twiggy/shared";
import { Check, Clock, Copy, LoaderCircle, Minus, Plus, ShieldCheck, Users } from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { type FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Logo } from "@/components/AppHeader";
import { AllergenChips, Spice, VegMark } from "@/components/DishMeta";
import { groupLink } from "@/components/GroupShareCard";
import { ApiError, api, apiUrl } from "@/lib/api";
import { useAuth, useMeta } from "@/lib/auth";
import { clockTime, cx, rupees } from "@/lib/format";

interface Seat {
  participant_id: string;
  secret: string;
  name: string;
  host?: boolean;
}

const seatKey = (code: string) => `twiggy.group.${code}`;

function readSeat(code: string): Seat | null {
  try {
    const raw = window.localStorage.getItem(seatKey(code));
    return raw ? (JSON.parse(raw) as Seat) : null;
  } catch {
    return null;
  }
}

const STATUS_TEXT: Record<GroupOrderView["status"], string> = {
  OPEN: "Open",
  CHECKED_OUT: "The host has checked out this group order.",
  CANCELLED: "The host cancelled this group order.",
  EXPIRED: "This group order link has expired.",
};

export default function GroupPage() {
  const params = useParams<{ code: string }>();
  const code = params.code.toUpperCase();
  const auth = useAuth();
  const router = useRouter();
  const queryClient = useQueryClient();
  const [seat, setSeat] = useState<Seat | null>(null);
  const [claimed, setClaimed] = useState(false);
  const header = seat ? { "X-Group-Participant": `${seat.participant_id}.${seat.secret}` } : undefined;

  const group = useQuery({
    queryKey: ["group", code],
    queryFn: () =>
      api<{ group: GroupOrderView }>(`/api/groups/${code}`, { anonymous: true }).then((r) => r.group),
  });
  const view = group.data;
  const open = view?.status === "OPEN";

  const saveSeat = useCallback(
    (next: Seat | null) => {
      if (next) window.localStorage.setItem(seatKey(code), JSON.stringify(next));
      else window.localStorage.removeItem(seatKey(code));
      setSeat(next);
    },
    [code],
  );

  useEffect(() => setSeat(readSeat(code)), [code]);

  // A signed-in host opening the link takes the host seat in this browser.
  useEffect(() => {
    if (!auth.ready || !auth.token || claimed || readSeat(code)?.host) return;
    setClaimed(true);
    api<{ participant: Seat }>(`/api/groups/${code}/host`, { method: "POST" })
      .then((r) => saveSeat({ ...r.participant, host: true }))
      .catch(() => {
        // not the host: join like everyone else
      });
  }, [auth.ready, auth.token, claimed, code, saveSeat]);

  // Live updates for everyone on the page.
  useEffect(() => {
    if (!open) return;
    const source = new EventSource(apiUrl(`/api/groups/${code}/events`));
    source.addEventListener("group", (e) => {
      const data = JSON.parse((e as MessageEvent).data) as { group: GroupOrderView };
      queryClient.setQueryData(["group", code], data.group);
    });
    source.addEventListener("end", (e) => {
      const data = JSON.parse((e as MessageEvent).data) as { reason: string };
      if (data.reason === "closed") source.close();
    });
    return () => source.close();
  }, [open, code, queryClient]);

  const menu = useQuery({
    queryKey: ["group-menu", code, seat?.participant_id ?? "visitor"],
    queryFn: () =>
      api<{ dishes: MenuDish[] }>(`/api/groups/${code}/menu`, { anonymous: true, headers: header }).then(
        (r) => r.dishes,
      ),
    enabled: Boolean(view),
  });

  const mine = useMemo(() => {
    const map = new Map<string, number>();
    for (const item of view?.items ?? [])
      if (item.participant_id === seat?.participant_id) map.set(item.dish_id, item.quantity);
    return map;
  }, [view, seat]);

  async function setQuantity(dish: MenuDish, quantity: number) {
    if (!seat) return;
    try {
      const res = await api<{ group: GroupOrderView }>(`/api/groups/${code}/items/${dish.dish_id}`, {
        method: "PUT",
        anonymous: true,
        headers: header,
        body: { quantity },
      });
      queryClient.setQueryData(["group", code], res.group);
    } catch (error) {
      if (error instanceof ApiError && error.code === "GROUP_AUTH") {
        saveSeat(null);
        toast.error("Your seat in this group expired. Join again.");
      } else {
        toast.error(error instanceof ApiError ? error.message : "Could not update your dishes.");
      }
    }
  }

  async function checkout(replace = false) {
    try {
      await api(`/api/groups/${code}/checkout`, { method: "POST", body: { replace_cart: replace } });
      queryClient.invalidateQueries({ queryKey: ["cart"] });
      router.push(`/chat?send=${encodeURIComponent("Preview my group order")}`);
    } catch (error) {
      if (error instanceof ApiError && error.code === "CART_RESTAURANT_CONFLICT") {
        if (window.confirm(`${error.message}\n\nReplace your current cart with the group order?`))
          void checkout(true);
        return;
      }
      toast.error(error instanceof ApiError ? error.message : "Could not check out.");
    }
  }

  if (group.isPending) {
    return (
      <div className="grid min-h-dvh place-items-center">
        <LoaderCircle className="size-6 animate-spin text-stone-400" />
      </div>
    );
  }
  if (!view) {
    return (
      <main className="mx-auto max-w-md px-4 py-16 text-center">
        <Logo />
        <p className="mt-8 text-stone-600">No group order with code {code}.</p>
      </main>
    );
  }

  const byPerson = view.participants.map((p) => ({
    ...p,
    lines: view.items.filter((i) => i.participant_id === p.participant_id),
  }));

  return (
    <div className="min-h-dvh">
      <header className="border-b border-stone-200 bg-white">
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between px-4">
          <Logo />
          <CopyLink link={groupLink(view)} />
        </div>
      </header>

      <main className="mx-auto grid max-w-6xl gap-6 px-4 py-6 lg:grid-cols-[1fr_22rem]">
        <section className="space-y-4">
          <div className="card p-5">
            <p className="flex items-center gap-1.5 text-xs font-medium tracking-wide text-brand-700 uppercase">
              <Users className="size-3.5" aria-hidden /> Group order · {view.code} · hosted by{" "}
              {view.host_name}
            </p>
            <h1 className="mt-1 text-2xl font-semibold">{view.restaurant.name}</h1>
            <p className="mt-1 text-sm text-stone-600">
              {view.restaurant.cuisine} · ★ {view.restaurant.rating.toFixed(1)} · {view.restaurant.city}
              {open && (
                <span className="inline-flex items-center gap-1">
                  {" "}
                  · <Clock className="size-3.5" aria-hidden /> open until {clockTime(view.expires_at)}
                </span>
              )}
            </p>
            {!open && (
              <p className="mt-3 rounded-lg bg-stone-100 px-3 py-2 text-sm text-stone-700">
                {STATUS_TEXT[view.status]}
              </p>
            )}
          </div>

          {open && !seat && (
            <JoinForm
              code={code}
              defaultName={auth.user?.name ?? ""}
              onJoined={saveSeat}
              signedIn={Boolean(auth.token)}
            />
          )}

          {menu.data && (
            <div className="card divide-y divide-stone-100">
              <div className="flex items-center justify-between gap-2 px-4 py-3">
                <h2 className="font-semibold">Menu</h2>
                {seat && (
                  <p className="flex items-center gap-1 text-xs text-stone-500">
                    <ShieldCheck className="size-3.5 text-green-600" aria-hidden /> Checked for {seat.name}
                  </p>
                )}
              </div>
              {menu.data.map((dish) => {
                const qty = mine.get(dish.dish_id) ?? 0;
                const blocked = seat !== null && !dish.safe_for_you;
                return (
                  <div
                    key={dish.dish_id}
                    className={cx("flex items-center gap-3 px-4 py-3", blocked && "opacity-60")}
                  >
                    <VegMark type={dish.veg_type} />
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium">{dish.name}</p>
                      <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-stone-500">
                        <span>{rupees(dish.price)}</span>
                        <span>★ {dish.rating.toFixed(1)}</span>
                        <span>{dish.prep_minutes} min prep</span>
                        <Spice level={dish.spice_level} />
                        <AllergenChips allergens={dish.allergens} max={3} />
                      </div>
                      {blocked && (
                        <p className="mt-0.5 text-xs text-red-700">
                          Not for you: {dish.conflicts.join(", ")}
                        </p>
                      )}
                    </div>
                    {seat && open && !blocked && (
                      <div className="flex items-center rounded-lg border border-stone-200">
                        <button
                          type="button"
                          className="grid size-8 place-items-center hover:bg-stone-100 disabled:opacity-30"
                          disabled={qty === 0}
                          aria-label={`One less ${dish.name}`}
                          onClick={() => setQuantity(dish, qty - 1)}
                        >
                          <Minus className="size-3.5" />
                        </button>
                        <span className="w-6 text-center text-sm tabular-nums">{qty}</span>
                        <button
                          type="button"
                          className="grid size-8 place-items-center hover:bg-stone-100"
                          aria-label={`One more ${dish.name}`}
                          onClick={() => setQuantity(dish, qty + 1)}
                        >
                          <Plus className="size-3.5" />
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <aside className="space-y-4 lg:sticky lg:top-4 lg:self-start">
          <div className="card">
            <h2 className="border-b border-stone-100 px-4 py-3 font-semibold">Who's eating</h2>
            <ul className="divide-y divide-stone-100">
              {byPerson.map((p) => (
                <li key={p.participant_id} className="px-4 py-3">
                  <p className="flex items-center justify-between text-sm font-medium">
                    <span>
                      {p.name}
                      {p.is_host && <span className="ml-1 text-xs font-normal text-brand-700">(host)</span>}
                      {p.participant_id === seat?.participant_id && (
                        <span className="ml-1 text-xs font-normal text-stone-500">(you)</span>
                      )}
                    </span>
                    <span className="text-xs font-normal text-stone-500">
                      {DIET_LABELS[p.diet]}
                      {p.allergens.length > 0 && ` · no ${p.allergens.join(", ").replace(/_/g, " ")}`}
                    </span>
                  </p>
                  {p.lines.length > 0 ? (
                    <ul className="mt-1 space-y-0.5 text-xs text-stone-600">
                      {p.lines.map((l: CartLine) => (
                        <li key={l.dish_id} className="flex justify-between">
                          <span>
                            {l.quantity} × {l.name}
                          </span>
                          <span>{rupees(l.line_total)}</span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="mt-1 text-xs text-stone-400">Nothing yet</p>
                  )}
                </li>
              ))}
            </ul>
            <div className="flex justify-between border-t border-stone-100 px-4 py-3 font-semibold">
              <span>Total</span>
              <span>{rupees(view.total)}</span>
            </div>
          </div>

          {open && seat?.host && (
            <div className="card space-y-2 p-4">
              <button
                type="button"
                className="btn btn-primary w-full"
                disabled={view.items.length === 0}
                onClick={() => checkout()}
              >
                Check out with Genie
              </button>
              <p className="text-xs text-stone-500">
                Moves everyone's dishes to your cart. Genie then shows the preview and waits for your yes.
              </p>
            </div>
          )}
          {open && !seat?.host && !auth.token && (
            <p className="text-center text-xs text-stone-500">
              Hosting this?{" "}
              <Link
                href={`/login?next=/group/${code}`}
                className="font-medium text-brand-700 hover:underline"
              >
                Sign in
              </Link>{" "}
              to check out.
            </p>
          )}
        </aside>
      </main>
    </div>
  );
}

function CopyLink({ link }: { link: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="btn btn-secondary btn-sm"
      onClick={async () => {
        await navigator.clipboard.writeText(link);
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }}
    >
      {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
      {copied ? "Link copied" : "Copy link"}
    </button>
  );
}

function JoinForm({
  code,
  defaultName,
  signedIn,
  onJoined,
}: {
  code: string;
  defaultName: string;
  signedIn: boolean;
  onJoined(seat: Seat): void;
}) {
  const meta = useMeta();
  const [name, setName] = useState(defaultName);
  const [diet, setDiet] = useState<Diet>("veg");
  const [allergens, setAllergens] = useState<Allergen[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (defaultName) setName((n) => n || defaultName);
  }, [defaultName]);

  async function join(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await api<{ participant: Seat }>(`/api/groups/${code}/join`, {
        method: "POST",
        anonymous: true,
        body: { name, diet, allergens },
      });
      onJoined(res.participant);
    } catch (error) {
      toast.error(error instanceof ApiError ? error.message : "Could not join.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={join} className="card space-y-4 p-5">
      <div>
        <h2 className="font-semibold">Join this group order</h2>
        <p className="text-sm text-stone-600">
          Your diet and allergies are used to check every dish you add.
        </p>
      </div>
      <div>
        <label className="label" htmlFor="join-name">
          Your name
        </label>
        <input
          id="join-name"
          required
          maxLength={40}
          className="input"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </div>
      <fieldset>
        <legend className="label">Diet</legend>
        <div className="flex flex-wrap gap-2">
          {(meta.data?.diets ?? []).map((d) => (
            <label
              key={d.value}
              className={cx(
                "cursor-pointer rounded-full border px-3 py-1.5 text-sm",
                diet === d.value
                  ? "border-brand-500 bg-brand-50 text-brand-800"
                  : "border-stone-300 bg-white",
              )}
            >
              <input
                type="radio"
                name="join-diet"
                className="sr-only"
                checked={diet === d.value}
                onChange={() => setDiet(d.value)}
              />
              {d.label}
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset>
        <legend className="label">Allergies</legend>
        <div className="flex flex-wrap gap-2">
          {(meta.data?.allergens ?? []).map((a) => {
            const on = allergens.includes(a.value);
            return (
              <label
                key={a.value}
                className={cx(
                  "cursor-pointer rounded-full border px-3 py-1.5 text-sm",
                  on ? "border-red-400 bg-red-50 text-red-800" : "border-stone-300 bg-white",
                )}
              >
                <input
                  type="checkbox"
                  className="sr-only"
                  checked={on}
                  onChange={() =>
                    setAllergens(on ? allergens.filter((x) => x !== a.value) : [...allergens, a.value])
                  }
                />
                {a.label}
              </label>
            );
          })}
        </div>
      </fieldset>
      <button type="submit" className="btn btn-primary" disabled={busy}>
        {busy && <LoaderCircle className="size-4 animate-spin" />} Join
      </button>
      {!signedIn && <p className="text-xs text-stone-500">No account needed.</p>}
    </form>
  );
}
