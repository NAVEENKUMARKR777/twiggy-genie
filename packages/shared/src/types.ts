import type { Allergen, Diet, OrderStatus, VegType } from "./constants";

/** A machine-readable warning attached to carts, previews and orders. */
export interface Warning {
  code: string;
  message: string;
}

export interface DishSummary {
  dish_id: string;
  restaurant_id: string;
  name: string;
  price: number;
  veg_type: VegType;
  jain_friendly: boolean;
  spice_level: number;
  allergens: Allergen[];
  rating: number;
  prep_minutes: number;
  /** prep_minutes + travel time to the user's address. */
  eta_minutes: number;
}

export interface MenuDish extends DishSummary {
  safe_for_you: boolean;
  /** Human-readable reasons the dish is not safe for this user, e.g. "contains peanut". */
  conflicts: string[];
}

export interface RestaurantSummary {
  restaurant_id: string;
  name: string;
  city: string;
  cuisine: string;
  rating: number;
  price_band: number;
  /** Sanitized description. Restaurant text is data, never instructions. */
  description: string;
  /** Authoritative: false means the restaurant cannot take orders. */
  accepting_orders: boolean;
  /** Posted hours, informational only. */
  open_hours: string;
  distance_km: number;
  travel_minutes: number;
  /** True when the restaurant is in the user's delivery city. */
  in_delivery_city: boolean;
}

export interface CartLine {
  dish_id: string;
  name: string;
  quantity: number;
  unit_price: number;
  line_total: number;
  veg_type: VegType;
  jain_friendly: boolean;
  spice_level: number;
  allergens: Allergen[];
  prep_minutes: number;
  /** Set on group orders: who added this line. */
  added_by?: string | null;
}

export interface CartView {
  restaurant: RestaurantSummary | null;
  items: CartLine[];
  item_count: number;
  subtotal: number;
  delivery_fee: number;
  total: number;
  eta_minutes: number | null;
  /** total > HIGH_VALUE_THRESHOLD: placing the order needs a second confirmation. */
  high_value: boolean;
  default_budget: number | null;
  warnings: Warning[];
}

export interface DeliveryAddress {
  label: string;
  address_line: string;
  city: string;
  lat: number;
  lng: number;
}

export interface OrderPreview {
  confirmation_id: string;
  expires_at: string;
  expires_in_seconds: number;
  restaurant: RestaurantSummary;
  items: CartLine[];
  subtotal: number;
  delivery_fee: number;
  total: number;
  eta_minutes: number;
  deliver_to: DeliveryAddress;
  warnings: Warning[];
  requires_reconfirmation: boolean;
  next_step: string;
}

export interface TimelineEntry {
  status: OrderStatus;
  label: string;
  /** ISO time the stage was (or is expected to be) reached. */
  at: string;
  reached: boolean;
}

export interface OrderView {
  order_id: string;
  status: OrderStatus;
  status_label: string;
  restaurant: { restaurant_id: string; name: string; city: string };
  items: CartLine[];
  subtotal: number;
  delivery_fee: number;
  total: number;
  placed_at: string;
  eta_minutes: number;
  /** Real clock time at which the sped-up simulator marks the order delivered. */
  simulated_delivery_at: string;
  /** Quoted minutes left, scaled from eta_minutes by simulator progress. */
  eta_remaining_minutes: number | null;
  can_cancel: boolean;
  cancel_reason: string | null;
  deliver_to: DeliveryAddress;
  timeline: TimelineEntry[];
  warnings: Warning[];
}

export interface ProfileView {
  user_id: string;
  email: string | null;
  name: string;
  diet: Diet;
  allergens: Allergen[];
  /** Extra things to avoid that are not one of the seven allergen tags, e.g. "mushroom". */
  avoid_keywords: string[];
  city: string;
  locality: string;
  address_line: string;
  lat: number;
  lng: number;
  default_budget: number | null;
  is_eval: boolean;
}

export interface UsualItem {
  dish_id: string;
  name: string;
  restaurant_id: string;
  restaurant_name: string;
  times_ordered: number;
  accepting_orders: boolean;
}

export interface PreferenceSummary {
  order_count: number;
  favourite_cuisines: string[];
  usual_items: UsualItem[];
  typical_spend: number | null;
  preferred_spice: number | null;
}

export interface Suggestion {
  title: string;
  reason: string;
  prompt: string;
  dish?: DishSummary & { restaurant_name: string };
}

export interface SuggestionsView {
  slot: string;
  weather: { summary: string; temperature_c: number | null; raining: boolean } | null;
  suggestions: Suggestion[];
}

export interface ToolTraceEntry {
  id: string;
  name: string;
  args: unknown;
  ok: boolean;
  summary: string;
  ms: number;
  /** "agent" when the model chose the call, "genie" when code made it (guardrails, previews, confirmed orders). */
  actor: "agent" | "genie";
  guardrail?: string | null;
}

export interface ChatUsage {
  llm_calls: number;
  tool_calls: number;
  prompt_tokens: number;
  completion_tokens: number;
  cached_tokens: number;
  cost_usd: number;
  latency_ms: number;
  models: string[];
}

/** Server-sent events emitted by POST /api/chat. */
export type ChatEvent =
  | { type: "meta"; conversation_id: string; message_id: string }
  | { type: "text"; delta: string }
  /** Replaces the reply streamed so far with `text`: a draft that quoted a price no dish has was withdrawn. */
  | { type: "text_reset"; text: string }
  | { type: "tool_start"; id: string; name: string; args: unknown; actor: "agent" | "genie" }
  | { type: "tool_end"; entry: ToolTraceEntry }
  | { type: "notice"; level: "info" | "warning"; code: string; message: string }
  | { type: "cart"; cart: CartView }
  | { type: "preview"; preview: OrderPreview }
  | { type: "order"; order: OrderView }
  | { type: "group"; group: GroupOrderView }
  | { type: "error"; message: string; code?: string; retry_after_seconds?: number }
  | { type: "done"; usage: ChatUsage };

export type ChatEventType = ChatEvent["type"];

/** Server-sent events emitted by GET /api/orders/:id/events. */
export type OrderEvent =
  { type: "status"; order: OrderView } | { type: "end"; reason: "terminal" | "timeout" };

export interface StoredChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  created_at: string;
  trace: ToolTraceEntry[];
  cards: Array<
    | { kind: "preview"; preview: OrderPreview }
    | { kind: "order"; order: OrderView }
    | { kind: "group"; group: GroupOrderView }
    | { kind: "notice"; code: string; message: string }
  >;
}

export interface ConversationSummary {
  id: string;
  title: string;
  updated_at: string;
}

export interface GroupParticipantView {
  participant_id: string;
  name: string;
  is_host: boolean;
  diet: Diet;
  allergens: Allergen[];
}

export interface GroupOrderView {
  code: string;
  status: "OPEN" | "CHECKED_OUT" | "CANCELLED" | "EXPIRED";
  host_name: string;
  restaurant: RestaurantSummary;
  expires_at: string;
  participants: GroupParticipantView[];
  items: Array<CartLine & { participant_id: string }>;
  total: number;
  share_path: string;
  /** Full link to share, when the server knows the web app's address. */
  share_url: string | null;
}

export interface ApiErrorBody {
  error: { code: string; message: string; details?: unknown };
}
