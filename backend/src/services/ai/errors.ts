/**
 * Typed failure modes for the AI layer.
 *
 * ONE HIERARCHY, NOT STRING MATCHING. Callers branch on error *type*, not on parsing a message —
 * the same discipline the rest of this codebase uses for domain sentinels (see
 * recommendation.service.ts's IssueDecline). Every one of these is caught by explainRecommendation
 * and extractDeclineFeedback and turned into a graceful fallback; none of them should ever reach
 * an API route as an unhandled 500.
 */
export class AIServiceError extends Error {}

/** No API key configured. Treated as "feature disabled", not a crash. */
export class AINotConfiguredError extends AIServiceError {}

/** The provider did not respond inside AI_CONFIG.timeoutMs. */
export class AITimeoutError extends AIServiceError {}

/** The provider returned 429. */
export class AIRateLimitedError extends AIServiceError {}

/** The provider returned a 5xx, or the network call failed outright. */
export class AIProviderError extends AIServiceError {
  status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.status = status;
  }
}

/** The provider's response did not parse as the JSON shape we require. */
export class AIOutputInvalidError extends AIServiceError {}

/** This caller has exceeded their own request budget (see rateLimiter.ts). */
export class AIRateLimitExceededError extends AIServiceError {}
