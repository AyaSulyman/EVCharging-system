/**
 * AI service configuration.
 *
 * ONE PLACE FOR PROVIDER SETTINGS. Nothing outside this module reads an AI_* env var directly —
 * that is what keeps the provider swappable (see providerClient.ts) and keeps the key itself from
 * spreading across the codebase. The key never leaves the server: it is read here from
 * `process.env`, used only inside providerClient's server-side fetch, and never serialized into
 * any response sent to the frontend.
 *
 * PROVIDER-AGNOSTIC BY DESIGN. `AI_BASE_URL` defaults to OpenRouter, which itself fronts many
 * underlying models (OpenAI, Google, Meta, ...) behind one OpenAI-compatible schema — so swapping
 * models, or swapping to a different OpenAI-compatible provider (Groq, an Azure OpenAI endpoint,
 * etc.), is a config change, not a code change.
 */

function optionalInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export const AI_CONFIG = {
  /** Server-only. Never sent to the client, never logged. */
  apiKey: process.env.AI_API_KEY ?? "",
  baseUrl: process.env.AI_BASE_URL ?? "https://openrouter.ai/api/v1/chat/completions",
  /**
   * A small, fast, inexpensive instruction-following model is deliberately chosen over a
   * frontier model: this feature paraphrases a handful of already-known numbers into 1-2
   * sentences, not open-ended reasoning, so a larger model would add latency and cost without
   * adding correctness.
   */
  model: process.env.AI_MODEL ?? "openai/gpt-4o-mini",

  /** Hard ceiling on generated tokens — this feature only ever needs a sentence or two. */
  maxOutputTokens: optionalInt("AI_MAX_OUTPUT_TOKENS", 120),

  /** The request is abandoned past this point and the caller falls back to rule-based text. */
  timeoutMs: optionalInt("AI_TIMEOUT_MS", 6_000),

  /** Bounded — never retry indefinitely against a struggling provider. */
  maxRetries: optionalInt("AI_MAX_RETRIES", 1),

  /** Per-user requests allowed inside the rate-limit window (see rateLimiter.ts). */
  rateLimitMax: optionalInt("AI_RATE_LIMIT_MAX", 20),
  rateLimitWindowMs: optionalInt("AI_RATE_LIMIT_WINDOW_MS", 60_000),
} as const;

export function isAIConfigured(): boolean {
  return AI_CONFIG.apiKey.length > 0;
}
