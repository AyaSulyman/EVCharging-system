"use client";

import { useEffect, useState } from "react";
import { Clock, MapPin, Zap, Check, X, Loader2, Info, Sparkles } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * An optimizer offer: a specific bay at a specific time, held for a few minutes while the driver
 * decides.
 *
 * THE COUNTDOWN IS THE HONEST PART OF THIS SCREEN. The bay really is held — nobody else can book it
 * — and it really does stop being held when the timer reaches zero. A timer that did not mean
 * anything would be worse than no timer, so this counts down from a figure the *server* computed and
 * never recomputes it from `expiresAt` against the device clock. A phone an hour behind would
 * otherwise show a comfortable four minutes on a hold that lapsed long ago, and the driver would tap
 * accept on a bay that is gone.
 *
 * EXPIRY IS NOT FRAMED AS A FAILURE. The card switches to "find me another time" rather than an
 * error, because accepting late is a supported path server-side: it re-runs the search and answers
 * with a new offer. Showing a dead end here would contradict what the API actually does.
 *
 * Tokens only — primary/volt/ink/line from the design system. Touch targets are 44px because these
 * two buttons are pressed in a hurry, on a phone, against a clock.
 */

export interface Offer {
  _id: string;
  startTime: string;
  endTime: string;
  durationMinutes: number;
  score: number;
  reasons: string[];
  rationale?: string;
  alternatives?: { chargerId: string; startTime: string; score: number }[];
  expiresAt: string;
  secondsRemaining: number;
  chargerId?: { label?: string; connectorType?: string; powerKW?: number } | string;
  stationId?: { name?: string; address?: string } | string;
}

/** Populated refs arrive as objects; unpopulated ones as id strings. Only the former have labels. */
function field(value: Offer["chargerId"] | Offer["stationId"], key: string): string {
  if (!value || typeof value === "string") return "";
  return (value as Record<string, string>)[key] ?? "";
}

function clock(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function time(iso: string): string {
  return new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
}

export function OfferCard({
  offer,
  onAccept,
  onDecline,
  busy = false,
  fetchExplanation,
}: {
  offer: Offer;
  onAccept: (offer: Offer) => void;
  /** `reason` is the driver's optional free-text feedback, empty string if they skipped it. */
  onDecline: (offer: Offer, reason: string) => void;
  busy?: boolean;
  /**
   * Optional: fetches the AI-generated explanation for this offer. Left undefined-safe so the
   * card still renders the existing rule-based rationale/reasons if this prop is not passed —
   * the AI layer is additive, never a dependency of the core accept/decline flow.
   */
  fetchExplanation?: (offerId: string) => Promise<{ text: string; source: "ai" | "rule_based" } | null>;
}) {
  // Seeded from the server's figure and ticked locally. The server's number is the truth; this is
  // only the animation between polls.
  const [left, setLeft] = useState(offer.secondsRemaining);
  const [total] = useState(Math.max(1, offer.secondsRemaining));

  // AI explanation — additive to the rule-based rationale/reasons already written at issue time.
  // Starts as the existing rule-based text (never a blank/loading state) and is quietly upgraded
  // in place if a validated AI explanation comes back; on any failure it just stays as-is.
  const [explanation, setExplanation] = useState<{ text: string; source: "ai" | "rule_based" } | null>(
    offer.rationale || offer.reasons?.[0]
      ? { text: offer.rationale || offer.reasons[0], source: "rule_based" }
      : null
  );

  // Feedback-on-decline (stretch feature) — collapsed by default; "No thanks" reveals it rather
  // than declining immediately, so leaving feedback is optional and never adds a required step.
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [feedbackText, setFeedbackText] = useState("");

  useEffect(() => setLeft(offer.secondsRemaining), [offer.secondsRemaining, offer._id]);

  useEffect(() => {
    if (!fetchExplanation || offer.secondsRemaining <= 0) return;
    let cancelled = false;
    fetchExplanation(offer._id).then((result) => {
      if (!cancelled && result) setExplanation(result);
    });
    return () => {
      cancelled = true;
    };
    // Only re-fetch when the offer itself changes, not on every re-render from the countdown.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [offer._id]);

  useEffect(() => {
    if (left <= 0) return;
    const t = setInterval(() => setLeft((n) => Math.max(0, n - 1)), 1000);
    return () => clearInterval(t);
  }, [left]);

  const expired = left <= 0;
  // Under a minute is genuinely short. A calm-looking timer at 0:20 would be misleading rather than
  // restful, so the last minute is coloured with the warning token.
  const urgent = left > 0 && left <= 60;
  const pct = Math.max(0, Math.min(100, (left / total) * 100));

  return (
    <article
      className={cn(
        "rounded-xl2 border bg-surface p-5 shadow-card transition",
        expired ? "border-line opacity-75" : "border-primary/30 shadow-lift"
      )}
    >
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs font-semibold uppercase tracking-wide text-primary">
            We found you a charger
          </p>
          <h3 className="mt-1 font-display text-lg font-semibold text-ink">
            {new Date(offer.startTime).toLocaleDateString("en-US", {
              weekday: "short",
              month: "short",
              day: "numeric",
            })}
          </h3>
          <p className="mt-0.5 text-sm text-ink-soft">
            {time(offer.startTime)} – {time(offer.endTime)} · {offer.durationMinutes} min
          </p>
        </div>

        <div
          className={cn(
            "rounded-lg px-3 py-2 text-right",
            expired ? "bg-line/50" : urgent ? "bg-volt-light" : "bg-primary-light"
          )}
          // Polite, not assertive: a per-second live region would interrupt a screen reader
          // continuously for the whole five minutes.
          aria-live="polite"
        >
          <p
            className={cn(
              "font-mono text-xl font-bold tabular-nums",
              expired ? "text-ink-soft" : urgent ? "text-volt" : "text-primary"
            )}
          >
            {expired ? "—" : clock(left)}
          </p>
          <p className="text-[11px] font-medium uppercase tracking-wide text-ink-soft">
            {expired ? "hold ended" : "held for you"}
          </p>
        </div>
      </header>

      {!expired && (
        <div
          className="mt-3 h-1.5 overflow-hidden rounded-full bg-line"
          role="progressbar"
          aria-label="Time left on this hold"
          aria-valuenow={left}
          aria-valuemin={0}
          aria-valuemax={total}
        >
          <div
            className={cn(
              "h-full rounded-full transition-all duration-1000 ease-linear",
              urgent ? "bg-volt" : "bg-primary"
            )}
            style={{ width: `${pct}%` }}
          />
        </div>
      )}

      <dl className="mt-4 grid gap-2 text-sm text-ink-soft">
        <div className="flex items-center gap-2">
          <MapPin className="h-4 w-4 shrink-0" aria-hidden />
          <dt className="sr-only">Station</dt>
          <dd className="truncate">{field(offer.stationId, "name") || "Station"}</dd>
        </div>
        <div className="flex items-center gap-2">
          <Zap className="h-4 w-4 shrink-0" aria-hidden />
          <dt className="sr-only">Charger</dt>
          <dd className="truncate">
            {field(offer.chargerId, "label") || "Charger"}
            {field(offer.chargerId, "connectorType") &&
              ` · ${field(offer.chargerId, "connectorType")}`}
            {field(offer.chargerId, "powerKW") && ` · ${field(offer.chargerId, "powerKW")} kW`}
          </dd>
        </div>
        <div className="flex items-center gap-2">
          <Clock className="h-4 w-4 shrink-0" aria-hidden />
          <dt className="sr-only">Deposit</dt>
          <dd>A deposit confirms it — you have 10 minutes to pay once you accept</dd>
        </div>
      </dl>

      {/* Why this one. Written at the moment the choice was made: the occupancy and the weights that
          produced it are both gone by the time anyone asks, so it cannot be recomputed later. The
          AI explanation, when available, replaces the plain rule-based line in place — it never
          changes which offer this is, only how the same underlying facts are phrased. */}
      {explanation && (
        <div className="mt-4 rounded-lg bg-canvas p-3">
          <p className="flex items-start gap-2 text-sm text-ink">
            {explanation.source === "ai" ? (
              <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden />
            ) : (
              <Info className="mt-0.5 h-4 w-4 shrink-0 text-ink-soft" aria-hidden />
            )}
            <span>{explanation.text}</span>
          </p>
          {offer.reasons?.length > 1 && (
            <ul className="mt-2 space-y-1 pl-6 text-xs text-ink-soft">
              {offer.reasons.slice(1, 3).map((r) => (
                <li key={r}>{r}</li>
              ))}
            </ul>
          )}
          {/* Shown, never held — freezing three bays to fill one is the inventory freeze the short
              window exists to prevent. Saying so stops the offer looking like the last thing left. */}
          {offer.alternatives && offer.alternatives.length > 0 && (
            <p className="mt-2 pl-6 text-xs text-ink-soft">
              {offer.alternatives.length} other time{offer.alternatives.length > 1 ? "s" : ""} would
              also have worked — this one scored highest
            </p>
          )}
        </div>
      )}

      <div className="mt-5 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => onAccept(offer)}
          disabled={busy}
          className="btn-primary min-h-[44px] flex-1"
        >
          {busy ? (
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
          ) : (
            <Check className="h-4 w-4" aria-hidden />
          )}
          {expired ? "Find me another time" : "Take this charger"}
        </button>

        {!expired && !feedbackOpen && (
          <button
            type="button"
            onClick={() => setFeedbackOpen(true)}
            disabled={busy}
            className="btn-secondary min-h-[44px] disabled:opacity-60"
          >
            <X className="h-4 w-4" aria-hidden />
            No thanks
          </button>
        )}
      </div>

      {/* Optional feedback on decline. Skippable — "Decline" with an empty box behaves exactly
          like the old single-step decline. What is typed here is only ever used to extract a
          small, validated hint (see extractDeclineFeedback.ts) for transparency; it cannot change
          which charger or time you are offered next — the scheduler decides that. */}
      {feedbackOpen && !expired && (
        <div className="mt-3 rounded-lg border border-line bg-canvas p-3">
          <label htmlFor={`decline-reason-${offer._id}`} className="text-xs font-medium text-ink-soft">
            Optional — tell us why, and we&apos;ll factor it in
          </label>
          <textarea
            id={`decline-reason-${offer._id}`}
            value={feedbackText}
            onChange={(e) => setFeedbackText(e.target.value.slice(0, 200))}
            maxLength={200}
            rows={2}
            placeholder="e.g. too far, or I need something cheaper"
            className="mt-1 w-full rounded-md border border-line bg-surface p-2 text-sm text-ink outline-none focus:border-primary"
          />
          <div className="mt-2 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                setFeedbackOpen(false);
                setFeedbackText("");
              }}
              disabled={busy}
              className="min-h-[36px] rounded-md px-3 text-sm text-ink-soft hover:bg-line/40"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => onDecline(offer, feedbackText.trim())}
              disabled={busy}
              className="btn-secondary min-h-[36px] px-3 text-sm disabled:opacity-60"
            >
              Decline
            </button>
          </div>
        </div>
      )}

      {expired && (
        <p className="mt-3 text-xs text-ink-soft">
          The hold ran out, so this time may have gone to someone else. Asking again re-runs the
          search — you have not lost your place in the queue.
        </p>
      )}
    </article>
  );
}
