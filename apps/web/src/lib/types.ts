import type {
  Allergen,
  Diet,
  Locality,
  OrderPreview,
  OrderView,
  ProfileView,
  StoredChatMessage,
} from "@twiggy/shared";

export interface Session {
  token: string;
  expires_at: string;
  user: ProfileView;
}

export interface DemoPersona {
  key: string;
  name: string;
  email: string;
  blurb: string;
  diet: Diet;
  allergens: Allergen[];
  city: string;
  locality: string;
  default_budget: number | null;
}

export interface Meta {
  cities: string[];
  localities: Record<string, Locality[]>;
  cuisines: string[];
  diets: Array<{ value: Diet; label: string }>;
  allergens: Array<{ value: Allergen; label: string }>;
  high_value_threshold: number;
  demo_personas: DemoPersona[];
  voice: { transcription: boolean; speech: boolean };
  llm: boolean;
}

export interface McpTokenInfo {
  id: string;
  label: string;
  display_prefix: string;
  created_at: string;
  expires_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
}

export interface ConversationDetail {
  conversation: { id: string; title: string; updated_at: string };
  messages: StoredChatMessage[];
  awaiting_confirmation: { total: number; second_confirmation: boolean } | null;
}

export type ChatCard = StoredChatMessage["cards"][number];

/** A pending order preview waiting for the user's yes (one or two of them above ₹2,000). */
export interface PendingConfirmation {
  confirmation_id: string;
  total: number;
  requires_reconfirmation: boolean;
  /** The first yes was given; one more is needed. */
  second: boolean;
}

export type { OrderPreview, OrderView };
