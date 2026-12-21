"use client";

import { useQuery } from "@tanstack/react-query";
import type { OrderView } from "@twiggy/shared";
import { ChevronLeft } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { AppHeader, FullPageSpinner } from "@/components/AppHeader";
import { OrderTracker } from "@/components/OrderTracker";
import { ApiError, api } from "@/lib/api";
import { useRequireAuth } from "@/lib/auth";

export default function OrderPage() {
  const { id } = useParams<{ id: string }>();
  const auth = useRequireAuth();
  const order = useQuery({
    queryKey: ["order", id],
    queryFn: () => api<OrderView>(`/api/orders/${encodeURIComponent(id)}`),
    enabled: Boolean(auth.token),
  });

  return (
    <>
      <AppHeader />
      <main className="mx-auto max-w-2xl space-y-5 px-4 py-8">
        <Link
          href="/orders"
          className="inline-flex items-center gap-1 text-sm text-stone-600 hover:text-stone-900"
        >
          <ChevronLeft className="size-4" aria-hidden /> All orders
        </Link>
        {order.isPending && <FullPageSpinner />}
        {order.error && (
          <p className="card p-6 text-sm text-stone-600">
            {order.error instanceof ApiError && order.error.status === 404
              ? "No such order."
              : "Could not load this order."}
          </p>
        )}
        {order.data && <OrderTracker order={order.data} detailed />}
      </main>
    </>
  );
}
