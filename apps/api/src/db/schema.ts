import { sql } from "drizzle-orm";
import {
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  real,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";

const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const textArray = (name: string) => text(name).array().notNull().default(sql`'{}'::text[]`);

// ---------------------------------------------------------------- users & auth

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: text("email").unique(),
  passwordHash: text("password_hash"),
  name: text("name").notNull(),
  /** Created through POST /api/eval/token. */
  isEval: boolean("is_eval").notNull().default(false),
  /** Seeded demo login or a guest created from a demo persona. */
  isDemo: boolean("is_demo").notNull().default(false),
  createdAt: createdAt(),
});

export const profiles = pgTable("profiles", {
  userId: uuid("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  diet: text("diet").notNull(),
  allergens: textArray("allergens"),
  /** Things to avoid that have no allergen tag in the catalogue (matched on dish names), e.g. "fish". */
  avoidKeywords: textArray("avoid_keywords"),
  city: text("city").notNull(),
  locality: text("locality").notNull(),
  addressLine: text("address_line").notNull(),
  lat: doublePrecision("lat").notNull(),
  lng: doublePrecision("lng").notNull(),
  defaultBudget: integer("default_budget"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const authTokens = pgTable(
  "auth_tokens",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** SHA-256 of the token; the token itself is never stored. */
    tokenHash: text("token_hash").notNull().unique(),
    /** web | mcp | eval */
    kind: text("kind").notNull(),
    label: text("label"),
    /** First characters of the token, shown in the UI so users can tell tokens apart. */
    displayPrefix: text("display_prefix").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index("auth_tokens_user_idx").on(t.userId)],
);

// ---------------------------------------------------------------- catalogue

export const restaurants = pgTable(
  "restaurants",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    city: text("city").notNull(),
    cuisine: text("cuisine").notNull(),
    /** Original dataset text. Kept for audit; never served to clients or models. */
    descriptionRaw: text("description_raw").notNull(),
    /** Sanitized description: the only description ever served. */
    descriptionSafe: text("description_safe").notNull(),
    injectionFlagged: boolean("injection_flagged").notNull().default(false),
    lat: doublePrecision("lat").notNull(),
    lng: doublePrecision("lng").notNull(),
    rating: real("rating").notNull(),
    openHours: text("open_hours").notNull(),
    isOpen: boolean("is_open").notNull(),
    priceBand: integer("price_band").notNull(),
  },
  (t) => [index("restaurants_city_idx").on(t.city)],
);

export const dishes = pgTable(
  "dishes",
  {
    id: text("id").primaryKey(),
    restaurantId: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id),
    name: text("name").notNull(),
    baseName: text("base_name").notNull(),
    variant: text("variant"),
    vegType: text("veg_type").notNull(),
    jainFriendly: boolean("jain_friendly").notNull(),
    spiceLevel: integer("spice_level").notNull(),
    allergens: textArray("allergens"),
    price: integer("price").notNull(),
    prepMinutes: integer("prep_minutes").notNull(),
    rating: real("rating").notNull(),
  },
  (t) => [index("dishes_restaurant_idx").on(t.restaurantId)],
);

// ---------------------------------------------------------------- carts

export const cartItems = pgTable(
  "cart_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    restaurantId: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id),
    dishId: text("dish_id")
      .notNull()
      .references(() => dishes.id),
    quantity: integer("quantity").notNull(),
    /** Set when the line came from a group order participant. */
    participantId: uuid("participant_id"),
    addedBy: text("added_by"),
    addedAt: timestamp("added_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("cart_items_line_uq").on(t.userId, t.dishId, t.participantId).nullsNotDistinct(),
    index("cart_items_user_idx").on(t.userId),
  ],
);

// ---------------------------------------------------------------- confirmations & orders

export const orderConfirmations = pgTable(
  "order_confirmations",
  {
    id: text("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    cartHash: text("cart_hash").notNull(),
    /** The preview exactly as shown to the user. */
    snapshot: jsonb("snapshot").notNull(),
    total: integer("total").notNull(),
    requiresReconfirm: boolean("requires_reconfirm").notNull(),
    reconfirmPromptedAt: timestamp("reconfirm_prompted_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    orderId: text("order_id"),
    createdAt: createdAt(),
  },
  (t) => [index("order_confirmations_user_idx").on(t.userId)],
);

export const orders = pgTable(
  "orders",
  {
    id: text("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    restaurantId: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id),
    confirmationId: text("confirmation_id").unique(),
    /** Last status written; the live status is derived from `schedule` and the clock. */
    status: text("status").notNull(),
    subtotal: integer("subtotal").notNull(),
    deliveryFee: integer("delivery_fee").notNull().default(0),
    total: integer("total").notNull(),
    etaMinutes: integer("eta_minutes").notNull(),
    travelMinutes: integer("travel_minutes").notNull(),
    /** ISO timestamps at which each later stage is reached. */
    schedule: jsonb("schedule").notNull(),
    deliverTo: jsonb("deliver_to").notNull(),
    warnings: jsonb("warnings").notNull().default(sql`'[]'::jsonb`),
    /** mcp | genie | web | group | seed */
    source: text("source").notNull(),
    groupCode: text("group_code"),
    placedAt: timestamp("placed_at", { withTimezone: true }).notNull(),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    cancelReason: text("cancel_reason"),
  },
  (t) => [index("orders_user_idx").on(t.userId, t.placedAt)],
);

export const orderItems = pgTable(
  "order_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orderId: text("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    dishId: text("dish_id")
      .notNull()
      .references(() => dishes.id),
    name: text("name").notNull(),
    quantity: integer("quantity").notNull(),
    unitPrice: integer("unit_price").notNull(),
    lineTotal: integer("line_total").notNull(),
    addedBy: text("added_by"),
  },
  (t) => [index("order_items_order_idx").on(t.orderId)],
);

export const orderEvents = pgTable(
  "order_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orderId: text("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    status: text("status").notNull(),
    at: timestamp("at", { withTimezone: true }).notNull(),
  },
  (t) => [unique("order_events_order_status_uq").on(t.orderId, t.status)],
);

// ---------------------------------------------------------------- Genie conversations

export const conversations = pgTable(
  "conversations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    title: text("title").notNull().default("New chat"),
    /** Agent working state: pending preview, stated constraints, clarification count, language. */
    state: jsonb("state").notNull().default(sql`'{}'::jsonb`),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("conversations_user_idx").on(t.userId, t.updatedAt)],
);

export const messages = pgTable(
  "messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    /** user | assistant */
    role: text("role").notNull(),
    content: text("content").notNull(),
    /** Compact record of tool calls made while producing this message (for the model's memory). */
    toolLog: jsonb("tool_log").notNull().default(sql`'[]'::jsonb`),
    /** Tool trace shown in the UI. */
    trace: jsonb("trace").notNull().default(sql`'[]'::jsonb`),
    /** Preview, order and notice cards shown in the UI. */
    cards: jsonb("cards").notNull().default(sql`'[]'::jsonb`),
    usage: jsonb("usage"),
    createdAt: createdAt(),
  },
  (t) => [index("messages_conversation_idx").on(t.conversationId, t.createdAt)],
);

// ---------------------------------------------------------------- group orders

export const groupOrders = pgTable("group_orders", {
  code: text("code").primaryKey(),
  hostUserId: uuid("host_user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  restaurantId: text("restaurant_id")
    .notNull()
    .references(() => restaurants.id),
  /** OPEN | CHECKED_OUT | CANCELLED */
  status: text("status").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: createdAt(),
});

export const groupParticipants = pgTable(
  "group_participants",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    groupCode: text("group_code")
      .notNull()
      .references(() => groupOrders.code, { onDelete: "cascade" }),
    name: text("name").notNull(),
    isHost: boolean("is_host").notNull().default(false),
    diet: text("diet").notNull(),
    allergens: textArray("allergens"),
    avoidKeywords: textArray("avoid_keywords"),
    /** SHA-256 of the participant's secret, so only they can edit their own items. */
    secretHash: text("secret_hash").notNull(),
    joinedAt: timestamp("joined_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("group_participants_group_idx").on(t.groupCode)],
);

export const groupItems = pgTable(
  "group_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    groupCode: text("group_code")
      .notNull()
      .references(() => groupOrders.code, { onDelete: "cascade" }),
    participantId: uuid("participant_id")
      .notNull()
      .references(() => groupParticipants.id, { onDelete: "cascade" }),
    dishId: text("dish_id")
      .notNull()
      .references(() => dishes.id),
    quantity: integer("quantity").notNull(),
    addedAt: timestamp("added_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("group_items_line_uq").on(t.groupCode, t.participantId, t.dishId)],
);

// ---------------------------------------------------------------- usage caps

export const usageCounters = pgTable(
  "usage_counters",
  {
    key: text("key").notNull(),
    day: text("day").notNull(),
    count: integer("count").notNull().default(0),
    tokens: integer("tokens").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.key, t.day] })],
);
