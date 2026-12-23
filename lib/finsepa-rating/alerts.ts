/**
 * Finsepa Rating alerts for followed (watchlist) stocks — Pro only (the Free sample tickers that the
 * Rating tab shows to Free users never produce alerts). At most one alert per user, company and
 * trading day: the user's disabled categories are dropped first, then the highest-priority remaining
 * event wins: Exceptional > Opportunity opened > Buy / Strong Buy upgrade or other zone change >
 * Fundamentals weakened > Opportunity ended. A zone change is either a Buy / Strong Buy upgrade
 * (confirmed score crossing 70 or 85 upward; one event even when it jumps both) or, exclusively,
 * any other zone change (including Strong Buy down to Buy).
 */

import { normalizeRatingTicker } from "@/lib/finsepa-rating/record";
import type { RatingFullPayload, RatingSeries } from "@/lib/finsepa-rating/types";
import { RATING_ZONE_BOUNDS, ratingZoneFor, ratingZoneIndex, type RatingZoneId } from "@/lib/finsepa-rating/zones";
import {
  RATING_ALERT_NOTIFICATION_KIND,
  RATING_ALERT_PREFERENCES_ALL_ON,
  ratingAlertHref,
  type RatingAlertPreferences,
} from "@/lib/notifications/rating-alert-model";

export const RATING_ALERT_PRIORITY = [
  "exceptional",
  "opportunity_opened",
  "buy_signal",
  "zone_changed",
  "fundamentals_weakened",
  "opportunity_ended",
] as const;

export type RatingAlertKind = (typeof RATING_ALERT_PRIORITY)[number];

/** Buy and Strong Buy zone floors. */
const BUY_UPGRADE_THRESHOLDS = [RATING_ZONE_BOUNDS[2], RATING_ZONE_BOUNDS[3]] as const;

/** Settings toggle that controls each event kind. */
export const RATING_ALERT_CATEGORY: Record<RatingAlertKind, keyof RatingAlertPreferences> = {
  exceptional: "opportunities",
  opportunity_opened: "opportunities",
  buy_signal: "buySignals",
  zone_changed: "changes",
  fundamentals_weakened: "fundamentals",
  opportunity_ended: "opportunities",
};

export type RatingAlertEvent = {
  ticker: string;
  kind: RatingAlertKind;
  /** One key per company per trading day, so re-runs and lower-priority events never duplicate. */
  eventKey: string;
  asOf: string;
  title: string;
  body: string;
  score: number;
  previousScore: number;
  zone: RatingZoneId;
  /** Set by the runner; absent means genuine archive. */
  source?: RatingAlertSource;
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
  const zone = ratingZoneFor(cur)!.id;
  const out: RatingAlertEvent[] = [];
  const mk = (kind: RatingAlertKind, title: string, body: string) =>
    out.push({ ticker: t, kind, eventKey, asOf, title, body, score: cur, previousScore: prev, zone });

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
    const body = `Finsepa Rating moved from ${from.label} to ${to.label} after the ${asOf} close.`;
    if (isBuyUpgrade(prev, cur)) mk("buy_signal", `${t} upgraded to ${to.label} (${cur})`, body);
    else mk("zone_changed", `${t} rating is now ${to.label} (${cur})`, body);
  }
  if (series.f[i] === 1) {
    mk(
      "fundamentals_weakened",
      `${t} fundamentals weakened`,
      `Sharp decline in Business, Growth or Financial Health in the new monthly snapshot. Finsepa Rating is ${cur} (previously ${prev}).`,
    );
  }
  if (series.o[i] === 0 && series.o[i - 1] === 1) {
    mk("opportunity_ended", `${t} Opportunity period ended`, `The monthly Opportunity filter no longer flags ${t}.`);
  }
  return out;
}

/** Confirmed score crossing 70 (Buy) or 85 (Strong Buy) from below. */
export function isBuyUpgrade(prev: number, cur: number): boolean {
  return BUY_UPGRADE_THRESHOLDS.some((b) => prev < b && cur >= b);
}

function byPriority(a: RatingAlertEvent, b: RatingAlertEvent): number {
  return RATING_ALERT_PRIORITY.indexOf(a.kind) - RATING_ALERT_PRIORITY.indexOf(b.kind);
}

/** Highest-priority event among the kinds the user's toggles allow (preferences filter first). */
export function pickRatingAlertForPreferences(
  candidates: readonly RatingAlertEvent[],
  prefs: RatingAlertPreferences = RATING_ALERT_PREFERENCES_ALL_ON,
): RatingAlertEvent | null {
  const allowed = candidates.filter((e) => prefs[RATING_ALERT_CATEGORY[e.kind]]);
  return allowed.length ? [...allowed].sort(byPriority)[0]! : null;
}

/** Highest-priority event for the close at `index` (0 or 1 events), all categories enabled. */
export function detectRatingAlertEvents(ticker: string, series: RatingSeries, index = series.d.length - 1): RatingAlertEvent[] {
  const picked = pickRatingAlertForPreferences(ratingAlertCandidates(ticker, series, index));
  return picked ? [picked] : [];
}

/**
 * Series index alerts may use, or null: archive coverage with its own (non-fallback) score, not
 * stale, whose last scored close is exactly the latest completed session. A ticker whose refresh
 * is behind, or an older close seen late, never produces an alert (no backlog).
 */
export function latestFreshRatingAlertIndex(payload: RatingFullPayload, latestSession: string): number | null {
  if (payload.coverage.kind !== "archive" || payload.coverage.previewFrom) return null;
  if (payload.asOf.stale || payload.asOf.close !== latestSession || payload.asOf.scored !== latestSession) return null;
  const i = payload.series.d.length - 1;
  if (i < 1 || payload.series.d[i] !== latestSession || payload.series.s[i] == null) return null;
  return i;
}

/** Where the alerted score comes from. Only genuine `archive` scores carry Opportunity / Exceptional. */
export type RatingAlertSource = "archive" | "preview" | "archive_fallback" | "supplement";

/** Kinds allowed off the genuine archive (they don't depend on the archived Opportunity flags). */
export const PREVIEW_ALERT_KINDS = ["buy_signal", "zone_changed", "fundamentals_weakened"] as const satisfies readonly RatingAlertKind[];

/** Non-archive source of the payload the Rating API serves, or null (genuine archive / no fresh score). */
export function previewAlertSource(payload: RatingFullPayload): Exclude<RatingAlertSource, "archive"> | null {
  if (payload.asOf.stale || !payload.current) return null;
  const c = payload.coverage;
  if (c.kind === "preview") return "preview";
  if (c.kind === "archive") return c.previewFrom ? "archive_fallback" : null;
  return "supplement";
}

/**
 * Series index a Preview, supplementary or stale-archive-fallback payload (the one the Rating API
 * serves) may alert on, or null. Requires a fresh score on the latest completed session and on the
 * exchange session right before it (no gap), and never the close where archived rows hand over to
 * Preview rows (two methods).
 */
export function previewAlertIndex(payload: RatingFullPayload, latestSession: string, previousSession: string): number | null {
  if (!previewAlertSource(payload)) return null;
  if (payload.asOf.close !== latestSession || payload.asOf.scored !== latestSession) return null;
  const s = payload.series;
  const i = s.d.length - 1;
  if (i < 1 || s.d[i] !== latestSession || s.d[i - 1] !== previousSession) return null;
  if (s.s[i] == null || s.s[i - 1] == null) return null;
  const c = payload.coverage;
  const from = c.kind === "archive" || c.kind === "supplement" ? (c.previewFrom ?? null) : null;
  if (from && s.d[i - 1]! < from && s.d[i]! >= from) return null;
  return i;
}

/** Zone-change / weaker-fundamentals events at {@link previewAlertIndex}, tagged with their source. */
export function previewAlertCandidates(payload: RatingFullPayload, latestSession: string, previousSession: string): RatingAlertEvent[] {
  const i = previewAlertIndex(payload, latestSession, previousSession);
  const source = previewAlertSource(payload);
  if (i == null || !source) return [];
  const allowed = new Set<RatingAlertKind>(PREVIEW_ALERT_KINDS);
  return ratingAlertCandidates(payload.ticker, payload.series, i)
    .filter((e) => allowed.has(e.kind))
    .map((e) => ({ ...e, source }));
}

/**
 * One ticker's alert evaluation. `archiveOnly`: the archive's own payload (archive coverage only);
 * when it is fresh at the latest session it is the genuine archive path (every kind). Otherwise
 * `served` (the Rating API payload: Preview, supplementary, or the stale-archive fallback) may
 * produce zone changes and weaker fundamentals only. Null when neither has a fresh score.
 */
export function evaluateRatingAlertTicker(args: {
  ticker: string;
  archiveOnly: RatingFullPayload | null;
  served: () => RatingFullPayload | null;
  latestSession: string;
  previousSession: string;
}): { source: RatingAlertSource; events: RatingAlertEvent[]; name: string } | null {
  const a = args.archiveOnly;
  const ai = a ? latestFreshRatingAlertIndex(a, args.latestSession) : null;
  if (a && ai != null) {
    // Same two-consecutive-session rule as served payloads; the API serves this payload, so no fallback.
    if (a.series.d[ai - 1] !== args.previousSession || a.series.s[ai - 1] == null) return null;
    const events = ratingAlertCandidates(args.ticker, a.series, ai).map((e) => ({ ...e, source: "archive" as const }));
    return { source: "archive", events, name: a.name?.trim() || args.ticker };
  }
  const p = args.served();
  const source = p ? previewAlertSource(p) : null;
  if (!p || !source || previewAlertIndex(p, args.latestSession, args.previousSession) == null) return null;
  return { source, events: previewAlertCandidates(p, args.latestSession, args.previousSession), name: p.name?.trim() || args.ticker };
}

export type RatingAlertNotificationRow = {
  user_id: string;
  kind: typeof RATING_ALERT_NOTIFICATION_KIND;
  ticker: string;
  title: string;
  body: string;
  href: string;
  payload: Record<string, unknown>;
  /** `rating:<TICKER>:<close>` — with the single kind, the table's unique key is per user, ticker and day. */
  dedupe_key: string;
};

/** In-app row (and push copy) for one delivery; the feed opens the Rating tab at the alerted close. */
export function ratingAlertNotificationRow(
  d: RatingAlertDelivery,
  identity: { name: string; logoUrl?: string },
): RatingAlertNotificationRow {
  const prefix = `${d.ticker} `;
  return {
    user_id: d.userId,
    kind: RATING_ALERT_NOTIFICATION_KIND,
    ticker: d.ticker,
    title: d.title,
    body: d.body,
    href: ratingAlertHref(d.ticker, d.asOf),
    payload: {
      symbol: d.ticker,
      companyName: identity.name,
      logoUrl: identity.logoUrl,
      ratingKind: d.kind,
      category: RATING_ALERT_CATEGORY[d.kind],
      headline: d.title.startsWith(prefix) ? d.title.slice(prefix.length) : d.title,
      score: d.score,
      previousScore: d.previousScore,
      zone: d.zone,
      asOf: d.asOf,
      source: d.source ?? "archive",
    },
    dedupe_key: d.eventKey,
  };
}

/**
 * Watchlist followers → deliveries. `eventsByTicker` holds every candidate for the ticker's fresh
 * close (unprioritized); each Pro follower gets the highest-priority one their toggles allow.
 * Free users never receive rating alerts, including for the Free sample tickers.
 */
export function prepareRatingAlertDeliveries(args: {
  followers: readonly { userId: string; ticker: string }[];
  isPro: (userId: string) => boolean;
  isCovered: (ticker: string) => boolean;
  eventsByTicker: ReadonlyMap<string, readonly RatingAlertEvent[]>;
  preferencesFor?: (userId: string) => RatingAlertPreferences;
  alreadyDelivered?: ReadonlySet<string>;
}): RatingAlertDelivery[] {
  const seen = new Set<string>(args.alreadyDelivered ?? []);
  const out: RatingAlertDelivery[] = [];
  for (const f of args.followers) {
    const ticker = normalizeRatingTicker(f.ticker);
    const events = args.eventsByTicker.get(ticker);
    if (!events?.length || !args.isPro(f.userId) || !args.isCovered(ticker)) continue;
    const e = pickRatingAlertForPreferences(events, args.preferencesFor?.(f.userId));
    if (!e) continue;
    const dedupeKey = `${f.userId}|${e.eventKey}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    out.push({ ...e, userId: f.userId, dedupeKey });
  }
  return out;
}
