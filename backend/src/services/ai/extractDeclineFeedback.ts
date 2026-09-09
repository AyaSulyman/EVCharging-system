/**
 * Decline Feedback Extraction (stretch feature).
 *
 * WHAT THIS DOES AND DOES NOT DO. `answerRecommendationSchema` already lets a driver attach a
 * short free-text `reason` when declining an offer (see validation/schemas.ts — this was already
 * validated, capped at 200 chars, before this feature existed). This module turns that text into
 * a small structured hint (`{ factor, direction, summary }`) and stores it on the
 * `ReservationRequest`, visible to the driver and to staff analytics.
 *
 * IT DOES NOT TOUCH THE OPTIMIZER. A decline already re-triggers reoptimization through the
 * existing event pipeline: `rejectRecommendation` emits `recommendation.rejected`, which the
 * capacity-release consumer (optimization/consumer.ts, run by `ops:optimize`) already picks up to
 * re-plan the pool. Adding a second, AI-triggered reoptimization call here would be exactly the
 * "no second mechanism" failure mode this codebase deliberately avoids elsewhere (see
 * recommendation.service.ts's `retireRecommendation`). The scoring engine's weights (scoring.ts)
 * are untouched by this feature — the hint is recorded for transparency, not fed into scoring.
 * A future iteration could use it as an input to the *existing* scorer (never a bypass of it);
 * that is intentionally left as a documented extension point, not built speculatively here.
 *
 * SAME SAFETY NET AS explainRecommendation: not configured, rate-limited, provider failure, or
 * invalid output all resolve to "no hint extracted" — a decline always succeeds regardless of
 * what this returns.
 */
import ReservationRequest from "@/models/ReservationRequest";
import { callModel } from "./providerClient";
import { checkAndConsume } from "./rateLimiter";
import { feedbackHintSchema, type FeedbackHint } from "./schemas";
import { AI_CONFIG, isAIConfigured } from "./config";

const SYSTEM_PROMPT =
  "A driver declined a suggested EV charging reservation and gave a short reason. Classify it " +
  'into JSON only: {"factor": one of ["price","distance","duration","timing","power","other"], ' +
  '"direction": one of ["lower","closer","shorter","sooner","faster","unspecified"], "summary": ' +
  "a short neutral paraphrase under 15 words}. Output JSON only, no other text. If the reason is " +
  "unclear, unrelated, or empty, use factor \"other\" and direction \"unspecified\".";

function parseJsonLoosely(text: string): unknown {
  // Models occasionally wrap JSON in a code fence despite instructions; strip it defensively
  // rather than trusting the provider's formatting.
  const cleaned = text.trim().replace(/^```(json)?/i, "").replace(/```$/, "").trim();
  return JSON.parse(cleaned);
}

/**
 * Returns a validated hint, or null if extraction was skipped, failed, or produced output that
 * did not pass validation. Never throws — a decline must always succeed regardless of this.
 */
export async function extractDeclineFeedback(
  requestId: string,
  rawReason: string,
  actorId: string
): Promise<FeedbackHint | null> {
  // Input validation before the AI is ever called: too short to carry any signal, and already
  // capped upstream at 200 chars by answerRecommendationSchema.
  const trimmed = rawReason.trim();
  if (trimmed.length < 4) return null;

  if (!isAIConfigured()) return null;
  if (!checkAndConsume(actorId)) return null;

  try {
    const raw = await callModel({
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: trimmed },
      ],
      maxOutputTokens: 80,
      temperature: 0,
    });

    const hint = feedbackHintSchema.parse(parseJsonLoosely(raw));

    await ReservationRequest.findByIdAndUpdate(requestId, {
      $set: {
        declineFeedback: {
          rawText: trimmed,
          factor: hint.factor,
          direction: hint.direction,
          summary: hint.summary,
          model: AI_CONFIG.model,
          extractedAt: new Date(),
        },
      },
    });

    return hint;
  } catch {
    return null;
  }
}
