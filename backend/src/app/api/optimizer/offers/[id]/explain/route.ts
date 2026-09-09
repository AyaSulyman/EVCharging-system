/**
 * AI-Generated Recommendation Explanation for one offer.
 *
 * READ-ONLY AND SIDE-EFFECT-FREE BY DESIGN. This endpoint cannot accept an offer, decline one, or
 * change a score — it only returns text describing a decision the optimizer already made. That is
 * deliberate: the AI feature required by the assignment is kept out of the booking path entirely,
 * so a provider outage or a bad model response can never block a driver from actually reserving a
 * charger.
 *
 * ALWAYS 200. Every failure mode inside explainRecommendation() (not configured, rate-limited,
 * provider error, invalid output) resolves to the existing rule-based text rather than an error
 * response — from the frontend's perspective there is no "AI failed" state to handle, only
 * `source: "ai" | "rule_based"` for optional UI treatment (e.g. a small "AI" badge).
 */
import { requireAuth } from "@/middleware/auth";
import { connectDB } from "@/config/database";
import Recommendation from "@/models/Recommendation";
import { objectId } from "@/validation";
import { explainRecommendation } from "@/services/ai/explainRecommendation";
import { errorResponse, json, preflight } from "@/utils/response";

export const dynamic = "force-dynamic";
export const OPTIONS = preflight;

const ERRORS = {
  RECOMMENDATION_NOT_FOUND: { status: 404, error: "That offer no longer exists" },
  FORBIDDEN: { status: 403, error: "Forbidden" },
};

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireAuth(req);
    const { id } = await params;

    // The id comes from the URL, not a trusted internal source — validated exactly like any
    // other user-supplied input before it touches the database or the AI layer.
    const parsed = objectId.safeParse(id);
    if (!parsed.success) return json({ error: "Invalid offer id" }, { status: 400 });

    await connectDB();

    const owner = await Recommendation.findById(parsed.data).select("userId").lean<{
      userId: unknown;
    } | null>();
    if (!owner) return json({ error: ERRORS.RECOMMENDATION_NOT_FOUND.error }, { status: 404 });

    const isOwner = String(owner.userId) === auth.id;
    const privileged = auth.role === "admin" || auth.role === "staff";
    if (!isOwner && !privileged) {
      return json({ error: ERRORS.FORBIDDEN.error }, { status: 403 });
    }

    const result = await explainRecommendation(parsed.data, auth.id);
    return json(result);
  } catch (err) {
    return errorResponse(err, "Failed to load an explanation", ERRORS);
  }
}
