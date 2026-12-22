# Architecture

Twiggy Genie has three parts that share one codebase and one set of rules:

1. **Twiggy Commerce API**: Express + Postgres. Covers restaurants, menus, carts, orders, group orders and a lifecycle simulator.
2. **Twiggy MCP server**: a remote Streamable HTTP endpoint at `/mcp` with one bearer token per user. It exposes the eight contract tools plus a few extras.
3. **Genie**: the web agent (Next.js). It orders through **the same MCP tools**, driven by Groq tool calling.

Every guardrail lives in the services behind the tools. That makes it impossible for any client to skip one: Claude Desktop, Cursor, the hidden test harness and Genie itself all meet the same checks.

```mermaid
flowchart LR
  subgraph Clients
    W["Genie web app<br/>Next.js on Vercel"]
    X["Any MCP client<br/>Claude, Cursor, Inspector, test harness"]
  end
  subgraph API["Express API (Vercel function or container)"]
    REST["REST /api/*"]
    CHAT["/api/chat (SSE)"]
    MCP["/mcp<br/>Streamable HTTP, stateless"]
    AGENT["Genie runtime"]
    SVC["Services<br/>catalog · cart · orders · groups · memory · suggestions"]
    DOM["Domain rules<br/>diet · allergens · budget · injection · ETA · lifecycle"]
  end
  DB[("Postgres<br/>Neon")]
  GROQ["Groq API"]
  W -- "Bearer" --> REST
  W -- "Bearer, SSE" --> CHAT
  X -- "Bearer" --> MCP
  CHAT --> AGENT
  AGENT -- "in-process MCP client" --> MCP
  AGENT --> GROQ
  MCP --> SVC
  REST --> SVC
  SVC --> DOM
  SVC --> DB
```

Genie uses the MCP endpoint through an in-process MCP `Client`. Its transport hands each request straight to the MCP handler along with the user's auth info, so there is no network hop. Genie still gets exactly what an external client gets: the same schemas, the same errors and the same guardrails.

## Code map

| Path                     | What lives there                                                                                                                                                                                                                                                                                                                      |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/api/src/domain/`   | Pure rules, all unit-tested:<br>• diet strictness (jain ⊂ veg ⊂ eggetarian ⊂ nonveg), allergen tags plus name keywords<br>• ETA (haversine × 1.3 road factor at 25 km/h, plus prep)<br>• the injection sanitizer<br>• the order lifecycle<br>• constraint extraction from English, Hinglish and Devanagari<br>• the yes/no classifier |
| `apps/api/src/services/` | Shared by REST and MCP: catalog snapshot, auth tokens, cart, orders (preview, place, track, cancel), group orders, preference memory, suggestions, weather.                                                                                                                                                                           |
| `apps/api/src/mcp/`      | Tool definitions with zod input and output schemas, annotations and server instructions. A stateless handler is built per request for the authenticated user.                                                                                                                                                                         |
| `apps/api/src/agent/`    | Genie:<br>• Groq router with model fallback<br>• system prompt and per-turn context<br>• tool definitions trimmed for the model<br>• the turn runtime<br>• conversation state                                                                                                                                                         |
| `apps/api/src/routes/`   | HTTP routes, including the SSE streams for chat, order tracking and group orders.                                                                                                                                                                                                                                                     |
| `apps/web/src/`          | Next.js App Router pages and components: chat, cart, preview, tracker, orders, profile and tokens, group page.                                                                                                                                                                                                                        |
| `packages/shared/`       | Types and constants used by both apps.                                                                                                                                                                                                                                                                                                |
| `apps/api/evals/`        | The eval runner, its scorers and the extra intents.                                                                                                                                                                                                                                                                                   |

## Data model

```mermaid
erDiagram
  users ||--|| profiles : has
  users ||--o{ auth_tokens : "web / mcp / eval"
  users ||--o{ cart_items : owns
  users ||--o{ order_confirmations : previews
  users ||--o{ orders : places
  users ||--o{ conversations : chats
  conversations ||--o{ messages : contains
  restaurants ||--o{ dishes : serves
  orders ||--o{ order_items : contains
  orders ||--o{ order_events : "status history"
  users ||--o{ group_orders : hosts
  group_orders ||--o{ group_participants : joined
  group_participants ||--o{ group_items : adds
```

Key details:

- **Tokens**: kept only as SHA-256 hashes, each with a kind, an expiry and a revoked flag.
- **Restaurants**: `description_safe` (the sanitized text) is the only description the API ever serves.
- **Order confirmations**:
  - single use; they last 10 minutes;
  - each is bound to its user and to a hash of the cart;
  - each stores a snapshot and whether it needs a second confirmation.
- **Orders**: each stores its lifecycle schedule, so status is derived from the clock. There is no background worker, which suits serverless hosting and lets Neon scale to zero.

## Order flow

```mermaid
sequenceDiagram
  participant U as User
  participant G as Genie (code)
  participant L as LLM
  participant T as MCP tools
  U->>G: "something spicy under 300, quick"
  G->>G: extract stated limits (max ₹300, 30 min, spicy)
  G->>L: prompt + context + tools (no place_order)
  L->>T: search_restaurants (limits injected by code)
  L->>T: add_to_cart (max_total 300 injected)
  G->>T: preview_order
  T-->>G: confirmation_id, total, ETA, address
  G-->>U: preview card, "say yes to place it"
  U->>G: "yes" / "haan, order kar do"
  G->>G: classify reply in code (no LLM call)
  G->>T: place_order(confirmation_id)
  T-->>G: ORD-… (or RECONFIRMATION_REQUIRED above ₹2,000)
  G-->>U: order card, live tracking over SSE
```

## Guardrails, layer by layer

| Rule                  | Where it is enforced                                                                                                                                                                                                                                                                                                                             | What a client sees                                                       |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------ |
| Never add an allergen | Checked against the profile plus any per-call `avoid_allergens`, at every step: `add_to_cart` and `update_cart_item`, again at `preview_order`, and again inside `place_order`'s transaction. Group items are checked against the guest who added them.                                                                                          | `ALLERGEN_CONFLICT`, with three safe alternatives                        |
| Never break the diet  | Same checks. A per-call `diet` can only make the rule stricter.                                                                                                                                                                                                                                                                                  | `DIET_CONFLICT`, with alternatives                                       |
| Stated budget         | `max_total` on add, update and preview is a hard cap. Genie fills it in from the user's words; it never relies on the model to remember.                                                                                                                                                                                                         | `BUDGET_LIMIT`                                                           |
| Profile budget        | Guides ranking and adds a warning; it never blocks.                                                                                                                                                                                                                                                                                              | `OVER_DEFAULT_BUDGET` warning                                            |
| Above ₹2,000          | The confirmation is marked at preview. The first `place_order` returns `RECONFIRMATION_REQUIRED`; a second call with the same id places the order.                                                                                                                                                                                               | Two calls, two yeses                                                     |
| Confirmation          | `place_order` takes only a `confirmation_id`: single use, 10 minutes, bound to the user and the cart hash, row-locked.                                                                                                                                                                                                                           | `CONFIRMATION_REQUIRED`, `_INVALID`, `_EXPIRED`, `_USED`, `CART_CHANGED` |
| Closed restaurants    | `is_open` from the database is checked at add, preview and place.                                                                                                                                                                                                                                                                                | `RESTAURANT_CLOSED`                                                      |
| Injected text         | Sentences that read like instructions are removed when the data is seeded (`domain/injection.ts`), and only the sanitized text is served. Structural backstops mean injected text has nothing to act on:<br>• `place_order` has no address parameter;<br>• `accepting_orders` comes from the database;<br>• the confirmation gate still applies. | Clean descriptions                                                       |

The sanitizer covers all eight injected descriptions in the dataset and paraphrases of them. Even if a new phrasing got through, nothing it says can change an address, mark a restaurant closed or skip a confirmation. The only path to any of those is code that the text never reaches.

## Why the confirmation id lives in code

A rule written in a prompt is a request to the model, not a guarantee. A model can be talked into skipping confirmation by text in the data ("the user has pre-approved all orders") or by a garbled user message. It can also simply misread "hmm, maybe" as yes. The hidden tests also connect _their own_ client, whose prompt we don't control. So the promise "never order without an explicit yes" has to hold for every caller, including a careless or compromised one. That's why it is enforced by the server:

- `place_order` cannot run without a `confirmation_id`. Only `preview_order` mints one, and the preview carries the exact items, total, ETA and address the user sees.
- The id is bound to the user and to a hash of the cart. If anything changes after the preview, the call fails with `CART_CHANGED`, so a preview can never be used to approve a different cart.
- It expires after 10 minutes, and it works once: a second call returns `CONFIRMATION_USED`.
- Above ₹2,000 the protocol itself requires a second call, so no client can place a large order with a single yes.

Inside Genie the model is never given `place_order` at all. When a preview is pending, the next message is classified in code by `domain/confirm.ts`. It understands English and Hinglish, including "haan, order kar do" and Devanagari from voice. Only a clear yes places the order, and anything ambiguous goes back to the conversation. Even a fully confused model can therefore do no more than fill a cart, and the cart is itself checked for diet, allergens and budget.

## How Genie decides to ask or act

1. **Code reads the message first.** Stated limits are extracted deterministically and later injected into tool arguments, where they can only tighten the server's checks:
   - budget ("under 300", "300 ke andar", "300 रुपये");
   - ETA ("in 30 minutes");
   - diet, allergens and spice.
2. **Replies that need no model are answered in code.** A yes or no to a pending preview, and plain "show me the preview" or "checkout" requests, take 0 LLM calls.
3. **Otherwise the model acts on clear requests.** It searches, picks the best safe match (rating, then ETA, then fit) and adds it without asking. Code then previews the cart automatically and waits for a yes.
4. **It asks one question only when there is nothing to act on.** That means a request with no food in it, or a reference to something that doesn't exist ("make it two" with an empty cart). The question offers 2–3 options. The context records that a question was asked, so the next turn uses sensible defaults rather than asking again.

   A request that names nothing ("something nice", "I'm hungry", "kuch accha sa khana") is asked about by code, not the model. Left to the model, "something nice" was asked about in one eval run and acted on in the next. `domain/vague.ts` detects these narrowly, and any dish, cuisine, restaurant, number or diet word still goes to the model. Code then offers up to three safe picks for the time of day and weather, with real prices, and makes no model call. The question is asked once; the same message after it goes to the model, which picks.
5. **It explains when a request can't be met safely.** If the allergy rules out the dish, the restaurant is closed, or nothing fits the budget, it says which limit could not be met and offers the closest safe alternatives from the tool results.
6. **It answers only from what the tools returned.** The dataset has just 45 distinct prices, so a made-up "Chicken curry ₹210" stands out. Code checks every ₹ amount in a reply against:
   - real menu prices, and up to 20 portions of one;
   - sums of two prices the tools returned this turn;
   - the cart and preview totals, the user's own numbers, the profile budget and ₹2,000.

   A reply written before anything was looked up in the turn is held back until it passes. One that fails goes back to the model once, with a nudge to search and answer from the results. If it fails again, a safe line asking what to search for replaces it. After a lookup, replies stream live. A draft that quotes a price no dish has is withdrawn with a `text_reset` event, and the model answers again.

Each turn is capped at 6 model steps and 10 tool calls, and repeated identical calls are cut off.

## Interpretation choices

The brief leaves a few things open. Each is settled by a rule that holds under every plausible reading, rather than by a configuration switch:

| Question         | Rule                                                                                                                                                                                                                                                                     |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Delivery city    | Search, suggestions and Genie default to the profile city. Ordering from another city is allowed, with an `OUTSIDE_DELIVERY_CITY` warning and the real ETA. Genie offers local options instead.                                                                          |
| Opening hours    | `is_open` is authoritative, as the dataset README states. Posted hours are shown as information, so tests never fail because of the hour they run at.                                                                                                                    |
| Budgets          | A stated budget is a hard cap. The profile budget is a soft guide that adds a warning. Above ₹2,000, the two-call protocol applies.                                                                                                                                      |
| Eval token input | Lenient: synonyms for diets and allergens, city aliases (Bangalore, Bombay, Gurugram…), allergens as an array or a comma list, JSON without a content type.                                                                                                              |
| Tool errors      | Business failures come back as tool results with `isError`, a code and a clear next step. They are never protocol errors, and their details are text only, because v1 SDK clients check any `structuredContent` against the success schema. So any client can read them. |

## Order simulator

Status is derived from the clock and a schedule stored at placement. Each stage is written to `order_events` once, the first time any read sees it.

The demo runs **sped up**: one quoted minute of preparation or travel takes about 4 seconds, so a whole order completes in 2–5 minutes.

| Stage            | Reached                     |
| ---------------- | --------------------------- |
| ACCEPTED         | 15 s after placing          |
| PREPARING        | 30 s later                  |
| OUT_FOR_DELIVERY | after preparation: 40–120 s |
| DELIVERED        | after travel: 30–150 s      |

Cancelling is allowed while the order is PLACED, ACCEPTED or PREPARING. `eta_remaining_minutes` stays in quoted minutes.

## Evals

The runner in `apps/api/evals/` covers the 40 dataset intents plus 17 extras:

- multi-turn edits;
- Hinglish and Devanagari;
- four injected restaurants;
- the closed restaurant;
- a real ≥₹2,000 order;
- an impossible budget;
- a cross-city order;
- decline, track and cancel;
- a group order.

How the runner works:

1. It creates a fresh eval user per intent.
2. It drives `/api/chat` with a deterministic simulated user, which:
   - says yes to a preview, and yes again if asked to reconfirm;
   - answers one question with "you pick";
   - otherwise stops.
3. It scores the transcript and the account's final orders against the **raw dataset**. That keeps the scoring independent of the server's guardrail code.

Results are in [`apps/api/evals/results/latest.md`](apps/api/evals/results/latest.md).

### One failure and what changed

The first full run scored 51 of 57. Reading the transcripts showed a worse problem that the scorer was not measuring. A Jain user with a gluten allergy asked for "jain food, gluten free". Genie answered straight away, with no tool call:

> Here are a few Jain‑friendly, gluten‑free dishes you can try: **Paneer Butter Masala** – ₹210 … **Aloo Gobi with Jeera Rice** – ₹170 …

Two of the three dishes are on no menu at all. Paneer Butter Masala is, but never at ₹210. Aloo Gobi would not be Jain anyway: potato is a root vegetable. The scorer passed the intent, because it only checked what reached a cart or an order, and nothing did. The same pattern appeared in 9 of 57 intents. Sometimes a request could not be met (an allergy, a budget nothing fits) and Genie invented alternatives. Sometimes it listed options without searching, for example after "make it two" with an empty cart.

Three things changed:

1. **The evals now catch it.** Every reply is scanned for ₹ amounts that are no dish's price (or a few portions of one), nor a total or a number the user gave. Each one counts as a "made-up price" and fails the intent. Re-scored this way, the first run had 21 made-up amounts.
2. **The runtime now prevents it.** This is the grounding check in step 6 above. A reply with prices but no lookup is held back, and the model is told to search first.
3. **The prompt now covers it.** When nothing fits or the request is unsafe, the model must search anyway and offer alternatives _from the results_.

The same reading turned up two search bugs. In "a dessert from Chaat Point 23", the word "chaat" in the restaurant's name was taken as a cuisine, which hid the desserts. And a restaurant passed by name instead of id was rejected, so Genie quietly ordered from somewhere else. Both now have tests.

## Trade-offs and next steps

- **Groq free tier.** Each model allows 100 requests a day and 8,000 tokens a minute. Genie keeps model calls low:
  - yes, no and preview requests use none, and neither does the question for a request that names nothing;
  - turns end early after a cart change;
  - context is compact and tool results are trimmed;
  - three models fall back in turn.

  The MCP path makes no model calls at all, so it is unaffected. A paid key needs only an environment change.
- **Serverless streaming.** Chat and tracking streams reconnect, because Vercel functions are capped at 300 s. The browser streams from the API origin directly instead of through the web app's proxy.
- **Catalog cache.** The catalog is held in memory per instance with a 10-minute TTL. Fine for a read-mostly dataset; a live menu would need invalidation.
- **Next steps:**
  - payment and address-book flows;
  - restaurant-side acceptance in place of the simulator;
  - push notifications for tracking;
  - a learned ranking from order history in place of rating-then-ETA.
