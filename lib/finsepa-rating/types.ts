import type { RatingAccess } from "@/lib/finsepa-rating/access";
import type { RatingCategoryId } from "@/lib/finsepa-rating/metrics";
import type { OpportunityStatus } from "@/lib/finsepa-rating/opportunity-base";
import type { RatingZoneId } from "@/lib/finsepa-rating/zones";

export type RatingMetricTone = "positive" | "neutral" | "negative";

export type RatingDriverMetric = {
  key: string;
  label: string;
  display: string;
  tone: RatingMetricTone;
  /** Plain-language context: universe percentile or position on the prototype scale; empty for reconstructed rows. */
  detail: string;
  hint: string;
  /** Display-only row whose column identity is reconstructed, not labelled in the archive. */
  reconstructed?: true;
  /**
   * Display-only value color band: zone of the stored universe percentile (fundamentals), the
   * rounded scale score (valuation/technicals) or the value itself (profitable flag / periods).
   * `unranked` = valid value without a stored percentile; null = value missing.
   */
  colorZone: RatingZoneId | "unranked" | null;
};

export type RatingDriverCategory = {
  id: RatingCategoryId;
  label: string;
  score: number;
  zone: RatingZoneId;
  /** Monthly fundamentals vs. daily re-scored categories. */
  cadence: "monthly" | "daily";
  metrics: RatingDriverMetric[];
};

export type RatingInsightReason =
  | "first"
  | "zone_change"
  | "score_delta"
  | "new_filing"
  | "opportunity_change"
  | "periodic";

export type RatingInsight = {
  /** First close this insight applies to (point-in-time). */
  from: string;
  reason: RatingInsightReason;
  reasonText: string;
  score: number;
  zone: RatingZoneId;
  headline: string;
  /** Analyst-style explanation led by a real margin/growth figure and its main drag. */
  why: string;
  /** Exceptional / market-drawdown sentence (also contained in `why`), or null. */
  market: string | null;
  strengths: string[];
  risks: string[];
  /** Scale endpoints, category scores and refresh mechanics for the expandable details. */
  details: string[];
  /** Close, monthly snapshot and latest filing date the insight is based on. */
  dates: { close: string; snapshot: string; filedThrough: string | null };
  pointInTime: string;
  /** Set on {@link RatingFullPayload.currentInsight}: first close of the timeline version it re-renders. */
  versionFrom?: string;
};

/** Column-oriented daily series (nulls = unrated / grey). */
export type RatingSeries = {
  d: string[];
  c: number[];
  /** Confirmed Classic score (3 sessions + 2-point buffer, shock rule). */
  s: (number | null)[];
  /** Unconfirmed Classic score for the close. */
  r: (number | null)[];
  b: (number | null)[];
  g: (number | null)[];
  h: (number | null)[];
  p: (number | null)[];
  t: (number | null)[];
  /** 1 = Opportunity (monthly Base) active, 0 = off, null = unavailable (no archived flag, inputs unknown). */
  o: (0 | 1 | null)[];
  /** 1 = Exceptional (archived Opportunity while the S&P 500 is ≥ 20% below its 252-day high); null = unavailable. */
  x: (0 | 1 | null)[];
  /** 1 = fundamentals weakened (shock rule fired on this close). */
  f: (0 | 1)[];
};

export type RatingProvenance = {
  archive: { label: string; from: string; to: string; importedAt: string; note: string };
  /** Closes appended by the daily refresh from the existing EOD provider. */
  current: { source: string; from: string; to: string; refreshedAt: string; sessions: number } | null;
};

/**
 * Price-only sessions before the rating display window (returned only when requested). Archive
 * warm-up closes first, then older EOD provider closes rescaled onto the archive's adjusted basis.
 */
export type RatingPriceHistory = {
  d: string[];
  c: number[];
  /** Earliest date requested (same calendar day 20 years before the latest close). */
  requestedFrom: string;
  sources: {
    kind: "archive" | "provider";
    from: string;
    to: string;
    sessions: number;
    /** Provider closes × factor = archive basis (median over overlapping sessions). */
    factor?: number;
  }[];
  /** Why provider history is missing or shorter than requested, if it is. */
  providerNote: string | null;
};

/**
 * `archive`: imported archive (full methodology). `preview`: generated locally from provider
 * filings and prices; Valuation on absolute scales, no Opportunity flags or alerts.
 */
export type RatingCoverage =
  /**
   * `previewFrom`: the archived score was stale, so month-ends from this date use local Preview
   * rows (read-time fallback; archived rows unchanged). `archiveScored`: last archived scored close.
   */
  | { kind: "archive"; previewFrom?: string | null; archiveScored?: string | null; note?: string }
  /**
   * Archived prototype scores for listings outside the 488 sample selection (no Opportunity flags
   * or alerts). `previewFrom`: first month-end whose row is a local Preview (after the archive).
   */
  | { kind: "supplement"; importedAt: string; note: string; previewFrom: string | null }
  | { kind: "preview"; generatedAt: string; reportCurrency: string | null; fxConverted: boolean; note: string };

export type RatingFullPayload = {
  access: "full";
  ticker: string;
  name: string;
  sector: string;
  coverage: RatingCoverage;
  provenance: RatingProvenance;
  asOf: {
    close: string;
    closeSource: "archive" | "provider";
    fundamentalsMonth: string;
    lastFiling: string | null;
    /** True when the latest close has no rating (fundamentals snapshot older than 35 days). */
    stale: boolean;
    /** Close the current score, categories and insight are from; equals `close` unless stale. Null when never rated. */
    scored: string | null;
  };
  current: {
    score: number;
    raw: number;
    zone: RatingZoneId;
    categories: Record<RatingCategoryId, number>;
    opportunity: boolean;
    exceptional: boolean;
    opportunityStatus: OpportunityStatus;
    exceptionalStatus: OpportunityStatus;
    metricsAvailable: number;
    /** S&P 500 drawdown from its 252-day high (%) at the base month-end. */
    marketDrawdown: number | null;
    /** Unconfirmed zone the raw score sits in, if different from the confirmed one. */
    pendingZone: RatingZoneId | null;
  } | null;
  series: RatingSeries;
  /** Index in {@link series} where provider closes start (archive before it). */
  currentFromIndex: number | null;
  opportunityPeriods: [string, string][];
  exceptionalMarkers: string[];
  drivers: RatingDriverCategory[];
  /** Point-in-time insight versions (timeline; each keeps the figures of the close that triggered it). */
  insights: RatingInsight[];
  /**
   * Latest version re-rendered with the latest scored close's figures (same rules, same trigger
   * reason), so the visible insight agrees with the score header and category cards.
   */
  currentInsight: RatingInsight | null;
  insightMode: "rules";
  /** Present only when the request asked for earlier price history (`?history=1`). */
  history?: RatingPriceHistory | null;
};

export type RatingLockedPayload = {
  access: "locked";
  ticker: string;
  samples: string[];
};

export type RatingNotCoveredPayload = {
  access: "not_covered";
  ticker: string;
  samples: string[];
  /** Pro viewers on a deployment that generates Preview ratings may request this listing. */
  request?: { status: "available" | "queued" | "unavailable" };
};

export type RatingPayload = RatingFullPayload | RatingLockedPayload | RatingNotCoveredPayload;

export type RatingApiAccess = RatingAccess;
