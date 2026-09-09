/**
 * The provider boundary. Every AI call in this application funnels through `callModel` — nothing
 * else in the codebase imports `fetch` against an AI provider directly.
 *
 * WHY THIS IS ITS OWN MODULE (Provider Abstraction). If a second AI feature is added later, or the
 * provider changes, this is the only file that needs to change. Callers (explainRecommendation,
 * extractDeclineFeedback, ...) never see a provider-specific request or response shape — they pass
 * a system prompt and a user payload, and get back plain text or a typed error.
 *
 * TIMEOUT + BOUNDED RETRY, NOT AN OPEN LOOP. A hung provider must not hang a driver's page load
 * forever, and a struggling provider must not be hammered. One retry, on retriable failures only
 * (timeout, 429, 5xx) — never on a 4xx that means our request was malformed, since retrying that
 * would just fail the same way again.
 */
import { AI_CONFIG, isAIConfigured } from "./config";
import {
  AINotConfiguredError,
  AIProviderError,
  AIRateLimitedError,
  AITimeoutError,
} from "./errors";

export interface ChatMessage {
  role: "system" | "user";
  content: string;
}

interface CallModelInput {
  messages: ChatMessage[];
  maxOutputTokens?: number;
  /** Slightly above 0 — this feature wants consistent, literal paraphrasing, not creative variance. */
  temperature?: number;
}

async function callOnce(input: CallModelInput, timeoutMs: number): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(AI_CONFIG.baseUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${AI_CONFIG.apiKey}`,
      },
      body: JSON.stringify({
        model: AI_CONFIG.model,
        messages: input.messages,
        max_tokens: input.maxOutputTokens ?? AI_CONFIG.maxOutputTokens,
        temperature: input.temperature ?? 0.2,
      }),
      signal: controller.signal,
    });

    if (res.status === 429) throw new AIRateLimitedError("Provider rate limit");
    if (res.status >= 500) throw new AIProviderError("Provider server error", res.status);
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new AIProviderError(`Provider request failed: ${body.slice(0, 200)}`, res.status);
    }

    const data = (await res.json()) as {
      choices?: { message?: { content?: string } }[];
    };
    const text = data.choices?.[0]?.message?.content;
    if (typeof text !== "string" || text.trim().length === 0) {
      throw new AIProviderError("Provider returned an empty response");
    }
    return text;
  } catch (err) {
    if ((err as Error)?.name === "AbortError") {
      throw new AITimeoutError(`Provider call exceeded ${timeoutMs}ms`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function isRetriable(err: unknown): boolean {
  return err instanceof AITimeoutError || err instanceof AIRateLimitedError || err instanceof AIProviderError;
}

/**
 * Calls the configured model and returns raw text. Throws a typed AIServiceError subclass on any
 * failure — callers are expected to catch these and fall back, never to let one propagate as a
 * bare 500.
 */
export async function callModel(input: CallModelInput): Promise<string> {
  if (!isAIConfigured()) {
    throw new AINotConfiguredError("AI_API_KEY is not set");
  }

  let lastErr: unknown;
  const attempts = 1 + Math.max(0, AI_CONFIG.maxRetries);

  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      return await callOnce(input, AI_CONFIG.timeoutMs);
    } catch (err) {
      lastErr = err;
      if (!isRetriable(err) || attempt === attempts - 1) throw err;
      // Brief backoff before the single retry — long enough to clear a transient blip, short
      // enough not to make the driver wait noticeably longer than the fallback would have taken.
      await new Promise((r) => setTimeout(r, 300));
    }
  }

  throw lastErr;
}
