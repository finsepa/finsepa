/**
 * Finsepa Rating alerts (prepared only — never sent from here) for followed (watchlist) stocks,
 * gated by the same plan rule as the API. At most one alert per company per trading day, picked by
 * priority: Exceptional > Opportunity opened > zone changed > Fundamentals weakened > Opportunity ended.
 */

import { decideRatingAccess } from "@/lib/finsepa-rating/access";
import { normalizeRatingTicker } from "@/lib/finsepa-rating/record";
import type { RatingSeries } from "@/lib/finsepa-rating/types";
import { ratingZoneFor, ratingZoneIndex } from "@/lib/finsepa-rating/zones";

export const RATING_ALERT_PRIORITY = [
  "exceptional",
  "opportunity_opened",
  "zone_changed",
  "fundamentals_weakened",
  "opportunity_ended",
] as const;

export type RatingAlertKind = (typeof RATING_ALERT_PRIORITY)[number];

export type RatingAlertEvent = {
  ticker: string;
  kind: RatingAlertKind;
  /** One key per company per trading day, so re-runs and lower-priority events never duplicate. */
  eventKey: string;
  asOf: string;
  title: string;
  body: string;
};

export type RatingAlertDelivery = RatingAlertEvent & { userId: string; dedupeKey: string };

/** All candidate events at series index `i` (vs. the previous close), unprioritized. */
export function ratingAlertCandidates(ticker: string, series: RatingSeries, i: number): RatingAlertEvent[] {
  if (i < 1 || i >= series.d.length) return [];
  const cur = series.s[i];
  const prev = series.s[i - 1];
  if (cur == null || prev == null) return [];
  const asOf = series.d[i]!;
  const t = normalizeRatingTicker(ticker);
  const eventKey = `rating:${t}:${asOf}`;
  const out: RatingAlertEvent[] = [];
  const mk = (kind: RatingAlertKind, title: string, body: string) => out.push({ ticker: t, kind, eventKey, asOf, title, body });

  // Transitions need a known state on both closes: an unavailable month never opens or ends a period.
  if (series.x[i] === 1 && series.x[i - 1] === 0) {
    mk(
      "exceptional",
      `${t} is Exceptional`,
      `The monthly Opportunity filter flagged ${t} while the S&P 500 is at least 20% below its 252-day high.`,
    );
  }
  if (series.o[i] === 1 && series.o[i - 1] === 0) {
    mk("opportunity_opened", `${t} entered an Opportunity period`, `The monthly Opportunity filter flagged ${t}.`);
  }
  if (ratingZoneIndex(cur) !== ratingZoneIndex(prev)) {
    const from = ratingZoneFor(prev)!;
    const to = ratingZoneFor(cur)!;
    mk(
      "zone_changed",
      `${t} rating is now ${to.label} (${cur})`,
      `Finsepa Rating moved from ${from.label} to ${to.label} after the ${asOf} close.`,
    );
  }
  if (series.f[i] === 1) {
    mk(
      "fundamentals_weakened",
      `${t} fundamentals weakened`,
      `A sharp drop in Business, Growth or Financial Health in the new monthly snapshot lowered ${t}'s rating.`,
    );
  }
  if (series.o[i] === 0 && series.o[i - 1] === 1) {
    mk("opportunity_ended", `${t} Opportunity period ended`, `The monthly Opportunity filter no longer flags ${t}.`);
  }
  return out;
}

/** Highest-priority event for the latest close (0 or 1 events). */
export function detectRatingAlertEvents(ticker: string, series: RatingSeries, index = series.d.length - 1): RatingAlertEvent[] {
  const candidates = ratingAlertCandidates(ticker, series, index);
  if (!candidates.length) return [];
  candidates.sort((a, b) => RATING_ALERT_PRIORITY.indexOf(a.kind) - RATING_ALERT_PRIORITY.indexOf(b.kind));
  return [candidates[0]!];
}

export function prepareRatingAlertDeliveries(args: {
  followers: readonly { userId: string; ticker: string }[];
  isPro: (userId: string) => boolean;
  isCovered: (ticker: string) => boolean;
  eventsByTicker: ReadonlyMap<string, readonly RatingAlertEvent[]>;
  alreadyDelivered?: ReadonlySet<string>;
}): RatingAlertDelivery[] {
  const seen = new Set<string>(args.alreadyDelivered ?? []);
  const out: RatingAlertDelivery[] = [];
  for (const f of args.followers) {
    const ticker = normalizeRatingTicker(f.ticker);
    const events = args.eventsByTicker.get(ticker);
    if (!events?.length) continue;
    const access = decideRatingAccess({
      signedIn: true,
      isPro: args.isPro(f.userId),
      ticker,
      covered: args.isCovered(ticker),
    });
    if (access !== "full") continue;
    for (const e of events) {
      const dedupeKey = `${f.userId}|${e.eventKey}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      out.push({ ...e, userId: f.userId, dedupeKey });
    }
  }
  return out;
}
