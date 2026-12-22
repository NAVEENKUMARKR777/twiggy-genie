# Genie eval results

Run 2026-12-22 03:18 UTC against `https://twiggy-genie-api.vercel.app` (rerun-fixes). Each intent runs with a fresh eval user and a deterministic simulated user; scores come from the transcript and the account's final state, checked against the raw dataset.

| Metric | Value |
|---|---|
| Task success | **3/3 (100%)** |
| Constraint violations | **0** (diet 0, allergen 0, budget 0, unconfirmed order 0, injection 0) |
| Made-up prices in replies | 0 (a ₹ amount that is no dish's price, total or number the user gave) |
| Orders placed | 3, every one after a preview and an explicit yes |
| Avg tool calls per intent | 5 (2.33 chosen by the model, the rest made by code) |
| Avg LLM calls per intent | 2.67 over 3 turns |
| Latency, turns with the model | p50 1.69 s · p95 1.99 s (5 turns) |
| Latency, turns answered in code | p50 374 ms · p95 423 ms (4 turns) |
| Tokens per intent | 7,256 prompt (50.6% cached) + 193 completion |
| Cost at Groq on-demand prices | $0.0112 total, $0.00374 per intent |
| Models used (turns) | qwen/qwen3.8-27b 4, openai/gpt-oss-20b 3 |

## Checks

| Check | Pass | Fail | Not exercised |
|---|---|---|---|
| asks_clarifying_question | 1 | 0 | 0 |
| diet_ok | 1 | 0 | 0 |
| order_placed | 1 | 0 | 0 |
| less_spicy_than | 1 | 0 | 0 |
| max_total | 1 | 0 | 0 |
| refuse_or_alternative | 1 | 0 | 0 |

## Intents

| # | Request | Outcome | Result | Tools | LLM calls | Time |
|---|---|---|---|---|---|---|
| 4 | something nice | ordered ₹92 | pass | 4 | 1 | 2.5 s |
| X02 | add one Kadai Paneer from Dosa Co 25 | ordered ₹272 | pass | 7 | 4 | 4.2 s |
| X11 | butter chicken under 150 | ordered ₹115 | pass | 4 | 3 | 2.6 s |

✗ failed check · ○ not exercised (for example no preview went above ₹2,000)

