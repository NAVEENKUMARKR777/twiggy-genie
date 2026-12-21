"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type CartView, DIET_LABELS, type OrderView } from "@twiggy/shared";
import { Menu, SendHorizontal, ShoppingBag, Square, Volume2, VolumeX, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { type FormEvent, type KeyboardEvent, useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { ApiError, api } from "@/lib/api";
import { useMeta, useRequireAuth } from "@/lib/auth";
import { cx, rupees } from "@/lib/format";
import { useGenieChat } from "@/lib/useGenieChat";
import { speak, stopSpeaking } from "@/lib/voice";
import { AppHeader, FullPageSpinner } from "./AppHeader";
import { CartPanel } from "./CartPanel";
import { ChatMessage } from "./ChatMessage";
import { ConversationList } from "./ConversationList";
import { SuggestionChips } from "./SuggestionChips";
import { VoiceButton } from "./VoiceButton";

const EXAMPLES = [
  "Something spicy under ₹300, delivered in 30 min",
  "Mera usual order kar do",
  "Paneer biryani for 4 people",
  "Start a group order from a South Indian place",
];

export function ChatScreen({ routeId }: { routeId?: string }) {
  const auth = useRequireAuth();
  const meta = useMeta();
  const router = useRouter();
  const queryClient = useQueryClient();
  const [input, setInput] = useState("");
  const [speakReplies, setSpeakReplies] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [cartOpen, setCartOpen] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const speakRef = useRef(speakReplies);
  speakRef.current = speakReplies;

  const chat = useGenieChat({
    onConversation: (id) => window.history.replaceState(null, "", `/chat/${id}`),
    onReplyDone: (text) => {
      if (speakRef.current) void speak(text);
    },
  });

  const cart = useQuery({
    queryKey: ["cart"],
    queryFn: () => api<CartView>("/api/cart"),
    enabled: Boolean(auth.token),
  });

  useEffect(() => setSpeakReplies(window.localStorage.getItem("twiggy.speak") === "1"), []);

  // Follow the URL: /chat starts fresh, /chat/<id> opens a saved conversation.
  const { conversationId, load, reset, send } = chat;
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a route change (or sign-in) should load or reset
  useEffect(() => {
    if (!auth.token) return;
    if ((routeId ?? null) === conversationId) return;
    if (routeId) {
      load(routeId).catch((error) => {
        toast.error(error instanceof ApiError ? error.message : "Could not open that conversation.");
        router.replace("/chat");
      });
    } else {
      reset();
    }
  }, [routeId, auth.token]);

  // /chat?send=… (from the group page and other shortcuts) sends that message once.
  useEffect(() => {
    if (!auth.token) return;
    const params = new URLSearchParams(window.location.search);
    const text = params.get("send");
    if (!text) return;
    window.history.replaceState(null, "", window.location.pathname);
    void send(text);
  }, [auth.token, send]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll down whenever the messages change
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, [chat.messages]);

  const submit = useCallback(
    (text: string) => {
      if (!text.trim() || chat.streaming) return;
      stopSpeaking();
      setInput("");
      void send(text);
    },
    [chat.streaming, send],
  );

  const onOrderStatus = useCallback(
    (messageId: string, order: OrderView) => {
      const at = new Date().toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });
      chat.addStatusLine(messageId, `${order.order_id}: ${order.status_label} · ${at}`);
    },
    [chat.addStatusLine],
  );

  async function changeQuantity(dishId: string, quantity: number) {
    try {
      const res = await api<{ cart: CartView }>(`/api/cart/items/${dishId}`, {
        method: "PATCH",
        body: { quantity },
      });
      queryClient.setQueryData(["cart"], res.cart);
    } catch (error) {
      toast.error(error instanceof ApiError ? error.message : "Could not update the cart.");
    }
  }

  async function clearCart() {
    if (!window.confirm("Empty the cart?")) return;
    try {
      queryClient.setQueryData(["cart"], await api<CartView>("/api/cart", { method: "DELETE" }));
    } catch {
      toast.error("Could not empty the cart.");
    }
  }

  function newChat() {
    setSidebarOpen(false);
    reset();
    if (window.location.pathname !== "/chat") router.push("/chat");
  }

  if (!auth.ready || !auth.token) return <FullPageSpinner />;
  const user = auth.user;
  const cartData = cart.data;
  const empty = chat.messages.length === 0 && !chat.loading;

  const cartPanel = (
    <CartPanel
      cart={cartData}
      busy={chat.streaming}
      onQuantity={changeQuantity}
      onClear={clearCart}
      onCheckout={() => {
        setCartOpen(false);
        submit("Show me the order preview");
      }}
    />
  );

  return (
    <div className="flex h-dvh flex-col">
      <AppHeader>
        <button
          type="button"
          className="icon-btn lg:hidden"
          aria-label="Conversations"
          onClick={() => setSidebarOpen(true)}
        >
          <Menu className="size-5" />
        </button>
      </AppHeader>

      <div className="mx-auto flex min-h-0 w-full max-w-7xl flex-1">
        {/* Conversations */}
        <aside className="hidden w-64 shrink-0 border-r border-stone-200 bg-white lg:block">
          <ConversationList
            activeId={chat.conversationId}
            onNew={newChat}
            onDeleted={(id) => id === chat.conversationId && newChat()}
          />
        </aside>
        {sidebarOpen && (
          <div className="fixed inset-0 z-40 flex lg:hidden">
            <button
              type="button"
              className="absolute inset-0 bg-stone-900/30"
              aria-label="Close"
              onClick={() => setSidebarOpen(false)}
            />
            <aside className="relative w-72 bg-white shadow-xl">
              <ConversationList
                activeId={chat.conversationId}
                onNew={newChat}
                onDeleted={(id) => id === chat.conversationId && newChat()}
                onNavigate={() => setSidebarOpen(false)}
              />
            </aside>
          </div>
        )}

        {/* Chat */}
        <main className="flex min-w-0 flex-1 flex-col">
          <div ref={scrollRef} className="flex-1 overflow-y-auto">
            <div className="mx-auto max-w-3xl space-y-5 px-4 py-6">
              {chat.loading && <FullPageSpinner />}
              {empty && (
                <div className="flex flex-col items-center gap-5 pt-6 text-center">
                  <div>
                    <h1 className="text-2xl font-semibold text-stone-900">
                      {user ? `Hi ${user.name.split(" ")[0]}, hungry?` : "Hungry?"}
                    </h1>
                    <p className="mt-1 text-sm text-stone-500">
                      Tell Genie what you feel like, in English or Hinglish. It previews every order and waits
                      for your yes.
                    </p>
                    {user && (
                      <p className="mt-3 flex flex-wrap justify-center gap-1.5">
                        <span className="chip">{DIET_LABELS[user.diet]}</span>
                        {user.allergens.map((a) => (
                          <span key={a} className="chip">
                            no {a.replace("_", " ")}
                          </span>
                        ))}
                        <span className="chip">
                          {user.locality}, {user.city}
                        </span>
                        {user.default_budget !== null && (
                          <span className="chip">usually ≤ {rupees(user.default_budget)}</span>
                        )}
                      </p>
                    )}
                  </div>
                  <SuggestionChips onPick={submit} disabled={chat.streaming} />
                  <div className="flex flex-wrap justify-center gap-2">
                    {EXAMPLES.map((e) => (
                      <button
                        key={e}
                        type="button"
                        className="chip px-3 py-1 hover:border-brand-300 hover:bg-brand-50"
                        onClick={() => submit(e)}
                      >
                        {e}
                      </button>
                    ))}
                  </div>
                  {meta.data && !meta.data.llm && (
                    <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
                      Genie's language model is not configured on this server. The MCP endpoint still works.
                    </p>
                  )}
                </div>
              )}
              {chat.messages.map((m) => (
                <ChatMessage
                  key={m.id}
                  message={m}
                  pending={chat.pending}
                  placed={chat.placed}
                  busy={chat.streaming}
                  onSend={submit}
                  onOrderStatus={onOrderStatus}
                />
              ))}
            </div>
          </div>

          {/* Composer */}
          <div className="border-t border-stone-200 bg-white">
            <form
              className="mx-auto flex max-w-3xl items-end gap-2 px-4 py-3"
              onSubmit={(e: FormEvent) => {
                e.preventDefault();
                submit(input);
              }}
            >
              <VoiceButton
                serverTranscription={Boolean(meta.data?.voice.transcription)}
                disabled={chat.streaming}
                onText={(text) => submit(text)}
              />
              <label htmlFor="composer" className="sr-only">
                Message Genie
              </label>
              <textarea
                id="composer"
                ref={inputRef}
                rows={1}
                value={input}
                maxLength={1000}
                placeholder={
                  chat.pending ? "Reply yes to order, or ask for changes…" : "What would you like to eat?"
                }
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e: KeyboardEvent<HTMLTextAreaElement>) => {
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    submit(input);
                  }
                }}
                className="input max-h-40 min-h-10 flex-1 resize-none py-2.5 [field-sizing:content]"
              />
              <button
                type="button"
                className={cx("icon-btn", speakReplies && "bg-brand-50 text-brand-700")}
                aria-pressed={speakReplies}
                aria-label={speakReplies ? "Stop reading replies aloud" : "Read replies aloud"}
                title={speakReplies ? "Replies are read aloud" : "Read replies aloud"}
                onClick={() => {
                  const next = !speakReplies;
                  setSpeakReplies(next);
                  window.localStorage.setItem("twiggy.speak", next ? "1" : "0");
                  if (!next) stopSpeaking();
                }}
              >
                {speakReplies ? <Volume2 className="size-5" /> : <VolumeX className="size-5" />}
              </button>
              {chat.streaming ? (
                <button type="button" className="btn btn-secondary" onClick={chat.stop} aria-label="Stop">
                  <Square className="size-4 fill-current" />
                </button>
              ) : (
                <button type="submit" className="btn btn-primary" disabled={!input.trim()} aria-label="Send">
                  <SendHorizontal className="size-4" />
                </button>
              )}
            </form>
          </div>
        </main>

        {/* Live cart */}
        <aside className="hidden w-80 shrink-0 border-l border-stone-200 bg-white xl:block">
          {cartPanel}
        </aside>
      </div>

      {/* Cart on small screens */}
      {cartData && cartData.items.length > 0 && (
        <button
          type="button"
          className="fixed right-4 bottom-20 z-30 flex items-center gap-2 rounded-full bg-stone-900 px-4 py-2.5 text-sm font-medium text-white shadow-lg xl:hidden"
          onClick={() => setCartOpen(true)}
        >
          <ShoppingBag className="size-4" aria-hidden />
          {cartData.item_count} · {rupees(cartData.total)}
        </button>
      )}
      {cartOpen && (
        <div className="fixed inset-0 z-40 flex justify-end xl:hidden">
          <button
            type="button"
            className="absolute inset-0 bg-stone-900/30"
            aria-label="Close cart"
            onClick={() => setCartOpen(false)}
          />
          <div className="relative flex h-full w-full max-w-sm flex-col bg-white shadow-xl">
            <button
              type="button"
              className="icon-btn absolute top-2 right-2 z-10"
              aria-label="Close cart"
              onClick={() => setCartOpen(false)}
            >
              <X className="size-4" />
            </button>
            {cartPanel}
          </div>
        </div>
      )}
    </div>
  );
}
