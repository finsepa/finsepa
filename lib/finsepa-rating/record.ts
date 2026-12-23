import type { RatingMonthlyRow } from "@/lib/finsepa-rating/cadence";

/** Archive keys use `-` for share classes (`BRK-B`); Finsepa routes may use `.`. */
export function normalizeRatingTicker(raw: string): string {
  return raw.trim().toUpperCase().replace(/\./g, "-");
}

/** Archive names sometimes carry trailing punctuation ("Meta Platforms,"). */
export function displayCompanyName(raw: string): string {
  return raw.trim().replace(/[\s,;.]+$/, "");
}

/**
 * Exceptional months: archived Opportunity (`Base`) while the S&P 500 drawdown from its 252-day high
 * (`sp`, percentage points, as of that month-end) is -20 or lower. Never uses forward columns (`spy252`).
 */
export const EXCEPTIONAL_MARKET_DRAWDOWN = -20;

export function isExceptionalMonth(base: boolean, sp: number | null): boolean {
  return base && sp != null && Number.isFinite(sp) && sp <= EXCEPTIONAL_MARKET_DRAWDOWN;
}

/** Per-ticker file written by `scripts/finsepa-rating/import-prototype.ts`. */
export type RatingTickerRecord = {
  version: 1;
  ticker: string;
  name: string;
  sector: string;
  /** Session dates for {@link closes} (adjusted daily closes from the archive). */
  dates: string[];
  closes: number[];
  /** Archived monthly rows (31 columns). */
  months: RatingMonthlyRow[];
  /**
   * Monthly flags from `sample.csv.gz`: [month-end, Opportunity (`Base`), S&P drawdown `sp` in %].
   * Exceptional = Base && sp <= {@link EXCEPTIONAL_MARKET_DRAWDOWN}.
   */
  base: [string, boolean, number | null][];
  /** Universe percentile (0–100) of fundamental metrics 12..22 per month-end. */
  pct: Record<string, (number | null)[]>;
  /**
   * Preview only: legacy Opportunity inputs per month-end from the filing in force —
   * [month-end, legacy Business, FCF margin %, revenue growth %] (see legacy-opportunity.ts).
   */
  legacy?: [string, number | null, number | null, number | null][];
};

export type RatingManifest = {
  version: 1;
  importedAt: string;
  source: {
    label: string;
    archives: { name: string; sha256: string }[];
    note: string;
  };
  calendar: { from: string; to: string };
  /** Last close available in the archive across covered tickers. */
  lastClose: string;
  tickers: string[];
  parity: { sampleRows: number; categoryMismatches: number; baseTrue: number; exceptionalMonths: number };
  /** Verified monthly snapshots appended after the archive (`scripts/finsepa-rating/ingest-monthly.ts`). */
  monthlyIngests?: { monthEnd: string; label: string; sha256: string; at: string }[];
};

/** Provider closes appended after the archive by the daily refresh. */
export type RatingCurrentOverlay = {
  version: 1;
  ticker: string;
  source: "eodhd_eod";
  refreshedAt: string;
  dates: string[];
  closes: number[];
};
