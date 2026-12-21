"use client";

import { useQuery } from "@tanstack/react-query";
import type { OrderView } from "@twiggy/shared";
import { ChevronRight, Receipt } from "lucide-react";
import Link from "next/link";
import { AppHeader, FullPageSpinner } from "@/components/AppHeader";
import { OrderTracker } from "@/components/OrderTracker";
import { api } from "@/lib/api";
import { useRequireAuth } from "@/lib/auth";
import { cx, dateTime, rupees } from "@/lib/format";

const ACTIVE = new Set(["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY"]);

export default function OrdersPage() {
  const auth = useRequireAuth();
  const orders = useQuery({
    queryKey: ["orders"],
    queryFn: () => api<{ orders: OrderView[] }>("/api/orders?limit=30").then((r) => r.orders),
    enabled: Boolean(auth.token),
  });

  const active = orders.data?.filter((o) => ACTIVE.has(o.status)) ?? [];
  const past = orders.data?.filter((o) => !ACTIVE.has(o.status)) ?? [];

  return (
    <>
      <AppHeader />
      <main className="mx-auto max-w-3xl space-y-8 px-4 py-8">
        <h1 className="text-2xl font-semibold">Your orders</h1>
        {(!auth.ready || orders.isPending) && <FullPageSpinner />}

        {active.length > 0 && (
          <section className="space-y-3">
            <h2 className="text-sm font-semibold tracking-wide text-stone-500 uppercase">On the way</h2>
            {active.map((o) => (
              <OrderTracker key={o.order_id} order={o} />
            ))}
          </section>
        )}

        {orders.data && orders.data.length === 0 && (
          <div className="card flex flex-col items-center gap-2 p-10 text-center text-stone-500">
            <Receipt className="size-8 text-stone-300" aria-hidden />
            <p>No orders yet.</p>
            <Link href="/chat" className="btn btn-primary mt-2">
              Order with Genie
            </Link>
          </div>
        )}

        {past.length > 0 && (
          <section>
            <h2 className="mb-3 text-sm font-semibold tracking-wide text-stone-500 uppercase">Past orders</h2>
            <ul className="card divide-y divide-stone-100">
              {past.map((o) => (
                <li key={o.order_id}>
                  <Link
                    href={`/orders/${encodeURIComponent(o.order_id)}`}
                    className="flex items-center gap-3 px-4 py-3 hover:bg-stone-50"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="font-medium text-stone-900">{o.restaurant.name}</p>
                      <p className="truncate text-xs text-stone-500">
                        {dateTime(o.placed_at)} · {o.items.map((i) => `${i.quantity} × ${i.name}`).join(", ")}
                      </p>
                    </div>
                    <div className="text-right">
                      <p className="text-sm font-medium">{rupees(o.total)}</p>
                      <p
                        className={cx(
                          "text-xs",
                          o.status === "CANCELLED" ? "text-red-600" : "text-green-700",
                        )}
                      >
                        {o.status_label}
                      </p>
                    </div>
                    <ChevronRight className="size-4 text-stone-400" aria-hidden />
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        )}
      </main>
    </>
  );
}
