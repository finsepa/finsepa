/**
 * Monthly fundamental category scores (Business, Growth, Financial Health) from the 31-column
 * monthly row: each available metric is scaled linearly onto 0..100 over a fixed range (clamped),
 * the category is the arithmetic mean of available scaled metrics, rounded at the end.
 *
 * Recovered against the archive: across all rows with a category present, the unrounded mean is
 * within 0.513 of the archived integer score (archived inputs are truncated to 3 decimals).
 * Used only for new months after the archive; archived scores are never recomputed.
 *
 * The monthly Valuation anchor (sector comparison) is not known and is never synthesized here;
 * daily Valuation/Technicals drift is unchanged (`cadence.ts`).
 */

import type { RatingMonthlyRow } from "@/lib/finsepa-rating/cadence";

export type MonthlyFundamentalCategory = "business" | "growth" | "health";

/** [monthly row column, low, high] — low maps to 0, high to 100. */
export const MONTHLY_FUNDAMENTAL_SCALES: Record<MonthlyFundamentalCategory, { column: 7 | 8 | 9; inputs: readonly [number, number, number][] }> = {
  business: { column: 7, inputs: [[12, -5, 25], [13, -5, 30], [14, 0, 30], [15, 0, 100], [16, 0, 100]] },
  growth: { column: 8, inputs: [[17, -10, 20], [18, -20, 35], [19, -10, 10]] },
  health: { column: 9, inputs: [[20, 0, 60], [21, 0.5, 2], [22, 0, 25]] },
};

/** Tolerance between the unrounded formula and a verified integer score (input truncation). */
export const MONTHLY_FORMULA_TOLERANCE = 0.52;

function scaled(x: unknown, lo: number, hi: number): number | null {
  if (typeof x !== "number" || !Number.isFinite(x)) return null;
  return Math.max(0, Math.min(100, (100 * (x - lo)) / (hi - lo)));
}

/** Unrounded category score, or null when no input is available. */
export function monthlyCategoryExact(row: RatingMonthlyRow, category: MonthlyFundamentalCategory): number | null {
  const vals = MONTHLY_FUNDAMENTAL_SCALES[category].inputs
    .map(([c, lo, hi]) => scaled(row[c], lo, hi))
    .filter((v): v is number => v != null);
  return vals.length ? vals.reduce((s, v) => s + v, 0) / vals.length : null;
}

export function monthlyFundamentalScores(row: RatingMonthlyRow): Record<MonthlyFundamentalCategory, number | null> {
  const r = (c: MonthlyFundamentalCategory) => {
    const v = monthlyCategoryExact(row, c);
    return v == null ? null : Math.round(v);
  };
  return { business: r("business"), growth: r("growth"), health: r("health") };
}
