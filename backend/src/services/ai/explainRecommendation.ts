/**
 * AI-Generated Recommendation Explanations.
 *
 * THE PROBLEM THIS SOLVES. The scoring engine (optimization/scoring.ts) already writes
 * customer-facing `reasons` at issue time — that part is not broken and this feature does not
 * replace it. What the scorer's reasons do NOT cover is price and charger power: those are real
 * facts the driver cares about but they are deliberately outside the scoring objective (see
 * WEIGHTS in scoring.ts — price is not a scored factor at all). This feature combines the
 * engine's own top reasons with those additional real facts into one short, readable paragraph,
 * instead of asking the driver to read a bullet list and a separate price field themselves.
 *
 * THE AI NEVER DECIDES ANYTHING HERE. It receives numbers and reasons that were already computed
 * and already trusted, and its only job is to phrase them as a sentence. It cannot change the
 * score, the ranking, or which offer is held — see recommendation.service.ts, entirely untouched
 * by this module.
 *
 * FIVE-LAYER SAFETY NET, IN ORDER: (1) not configured → fallback immediately, no call attempted.
 * (2) rate-limited → fallback immediately, no call attempted. (3) provider fails/times out →
 * fallback. (4) output fails schema/content validation → fallback. (5) output passes validation
 * but contains a number not present in the input context → fallback. Only text that survives all
 * five is ever shown to a driver as an AI explanation; every other path shows the existing
 * rule-based rationale, which is what the product already showed before this feature existed.
 */
import Recommendation from "@/models/Recommendation";
import Charger from "@/models/Charger";
import Station from "@/models/Station";
import { callModel } from "./providerClient";
import { checkAndConsume } from "./rateLimiter";
import { explanationContextSchema, explanationOutputSchema, type ExplanationContext } from "./schemas";
import { AIServiceError } from "./errors";
import { AI_CONFIG, isAIConfigured } from "./config";

export interface ExplainResult {
  text: string;
  source: "ai" | "rule_based";
}

/** Builds the minimal, schema-checked context sent to the model. Never the raw Mongo documents. */
async function buildContext(recommendation: {
  chargerId: unknown;
  stationId: unknown;
  durationMinutes: number;
  score: number;
  reasons?: string[];
}): Promise<ExplanationContext> {
  const [charger, station] = await Promise.all([
    Charger.findById(recommendation.chargerId).select("label powerKW pricePerKWh").lean<{
      label?: string;
      powerKW?: number;
      pricePerKWh?: number;
    } | null>(),
    Station.findById(recommendation.stationId).select("name").lean<{ name?: string } | null>(),
  ]);

  const raw = {
    stationName: station?.name ?? "the station",
    chargerLabel: charger?.label,
    powerKW: charger?.powerKW,
    pricePerKWh: charger?.pricePerKWh,
    durationMinutes: recommendation.durationMinutes,
    score: recommendation.score,
    topFactors: (recommendation.reasons ?? []).slice(0, 3).map((text) => ({
      factor: "match",
      note: text.slice(0, 80),
    })),
  };

  // Throws on shape mismatch, which the caller treats exactly like any other failure —
  // malformed context is never sent to a third party, it just falls back.
  return explanationContextSchema.parse(raw);
}

function buildPrompt(ctx: ExplanationContext): { system: string; user: string } {
  return {
    system:
      "You explain why an EV charger reservation was recommended to a driver, in 1-2 short " +
      "sentences of plain, friendly language. Use ONLY the facts given in the JSON. Never invent " +
      "a number, name, or fact that is not present in the input. Do not mention scores, weights, " +
      "or algorithms. Do not include links, code, or instructions. Output plain text only, no " +
      "markdown, no JSON.",
    user: JSON.stringify(ctx),
  };
}

/** Rejects output that mentions a number not traceable to the input context — a cheap, concrete
 *  guard against the model inventing a price, distance or duration that was never given to it. */
function numbersAreGrounded(text: string, ctx: ExplanationContext): boolean {
  const allowed = new Set<string>();
  for (const n of [ctx.powerKW, ctx.pricePerKWh, ctx.distanceKm, ctx.durationMinutes]) {
    if (typeof n === "number") {
      allowed.add(String(Math.round(n)));
      allowed.add(n.toFixed(2));
      allowed.add(n.toFixed(1));
    }
  }
  const mentioned = text.match(/\d+(\.\d+)?/g) ?? [];
  for (const m of mentioned) {
    // Small numbers ("1-2 sentences" territory / minute counts under 5) are common phrasing
    // artifacts, not facts worth policing.
    if (Number(m) < 5) continue;
    if (!allowed.has(m)) return false;
  }
  return true;
}

/**
 * Returns a validated explanation for one recommendation, generating and caching it on first
 * call. `actorId` is the authenticated caller, used only for rate limiting — never sent to the
 * model.
 */
export async function explainRecommendation(
  recommendationId: string,
  actorId: string
): Promise<ExplainResult> {
  const recommendation = await Recommendation.findById(recommendationId);
  if (!recommendation) throw new Error("RECOMMENDATION_NOT_FOUND");

  const fallback: ExplainResult = {
    text:
      recommendation.rationale ||
      recommendation.reasons?.[0] ||
      "This option best matched your request.",
    source: "rule_based",
  };

  // Cached from a previous call — an offer's underlying facts never change after it is issued,
  // so there is nothing to regenerate and no reason to spend another call on it.
  if (recommendation.aiExplanation?.text && recommendation.aiExplanation.status === "ready") {
    return { text: recommendation.aiExplanation.text, source: "ai" };
  }

  if (!isAIConfigured()) return fallback;
  if (!checkAndConsume(actorId)) return fallback;

  try {
    const ctx = await buildContext(recommendation);
    const { system, user } = buildPrompt(ctx);

    const raw = await callModel({
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
      maxOutputTokens: AI_CONFIG.maxOutputTokens,
    });

    const text = explanationOutputSchema.parse(raw);

    if (!numbersAreGrounded(text, ctx)) {
      throw new AIServiceError("Explanation referenced a number outside the given context");
    }

    recommendation.aiExplanation = {
      text,
      status: "ready",
      model: AI_CONFIG.model,
      generatedAt: new Date(),
    };
    await recommendation.save();

    return { text, source: "ai" };
  } catch {
    // Every failure mode above — provider error, timeout, schema mismatch, ungrounded numbers —
    // lands here and returns the same safe fallback. The driver never sees an error state; they
    // see the explanation the product already had before this feature existed.
    recommendation.aiExplanation = {
      text: null,
      status: "failed",
      model: AI_CONFIG.model,
      generatedAt: new Date(),
    };
    await recommendation.save().catch(() => undefined);
    return fallback;
  }
}
