/**
 * Metric layout of the archived prototype monthly rows (`wide-universal.js`).
 *
 * Row: [0 month-end date, 1 flag, 2 legacy composite, 3 metric count (of 19), 4 filing date,
 * 5 filing date, 6 S&P 500 drawdown from its 252-day high in %, 7..11 category scores, 12..30 metrics].
 *
 * Labelled columns ({@link RATING_METRICS}, used by drivers, insights and alerts):
 * - 12 net margin, 17 revenue YoY, 18 EPS YoY, 23 P/E, 27 drawdown and 6 market drawdown match
 *   `sample.csv` (`nm`, `rev`, `eps`, `pe`, `draw`, `sp`) exactly on every archived row;
 * - 23..26 (P/E, P/B, P/S proportional to price, FCF yield inverse) per the Cadence README and
 *   `cadence.js`; 27..30 are computed from closes in `cadence.js`.
 * Columns 13–16 and 19–22 carry no label in the archive. Their identities were reconstructed from
 * prototype filing fields and SEC records ({@link RATING_RECONSTRUCTED_METRICS}); they are shown
 * as display-only rows with no universe rank or scale score and never feed insights or alerts.
 * The category formulas that combine them are not known and are not re-derived here.
 */

export type RatingCategoryId = "business" | "growth" | "health" | "valuation" | "technicals";

export const RATING_CATEGORIES: readonly { id: RatingCategoryId; label: string; short: string; index: number }[] = [
  { id: "business", label: "Business", short: "Business", index: 7 },
  { id: "growth", label: "Growth", short: "Growth", index: 8 },
  { id: "health", label: "Financial Health", short: "Health", index: 9 },
  { id: "valuation", label: "Valuation", short: "Valuation", index: 10 },
  { id: "technicals", label: "Technicals", short: "Technicals", index: 11 },
];

export type RatingMetricUnit = "pct" | "x" | "score";

/** Archive column holding the S&P 500 drawdown from its 252-day high, in %. */
export const MARKET_DRAWDOWN_INDEX = 6;

export type RatingMetricDef = {
  key: string;
  /** Column in the monthly row. */
  index: number;
  category: RatingCategoryId;
  label: string;
  unit: RatingMetricUnit;
  /** True when a larger value is better for the stock. */
  higherIsBetter: boolean;
  /**
   * Prototype scoring range (value that maps to 0, value that maps to 100).
   * Only valuation / technical metrics carry an explicit range in the cadence formulas.
   */
  range?: readonly [number, number];
  /** Short plain-language explanation shown in drivers. */
  hint: string;
};

export const RATING_METRICS: readonly RatingMetricDef[] = [
  { key: "netMargin", index: 12, category: "business", label: "Net margin", unit: "pct", higherIsBetter: true, hint: "Net income as a share of revenue." },
  { key: "revenueGrowth", index: 17, category: "growth", label: "Revenue growth (YoY)", unit: "pct", higherIsBetter: true, hint: "Revenue vs. a year earlier." },
  { key: "epsGrowth", index: 18, category: "growth", label: "EPS growth (YoY)", unit: "pct", higherIsBetter: true, hint: "Earnings per share vs. a year earlier." },
  { key: "pe", index: 23, category: "valuation", label: "P/E", unit: "x", higherIsBetter: false, range: [50, 10], hint: "Price to earnings; moves with the close between monthly snapshots." },
  { key: "pb", index: 24, category: "valuation", label: "P/B", unit: "x", higherIsBetter: false, range: [8, 1], hint: "Price to book value; moves with the close between monthly snapshots." },
  { key: "ps", index: 25, category: "valuation", label: "P/S", unit: "x", higherIsBetter: false, range: [12, 1], hint: "Price to sales; moves with the close between monthly snapshots." },
  { key: "fcfYield", index: 26, category: "valuation", label: "FCF yield", unit: "pct", higherIsBetter: true, range: [-2, 8], hint: "Free cash flow yield; moves inversely with the close between monthly snapshots." },
  { key: "drawdown", index: 27, category: "technicals", label: "From 52-week high", unit: "pct", higherIsBetter: false, range: [0, -40], hint: "Close vs. the highest close of the last 252 sessions; deeper pullbacks score higher." },
  { key: "rsi14", index: 28, category: "technicals", label: "RSI (14)", unit: "score", higherIsBetter: false, range: [75, 25], hint: "Momentum oscillator; lower readings score as less stretched." },
  { key: "vsMa50", index: 29, category: "technicals", label: "vs. 50-day average", unit: "pct", higherIsBetter: false, range: [20, -20], hint: "Close vs. its 50-session moving average." },
  { key: "vsMa200", index: 30, category: "technicals", label: "vs. 200-day average", unit: "pct", higherIsBetter: false, range: [40, -40], hint: "Close vs. its 200-session moving average." },
];

export type RatingReconstructedUnit = "pct" | "x" | "flag";

export type RatingReconstructedMetricDef = {
  key: string;
  /** Column in the monthly row. */
  index: number;
  category: RatingCategoryId;
  label: string;
  /** `flag`: archived 100 = Yes, 0 = No. */
  unit: RatingReconstructedUnit;
  hint: string;
};

/**
 * Display-only columns with reconstructed (not archive-labelled) identities. Values shown are the
 * archived numbers; formulas below describe the matched identity, not an exact prototype formula.
 *
 * Local audit (match count / compared rows):
 * - 13 operating margin: 13401/13401 vs prototype filing field 6.
 * - 14 ROCE: 780/780 vs annual SEC operating income / (total assets − current liabilities).
 * - 15 profitable: 16960/16963 vs the sign of net margin. Not derivable from col 12: negative
 *   revenue can invert the margin sign, so always read the archived flag.
 * - 16 profitable periods: 14001/14003 vs trailing up-to-8 profitability flags.
 * - 19 book value / share growth: 14042/14125 within P/B rounding vs price / P/B against the
 *   previous filing (not revenue).
 * - 20 equity / assets 1062/1091, 21 current ratio 182/184, 22 cash / assets 998/999 vs SEC and
 *   cached statements.
 * A grouping check on 24,990 complete observations supports [12..16] Business, [17..19] Growth,
 * [20..22] Financial Health; the weights combining them are not known.
 */
export const RATING_RECONSTRUCTED_METRICS: readonly RatingReconstructedMetricDef[] = [
  { key: "operatingMargin", index: 13, category: "business", label: "Operating margin", unit: "pct", hint: "Operating income as a share of revenue." },
  { key: "roce", index: 14, category: "business", label: "ROCE", unit: "pct", hint: "Annual operating income / (total assets − current liabilities)." },
  { key: "profitable", index: 15, category: "business", label: "Profitable period", unit: "flag", hint: "Positive reported net income in the latest reported period (not a standalone quarter)." },
  { key: "profitablePeriods", index: 16, category: "business", label: "Profitable periods", unit: "pct", hint: "Share of up to the last 8 reports with positive net income." },
  { key: "bookValueGrowth", index: 19, category: "growth", label: "Book value / share growth", unit: "pct", hint: "Book value per share vs. the previous report." },
  { key: "equityToAssets", index: 20, category: "health", label: "Equity / assets", unit: "pct", hint: "Shareholders' equity as a share of total assets." },
  { key: "currentRatio", index: 21, category: "health", label: "Current ratio", unit: "x", hint: "Current assets / current liabilities." },
  { key: "cashToAssets", index: 22, category: "health", label: "Cash / assets", unit: "pct", hint: "Cash as a share of total assets." },
];

export function formatReconstructedValue(def: RatingReconstructedMetricDef, value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—";
  switch (def.unit) {
    case "flag":
      return value === 100 ? "Yes" : value === 0 ? "No" : "—";
    case "pct":
      return `${value.toFixed(Math.abs(value) >= 100 ? 0 : 1)}%`;
    case "x":
      return `${value.toFixed(value >= 100 ? 0 : value >= 10 ? 1 : 2)}×`;
  }
}

export const RATING_MIN_METRICS = 12;

/** Prototype linear 0–100 scaling (clamped). `range` = [value at 0, value at 100]. */
export function scaleMetric(value: number | null | undefined, range: readonly [number, number]): number | null {
  if (value == null || !Number.isFinite(value)) return null;
  const [lo, hi] = range;
  return Math.max(0, Math.min(100, (100 * (value - lo)) / (hi - lo)));
}

export function formatMetricValue(def: RatingMetricDef, value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—";
  switch (def.unit) {
    case "pct": {
      const abs = Math.abs(value);
      const digits = abs >= 100 ? 0 : 1;
      return `${value.toFixed(digits)}%`;
    }
    case "x":
      return `${value.toFixed(value >= 100 ? 0 : value >= 10 ? 1 : 2)}×`;
    case "score":
      return value.toFixed(0);
  }
}
