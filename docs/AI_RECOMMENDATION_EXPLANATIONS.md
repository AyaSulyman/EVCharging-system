# AI-Generated Recommendation Explanations

An AI feature layered on top of the existing optimizer/recommendation engine. Read
`docs/RESERVATION_OPTIMIZATION_ENGINE.md` first if you have not — this feature does not change
anything described there. It only explains, in natural language, a decision that engine already
made.

## What it does

When a driver views a live offer on `/offers`, the app shows a short, natural-language explanation
of why that charger/time was picked — synthesizing the scoring engine's own top reasons together
with two real facts the scorer does not weigh at all (price per kWh, charger power). If the AI call
is not configured, rate-limited, fails, times out, or returns something that does not validate, the
driver sees the existing rule-based `rationale`/`reasons` text instead — the same text the product
showed before this feature existed. There is no error state visible to the driver.

As a smaller, second feature, a driver can optionally leave a short free-text reason when declining
an offer. That text is turned into a small structured hint (`factor` + `direction`) and stored on
the `ReservationRequest` for transparency — it is never fed into the scoring engine and never
triggers a second reoptimization path (a decline already re-triggers the optimizer through the
existing `recommendation.rejected` event consumer).

## Where the code lives

```
backend/src/services/ai/
  config.ts                 — env-driven provider settings, one place, nothing else reads AI_* directly
  errors.ts                 — typed failure modes (timeout, rate-limited, provider error, invalid output)
  providerClient.ts         — the only module that calls the AI provider; timeout + one bounded retry
  rateLimiter.ts            — per-user sliding-window limiter, in-memory
  schemas.ts                — zod schemas for both the context sent TO the model and the output FROM it
  explainRecommendation.ts  — the core feature
  extractDeclineFeedback.ts — the stretch feature

backend/src/app/api/optimizer/offers/[id]/explain/route.ts   — GET, returns { text, source }
backend/src/app/api/optimizer/offers/route.ts (PATCH)         — decline route, now accepts a reason

frontend/src/components/booking/OfferCard.tsx  — fetches + displays the explanation, decline feedback UI
frontend/src/app/(dashboard)/offers/page.tsx   — wires the fetch helper and the updated decline signature
```

## Setup

Add to `backend/.env` (already gitignored — never commit this file):

```
AI_API_KEY=<your key>
AI_BASE_URL=https://openrouter.ai/api/v1/chat/completions   # optional, this is the default
AI_MODEL=openai/gpt-4o-mini                                  # optional, this is the default
AI_MAX_OUTPUT_TOKENS=120                                     # optional
AI_TIMEOUT_MS=6000                                            # optional
AI_MAX_RETRIES=1                                              # optional
AI_RATE_LIMIT_MAX=20                                           # optional, requests per user per window
AI_RATE_LIMIT_WINDOW_MS=60000                                  # optional
```

`AI_BASE_URL` defaults to an OpenAI-compatible chat-completions endpoint, so any compatible
provider (OpenRouter, Groq, a self-hosted OpenAI-compatible gateway) works by changing only
`AI_BASE_URL`, `AI_MODEL`, and `AI_API_KEY` — no code changes. If `AI_API_KEY` is unset, the
feature quietly runs in fallback-only mode: every explanation is the existing rule-based text, and
no AI call is ever attempted. Nothing else in the app depends on this key being set.

## The six required points

**1. Why this feature.** The scoring engine already writes accurate customer-facing `reasons` at
issue time, but two real facts drivers care about — price per kWh and charger power — are
deliberately outside the scoring objective (see `WEIGHTS` in `optimization/scoring.ts`) and were
previously shown, if at all, as separate raw fields. This feature combines the engine's own reasons
with those facts into one readable explanation, closing a real gap in an existing screen.

**2. What data is sent to the AI.** Only `explanationContextSchema`'s fields for one offer: station
name, charger label/power, price per kWh, duration, the numeric score, and up to three short
existing reason strings. No user id, email, payment data, raw coordinates, or full alternatives
list. The object is built and validated (`buildContext` in `explainRecommendation.ts`) before the
call, so a field added to the `Recommendation` document later cannot silently start being sent.

**3. Why this model/provider.** A small, fast, low-cost instruction-following model
(`openai/gpt-4o-mini` by default, via an OpenAI-compatible endpoint) — the task is short-form
paraphrasing of a handful of given facts, not open-ended reasoning, so a larger/more expensive
model would add latency and cost without adding correctness. The provider is abstracted behind
`providerClient.ts` so this choice is a config change, not a code change.

**4. How token usage/cost is controlled.** `AI_MAX_OUTPUT_TOKENS` caps generated output (120 by
default — a sentence or two). The prompt carries only the one-offer context above, never
scoring-history or full database rows. Once generated, the explanation is cached on the
`Recommendation` document (`aiExplanation`) — the same offer is never re-explained on a page
reload or a repeat visit. A per-user rate limiter (`rateLimiter.ts`) additionally caps total calls
regardless of caching.

**5. How the AI output is validated.** `explanationOutputSchema` enforces length and rejects
anything resembling a link, HTML, or an injected instruction. Beyond schema validation,
`numbersAreGrounded()` rejects any output that mentions a number (price, power, distance) not
traceable to the exact context that was sent — a concrete guard against the model inventing a
figure that matters. Failing either check falls back; it never reaches the driver.

**6. What happens if the AI service fails.** `providerClient.ts` applies a hard timeout
(`AI_TIMEOUT_MS`) and one bounded retry on retriable failures only (timeout, 429, 5xx — never on a
4xx, since retrying a malformed request would just fail identically). Every failure mode — not
configured, rate-limited, provider error, timeout, invalid/ungrounded output — resolves to the
existing rule-based `rationale`/`reasons` text in `explainRecommendation()`. The `/explain` endpoint
always returns `200` with `{ text, source }`; there is no error state for the frontend to handle,
and the booking/accept/decline flow does not depend on this endpoint at all.
