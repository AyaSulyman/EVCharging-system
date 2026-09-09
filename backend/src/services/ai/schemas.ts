import { z } from "zod";

/**
 * The exact, minimal shape sent to the model for an explanation. Nothing wider than this ever
 * leaves the server: no user id, no email, no raw coordinates, no full alternatives list, no
 * history. This is "control the amount of information sent to the model" made concrete and
 * checked, not just a comment — building this object through the schema means a field added to
 * the Recommendation document later does not silently start being sent to a third party.
 */
export const explanationContextSchema = z.object({
  stationName: z.string().trim().min(1).max(120),
  chargerLabel: z.string().trim().max(60).optional(),
  powerKW: z.number().nonnegative().max(1000).optional(),
  pricePerKWh: z.number().nonnegative().max(10).optional(),
  distanceKm: z.number().nonnegative().max(2000).optional(),
  durationMinutes: z.number().int().positive().max(240),
  score: z.number(),
  /** Rounded, human-scale factor contributions — not the internal raw weight constants. */
  topFactors: z
    .array(
      z.object({
        factor: z.string().max(40),
        note: z.string().max(80),
      })
    )
    .max(3),
});

export type ExplanationContext = z.infer<typeof explanationContextSchema>;

/**
 * Validates the model's raw text before it is trusted for anything.
 *
 * Deliberately conservative: this is display copy shown to a paying customer inside a live
 * product, so it must be short, plain, and free of anything that looks like an instruction,
 * a link, or injected markup — regardless of what the model was asked to produce.
 */
const FORBIDDEN_PATTERN = /https?:\/\/|www\.|<[a-z]|ignore (all|previous|the) instructions|system prompt/i;

export const explanationOutputSchema = z
  .string()
  .trim()
  .min(8, "Explanation too short")
  .max(420, "Explanation too long")
  .refine((s) => !FORBIDDEN_PATTERN.test(s), "Explanation contains disallowed content");

/** Structured hint extracted from a driver's free-text decline reason. Intentionally narrow. */
export const feedbackHintSchema = z.object({
  factor: z.enum(["price", "distance", "duration", "timing", "power", "other"]),
  direction: z.enum(["lower", "closer", "shorter", "sooner", "faster", "unspecified"]),
  /** A short, sanitized paraphrase for staff/driver display — never the raw model output verbatim. */
  summary: z.string().trim().min(3).max(140),
});

export type FeedbackHint = z.infer<typeof feedbackHintSchema>;
