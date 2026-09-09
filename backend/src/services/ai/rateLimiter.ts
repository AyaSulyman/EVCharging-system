/**
 * Per-user rate limiting for AI calls.
 *
 * WHY THIS EXISTS. Every AI call costs real money and adds latency; without a limit, a buggy
 * client (or a driver spamming refresh) could call the provider far more than the feature ever
 * needs, since a driver only ever needs a handful of explanations per session. This is the "apply
 * rate limiting or another mechanism to prevent excessive AI usage" requirement.
 *
 * SLIDING WINDOW, IN-MEMORY. Simple and sufficient for a single Next.js instance. The known
 * limitation: this resets on redeploy and does not share state across multiple server instances.
 * In a multi-instance production deployment this would move to a shared store (Redis, or a MongoDB
 * collection with a TTL index) behind the exact same `checkAndConsume` signature — nothing above
 * this module would need to change.
 */
import { AI_CONFIG } from "./config";

const hits = new Map<string, number[]>();

/** Periodic cleanup so the map does not grow unbounded across a long-running process. */
function prune(now: number) {
  for (const [key, timestamps] of hits) {
    const kept = timestamps.filter((t) => now - t < AI_CONFIG.rateLimitWindowMs);
    if (kept.length === 0) hits.delete(key);
    else hits.set(key, kept);
  }
}

let lastPrune = 0;

/**
 * Returns true and records the hit if the caller is under budget; returns false (and records
 * nothing) if they are over it. Callers over budget get the deterministic fallback, never an
 * error — see explainRecommendation's use of this.
 */
export function checkAndConsume(userId: string): boolean {
  const now = Date.now();
  if (now - lastPrune > AI_CONFIG.rateLimitWindowMs) {
    prune(now);
    lastPrune = now;
  }

  const windowStart = now - AI_CONFIG.rateLimitWindowMs;
  const existing = (hits.get(userId) ?? []).filter((t) => t > windowStart);

  if (existing.length >= AI_CONFIG.rateLimitMax) {
    hits.set(userId, existing);
    return false;
  }

  existing.push(now);
  hits.set(userId, existing);
  return true;
}
