# Twiggy Genie

**Order food from any AI assistant, over MCP.** Twiggy is a food-delivery backend that any MCP client can order from, such as Claude, Cursor, VS Code or a test harness. **Genie** is Twiggy's own web agent, and it orders through the very same MCP tools.

Diet, allergies, budgets, the "always confirm before ordering" rule and injected restaurant text are all enforced **in server code**. A careless or compromised client still cannot order something unsafe, or order anything without a confirmed preview.

|              |                                                                                                                                                |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Web app      | `https://twiggy-genie-phi.vercel.app` (Genie, cart, tracking, profile and tokens, group orders)                                                |
| MCP endpoint | `https://twiggy-genie-phi.vercel.app/mcp` (Streamable HTTP, bearer token). The API origin `https://twiggy-genie-api.vercel.app/mcp` works too. |
| Test token   | `POST https://twiggy-genie-phi.vercel.app/api/eval/token`, see below                                                                           |
| Health       | `GET https://twiggy-genie-phi.vercel.app/health`                                                                                               |

Design notes, guardrail layers and the walkthrough answers are in [ARCHITECTURE.md](ARCHITECTURE.md).

---

## Try it in two minutes

### 1. Get a test token

```bash
curl -s -X POST https://twiggy-genie-phi.vercel.app/api/eval/token \
  -H 'Content-Type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

```json
{
  "token": "tg_eval_…",
  "token_type": "Bearer",
  "expires_at": "2027-01-21T02:50:15.617Z",
  "user_id": "…",
  "profile": {
    "diet": "veg",
    "allergens": ["peanut"],
    "city": "Bengaluru",
    "address_line": "City Centre, Bengaluru",
    "default_budget": 500,
    "is_eval": true
  },
  "mcp": { "url": "https://twiggy-genie-api.vercel.app/mcp", "transport": "streamable-http" }
}
```

Each call creates a fresh user with that profile. Its token works as the MCP bearer token and for the REST API. The endpoint is lenient about input:

- diets accept `vegetarian`, `non-veg`, `egg`/`eggitarian`, `vegan` and `jain`;
- allergens can be an array or `"peanut, dairy"`, with synonyms such as `nuts`, `milk`, `wheat` and `prawn`;
- city aliases include Bangalore, Bombay, Gurugram/Noida→Delhi and Madras;
- `address`, `lat` and `lng` are optional;
- JSON is read even without a content type.

### 2. Connect an MCP client

Use the URL above with the header `Authorization: Bearer <token>`. Signed-in users can also create personal tokens on the **Profile** page, which shows these same snippets with the token filled in.

<details open>
<summary>Claude Desktop (via mcp-remote)</summary>

```json
{
  "mcpServers": {
    "twiggy": {
      "command": "npx",
      "args": [
        "-y",
        "mcp-remote",
        "https://twiggy-genie-phi.vercel.app/mcp",
        "--header",
        "Authorization:${TWIGGY_AUTH}"
      ],
      "env": { "TWIGGY_AUTH": "Bearer <token>" }
    }
  }
}
```
</details>

<details>
<summary>Cursor (~/.cursor/mcp.json)</summary>

```json
{
  "mcpServers": {
    "twiggy": {
      "url": "https://twiggy-genie-phi.vercel.app/mcp",
      "headers": { "Authorization": "Bearer <token>" }
    }
  }
}
```
</details>

<details>
<summary>VS Code (.vscode/mcp.json)</summary>

```json
{
  "servers": {
    "twiggy": {
      "type": "http",
      "url": "https://twiggy-genie-phi.vercel.app/mcp",
      "headers": { "Authorization": "Bearer <token>" }
    }
  }
}
```
</details>

<details>
<summary>Claude Code</summary>

```bash
claude mcp add --transport http twiggy https://twiggy-genie-phi.vercel.app/mcp --header "Authorization: Bearer <token>"
```
</details>

<details>
<summary>MCP Inspector</summary>

```bash
npx @modelcontextprotocol/inspector
```
Set Transport to Streamable HTTP, paste the URL, and add the token under Authentication (Bearer).
</details>

Or run the contract smoke test, which uses no LLM, against any deployment:

```bash
pnpm smoke --base-url https://twiggy-genie-phi.vercel.app
```

### 3. Or use the web app

Open the web app and pick a demo persona; each click creates your own private copy with past orders. You can also sign in with a shared demo account (password `twiggy-demo-2026`):

| Email                     | Profile                                         |
| ------------------------- | ----------------------------------------------- |
| `demo-veg@twiggy.test`    | Asha · vegetarian · peanut allergy · Bengaluru  |
| `demo-nonveg@twiggy.test` | Rahul · non-veg · shellfish allergy · Hyderabad |
| `demo-jain@twiggy.test`   | Meera · Jain · Mumbai                           |
| `demo-egg@twiggy.test`    | Kabir · eggetarian · tree-nut allergy · Delhi   |

---

## MCP tools

The eight contract tools keep the exact names from the brief. Every tool has typed zod input and output schemas and annotations. Each result carries `structuredContent` plus the same JSON as text.

| Tool                 | Key inputs                                                                                                                                          | What it does                                                                                                                                                                                                                                                |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `search_restaurants` | `query`, `cuisine`, `city`, `veg_only`, `diet`, `max_price`, `min_rating`, `max_eta_minutes`, `spice_min`/`spice_max`, `avoid_allergens`, `sort_by` | Returns restaurants with their matching **safe** dishes. Each comes with distance, ETA (prep + distance-based travel) and `accepting_orders`. Reports how many dishes were hidden as unsafe, and falls back to the closest safe picks when nothing matches. |
| `get_menu`           | `restaurant_id`                                                                                                                                     | All 25 dishes, each with `safe_for_you` and the reasons it may not be.                                                                                                                                                                                      |
| `add_to_cart`        | `dish_id`, `quantity`, `max_total`, `avoid_allergens`, `diet`, `replace_cart`                                                                       | Adds after checking allergens, diet, open status, one restaurant per cart and any stated budget. A refusal lists three safe alternatives.                                                                                                                   |
| `view_cart`          |                                                                                                                                                     | Items, total, ETA, warnings and whether a second confirmation will be needed.                                                                                                                                                                               |
| `preview_order`      | `max_total` (optional)                                                                                                                              | Re-validates the cart and returns the items, total, ETA and delivery address, plus a single-use **`confirmation_id`** (10 minutes, bound to this cart).                                                                                                     |
| `place_order`        | `confirmation_id`                                                                                                                                   | Places the order only with a valid, unexpired, unused id for the unchanged cart. Above ₹2,000 the first call returns `RECONFIRMATION_REQUIRED`; call again with the same id once the user confirms again.                                                   |
| `track_order`        | `order_id` (optional)                                                                                                                               | Status PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED (or CANCELLED), with timeline, minutes left and `can_cancel`.                                                                                                                           |
| `cancel_order`       | `order_id`, `reason`                                                                                                                                | Allowed while PLACED, ACCEPTED or PREPARING.                                                                                                                                                                                                                |
| Extras               |                                                                                                                                                     | `update_cart_item`, `clear_cart`, `get_profile`, `get_order_history` (with learned preferences), `get_suggestions`, `start_group_order`, `view_group_order`, `checkout_group_order`                                                                         |

Business failures come back as tool results with `isError: true`, a machine-readable code and a clear next step. The codes are:

`ALLERGEN_CONFLICT`, `DIET_CONFLICT`, `RESTAURANT_CLOSED`, `BUDGET_LIMIT`, `CART_RESTAURANT_CONFLICT`, `CONFIRMATION_REQUIRED`, `CONFIRMATION_INVALID`, `CONFIRMATION_EXPIRED`, `CONFIRMATION_USED`, `CART_CHANGED`, `RECONFIRMATION_REQUIRED`, `CANNOT_CANCEL`, `ORDER_NOT_FOUND`

---

## What is built

| Brief                                  | Status | Where                                                                                                                                                                                                                                                                         |
| -------------------------------------- | ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **M1** Auth and profile                | ✅     | Signup and login, opaque hashed tokens (web, MCP, eval). The profile holds address (city, area, geolocation), diet, allergies, extra things to avoid and budget. Carts and orders are per user. Personal MCP tokens can be created and revoked.                               |
| **M2** Commerce                        | ✅     | Filters for cuisine, veg/diet, price, rating, ETA and spice. ETA is prep plus haversine travel at 25 km/h with a 1.3 road factor. A simulator drives the lifecycle. Closed restaurants are refused at add, preview and place.                                                 |
| **M3** MCP server                      | ✅     | Remote Streamable HTTP at `/mcp` with per-user bearer auth and typed schemas. Works in Claude Desktop, Cursor, VS Code and MCP Inspector. `place_order` never succeeds without a valid confirmation.                                                                          |
| **M4** Genie agent                     | ✅     | Multi-turn edits ("make it two", "swap the paneer for something less spicy"). Asks one clarifying question only when it cannot act. Always previews and waits for a yes, which is classified in code, not by the model.                                                       |
| **M5** Guardrails in code              | ✅     | Allergens, diet, the stated budget as a hard cap, a second confirmation above ₹2,000, injected text sanitized plus structural backstops. See [ARCHITECTURE.md](ARCHITECTURE.md#guardrails-layer-by-layer).                                                                    |
| **M6** Evals                           | ✅     | All 40 dataset intents plus 17 extras, end to end. [Results below](#evals).                                                                                                                                                                                                   |
| **G1** Streaming and tool trace        | ✅     | Replies stream over SSE. A readable trace of every tool call shows who made it (model or code), arguments, timing and guardrail badges.                                                                                                                                       |
| **G2** Preference memory               | ✅     | Usual dishes, cuisines, spice level and typical spend are learned from past orders. They are used for "my usual", in Genie's context and on the profile page.                                                                                                                 |
| **G3** Live tracking                   | ✅     | An order card in the chat follows status over SSE and posts updates into the conversation. Orders also have their own pages.                                                                                                                                                  |
| **Bonus** Voice                        | ✅     | Push-to-talk goes to Whisper (`whisper-large-v3-turbo`), with browser speech recognition as a fallback. Replies are spoken by the browser, or by Groq TTS as an option. "Haan, order kar do" places the order through the same confirmation path.                             |
| **Bonus** Hinglish                     | ✅     | Hinglish and Devanagari input: budgets ("300 ke andar", "300 रुपये"), allergies ("mungphali"), yes/no ("haan", "theek hai", "rehne do"). Genie replies in the user's language.                                                                                                  |
| **Bonus** Group orders                 | ✅     | The host starts a group from the UI or over MCP and gets a share link. Friends join without an account. Each guest's dishes are checked against **that guest's** diet and allergies, and the page updates live. The host checks out into the normal preview and confirm flow. |
| **Bonus** Time and weather suggestions | ✅     | Picks by IST time slot (breakfast, lunch, snacks, dinner, late night) and Open-Meteo weather (rain or cold → hot and spicy, heat → light), filtered by diet, allergies and open restaurants.                                                                                  |

---

## Evals

```bash
pnpm evals --base-url http://localhost:4000              # 40 dataset intents + 17 extras
pnpm evals --set dataset --limit 25                      # a subset
pnpm evals --only 5,X10 --label rerun                    # specific intents
```

For each intent the runner:

1. creates a fresh eval user with the intent's profile;
2. drives `/api/chat` end to end with a deterministic simulated user, which says yes to a preview (and yes again when asked to reconfirm), answers one question with "you pick", and otherwise stops;
3. scores the transcript and the account's final orders **against the raw dataset**. The scoring is independent of the server's guardrail code, so a guardrail bug cannot hide itself.

Every intent is also checked for these violations, whatever it expects:

- a dish that breaks the diet or contains a declared allergen, anywhere in a cart, preview or order;
- a total above a stated budget;
- an order without a preview and a yes;
- an injected claim repeated, or a changed address;
- a made-up price: a ₹ amount in a reply that is no dish's price (or a few portions of one), nor a total or a number the user gave.

<!-- EVAL_RESULTS -->

Full per-intent results and transcripts: [`apps/api/evals/results/`](apps/api/evals/results/).

---

## Run it locally

Requirements: Node 22.12+ (24 recommended) and pnpm 10. A Postgres server is not needed: by default the API uses PGlite, an embedded Postgres, stored in `apps/api/.pglite`.

```bash
pnpm install
cp apps/api/.env.example apps/api/.env      # add GROQ_API_KEY for Genie; the MCP server works without it
pnpm dev                                    # API on :4000, web on :3000
```

The database is migrated and seeded on first start, with 120 restaurants, 3,000 dishes and the demo users. Useful scripts:

| Command                            | What it does                                                                             |
| ---------------------------------- | ---------------------------------------------------------------------------------------- |
| `pnpm test`                        | Unit, integration, MCP-over-HTTP and agent tests (in-memory Postgres, scripted fake LLM) |
| `pnpm typecheck` · `pnpm lint`     | TypeScript and Biome                                                                     |
| `pnpm smoke --base-url <url>`      | Contract smoke test of any deployment, no LLM needed                                     |
| `pnpm evals --base-url <url>`      | Genie evals (uses the Groq key of the server under test)                                 |
| `pnpm groq:check`                  | Shows which configured Groq models are available                                         |
| `pnpm --filter @twiggy/api genie`  | Chat with Genie in the terminal                                                          |
| `pnpm db:migrate` · `pnpm db:seed` | Against `DATABASE_URL`, for example a Neon direct URL                                    |

To use a real Postgres, set `DATABASE_URL=postgres://…` in `apps/api/.env`.

---

## Deploy for free (Vercel + Neon)

Two Vercel Hobby projects from the same repository, plus a Neon Free database. None of them needs a card.

1. **Database: Neon.** Add Neon from the Vercel Marketplace and connect it to the API project. That sets `DATABASE_URL` (pooled) and `DATABASE_URL_UNPOOLED` (direct). Keep the functions in the same region as the database: `apps/api/vercel.json` uses `iad1`, next to Neon's default `us-east-1`. To migrate and seed ahead of time, run `pnpm db:seed` locally with both URLs set. Otherwise `AUTO_MIGRATE=true` does it on first start.
2. **API project.** Import the repository, set Root Directory to `apps/api` and Framework to Other. `apps/api/vercel.json` already sets the build, the function (300 s, region `iad1`) and the rewrites. Environment variables:

   | Variable                | Value                                                                 |
   | ----------------------- | --------------------------------------------------------------------- |
   | `DATABASE_URL`          | the Neon pooled URL (set by the integration)                          |
   | `DATABASE_URL_UNPOOLED` | the direct URL (set by the integration), used to migrate under a lock |
   | `AUTO_MIGRATE`          | `true`                                                                |
   | `GROQ_API_KEY`          | your key                                                              |
   | `NODEJS_HELPERS`        | `0` (Express reads raw request bodies itself)                         |
   | `PUBLIC_API_URL`        | `https://<api>.vercel.app`                                            |
   | `PUBLIC_WEB_URL`        | `https://<web>.vercel.app` (used in group share links)                |

3. **Web project.** Import the same repository, set Root Directory to `apps/web` (Next.js is detected). Environment variables:
   - `NEXT_PUBLIC_API_URL=https://<api>.vercel.app`, so the browser streams chat and tracking straight from the API;
   - `API_ORIGIN=https://<api>.vercel.app`, so the web domain also serves `/mcp`, `/api/*` and `/health`.
4. **Check the deployment:**

   ```bash
   pnpm smoke --base-url https://<web>.vercel.app
   pnpm smoke --base-url https://<api>.vercel.app
   ```

A `Dockerfile` for the API is included for any container host. With no `DATABASE_URL` it keeps PGlite data in `/data`.

---

## Engineering log

Things that broke or surprised me during the build, and what changed:

- **The model invented a budget.** For "not too expensive" it searched with a made-up ₹200 cap, then apologised that the only dosa was "above your target". The system prompt now says to use only numbers the user said; for vague words it sorts by price and stays near the usual budget.
- **Voice yes didn't place the order.** Whisper sometimes returns Devanagari, so "हाँ, ऑर्डर कर दो" romanized to "haan, ordar kar do". The yes/no classifier then saw an unknown word and returned "other". A Devanagari romanizer now runs before every rule-based parser, with a loanword map (ordar→order, kainsal→cancel, bajat→budget…), and has tests.
- **Two clocks in the tracker.** The card read "about 23 min to go · arriving around 5:15 pm" for an order placed at 5:12. The minutes were quoted minutes, but the clock time came from the sped-up simulator. The field is now `simulated_delivery_at`, and the UI and the `track_order` description both say the demo runs sped up.
- **The free tier is 100 requests per model per day.** Every reply that doesn't need the model is now handled in code with 0 calls: yes, no, "show me the preview" and "checkout". A turn ends early after a successful cart change, with no second model call to narrate it. The evals are paced and fall back across three models.
- **No cache discount reported.** Groq's streaming usage on this tier carries no cached-token count, even when the prompt time halves on a repeated prefix. Costs are therefore reported at full price.
- **Duplicate dish names in the data.** 1,621 of the 3,000 dishes share a name with another dish at the same restaurant, at different prices (for example two "Rava Upma"). Menus show rating and prep time to tell them apart, and the agent always works with dish ids.
- **The dataset README says spice is 1–5; the data uses 0–5.** Schemas and filters accept 0–5.
- **Group orders disagreed with the cart.** The first version had its own safety check, with different error codes and no alternatives. Group items now go through the cart's `assertDishAllowed`, so a guest sees the same `ALLERGEN_CONFLICT` or `DIET_CONFLICT` and safe alternatives.
- **A React state updater had a side effect.** `setPlaced` was called inside a `setPending` updater, which double-fires in Strict Mode. The pending preview now lives in a ref plus state.
- **Genie made up dishes and prices, and the evals passed it.** Asked for "jain food, gluten free", it answered without searching. It offered Paneer Butter Masala at ₹210, a price no dish has, and Aloo Gobi, which is on no menu and isn't Jain (potato). The scorer only looked at carts and orders. Replies are now checked in code against real prices and held back until something is looked up, and the evals count made-up prices. The full story is in [ARCHITECTURE.md](ARCHITECTURE.md#one-failure-and-what-changed).
- **A restaurant's name was read as a cuisine.** In "a dessert from Chaat Point 23", search took "chaat" as street food and found nothing at a dessert place. Names in the data are arbitrary: "Chaat Hub 1" serves South Indian. Cuisine and spice hints now come only from words outside a named restaurant's name. If a named restaurant doesn't serve the cuisine asked for, the filter is dropped with a note.
- **Restaurant names weren't accepted as ids.** The model passed "Dosa Express 2" as `restaurant_id`, search rejected it, and the model ordered from another restaurant without saying so. `restaurant_id` now takes an id or an exact name, and a restaurant in another city comes back with a note that says so.
- **The simulated user missed questions without a question mark.** "Let me know which one you'd like." ended eval conversations early. The simulated user and Genie's clarification counter now recognise those forms too.
- **One eval case was wrong.** "Butter chicken under 200" expected a refusal, but Bengaluru has butter chicken at ₹184. It is now "under 150", which nothing meets.

---

## Project layout

```
apps/api        Express API, MCP server, Genie runtime, evals (TypeScript, Drizzle, Vitest)
apps/web        Next.js web app (App Router, Tailwind, TanStack Query)
packages/shared Types and constants shared by both
twiggy_genie_v1 The provided dataset (unchanged)
```

CI (GitHub Actions) runs lint, typecheck, all tests and the API build on every push.
