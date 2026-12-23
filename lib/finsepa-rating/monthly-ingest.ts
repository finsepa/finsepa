/**
 * Point-in-time gates for ingesting a new verified monthly snapshot (31-column rows, same layout
 * as the archive). Business/Growth/Health (cols 7..9) may be omitted and are then computed from
 * the row's metrics with the recovered monthly formulas; supplied values must agree with them.
 * The monthly Valuation (col 10) and Technicals (col 11) anchors must come from the verified
 * source — they are never synthesized. Archived months are never recomputed or rewritten.
 */

import type { RatingMonthlyRow } from "@/lib/finsepa-rating/cadence";
import {
  MONTHLY_FORMULA_TOLERANCE,
  MONTHLY_FUNDAMENTAL_SCALES,
  monthlyCategoryExact,
  monthlyFundamentalScores,
} from "@/lib/finsepa-rating/monthly-formulas";
import type { RatingTickerRecord } from "@/lib/finsepa-rating/record";
import { addDaysYmd, isUsEquitySession } from "@/lib/finsepa-rating/sessions";

export const MONTH_ROW_COLUMNS = 31;
/** Monthly anchors that must come from the source; null leaves the month unrated (grey). */
const ANCHOR_COLS = [
  [10, "valuation_anchor_missing"],
  [11, "technicals_anchor_missing"],
] as const;
/** Minimum metric count for a rated month (cadence gate `base[3] >= 12`). */
const MIN_METRICS = 12;
const METRIC_FIRST = 12;
const METRIC_LAST = 30;
const PCT_COLS = 11;

export type MonthlySnapshot = {
  monthEnd: string;
  source: { label: string; sha256: string };
  /** `base: null` = no Opportunity flag published for this ticker/month (none is appended). */
  rows: Record<string, { row: RatingMonthlyRow; base: boolean | null; sp: number | null }>;
};

export type IngestCheck = { ok: boolean; errors: string[]; warnings: string[] };

const isYmd = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** True iff `ymd` is a valid calendar date and the last US equity trading day of its month. */
export function isCalendarMonthEnd(ymd: string): boolean {
  if (!isYmd(ymd)) return false;
  const d = new Date(`${ymd}T12:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== ymd) return false;
  if (!isUsEquitySession(ymd)) return false;
  const month = ymd.slice(0, 7);
  for (let next = addDaysYmd(ymd, 1); next.slice(0, 7) === month; next = addDaysYmd(next, 1)) {
    if (isUsEquitySession(next)) return false;
  }
  return true;
}

/**
 * Validates a snapshot against the archive:
 * - month-end is the last US trading day of its month, after every covered ticker's last archived
 *   month, and on or before the latest completed session (no forward-dated snapshots);
 * - covers the full universe (percentiles are cross-sectional);
 * - each row has 31 columns, col 0 === monthEnd, filing dates (cols 4, 5) strictly before monthEnd
 *   (matching `cadence.ts`), category scores 0..100, col 3 === count of non-null metrics 12..30;
 * - each ticker has daily closes through the month-end (no rating on a missing session).
 */
export function validateMonthlySnapshot(args: {
  snapshot: MonthlySnapshot;
  universe: readonly string[];
  records: (ticker: string) => RatingTickerRecord | null;
  lastCloseDate: (ticker: string) => string | null;
  latestCompletedSession: string;
}): IngestCheck {
  const { snapshot: s } = args;
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!isYmd(s.monthEnd) || !isCalendarMonthEnd(s.monthEnd)) errors.push(`month_end_invalid_${s.monthEnd}`);
  if (s.monthEnd > args.latestCompletedSession) errors.push("month_not_complete");
  if (!s.source?.label || !/^[0-9a-f]{64}$/.test(s.source?.sha256 ?? "")) errors.push("source_unverified");

  const missing = args.universe.filter((t) => !s.rows[t]);
  if (missing.length) errors.push(`universe_incomplete_${missing.length}`);
  const extra = Object.keys(s.rows).filter((t) => !args.universe.includes(t));
  if (extra.length) warnings.push(`not_covered_ignored_${extra.length}`);

  for (const t of args.universe) {
    const entry = s.rows[t];
    if (!entry) continue;
    const { row } = entry;
    const record = args.records(t);
    const fail = (why: string) => errors.push(`${t}:${why}`);
    if (!record) {
      fail("no_record");
      continue;
    }
    const lastMonth = String(record.months.at(-1)?.[0] ?? "");
    if (lastMonth >= s.monthEnd) fail("not_after_archive");
    if ((args.lastCloseDate(t) ?? "") < s.monthEnd) fail("closes_behind_month_end");
    if (!Array.isArray(row) || row.length !== MONTH_ROW_COLUMNS) {
      fail("columns");
      continue;
    }
    if (row[0] !== s.monthEnd) fail("month_mismatch");
    for (const c of [4, 5]) {
      const v = row[c];
      if (v != null && (!isYmd(v) || v >= s.monthEnd)) fail(`filing_not_before_month_end_c${c}`);
    }
    for (const [category, { column }] of Object.entries(MONTHLY_FUNDAMENTAL_SCALES)) {
      const v = row[column];
      const exact = monthlyCategoryExact(row, category as keyof typeof MONTHLY_FUNDAMENTAL_SCALES);
      if (v == null) {
        if (exact == null) warnings.push(`${t}:no_inputs_c${column}`);
        continue;
      }
      if (!isNum(v) || v < 0 || v > 100) fail(`category_range_c${column}`);
      else if (exact == null || Math.abs(v - exact) > MONTHLY_FORMULA_TOLERANCE) fail(`category_formula_mismatch_c${column}`);
    }
    for (const [c, why] of ANCHOR_COLS) {
      const v = row[c];
      if (v == null) warnings.push(`${t}:${why}_unrated`);
      else if (!isNum(v) || v < 0 || v > 100) fail(`category_range_c${c}`);
    }
    let present = 0;
    for (let c = METRIC_FIRST; c <= METRIC_LAST; c++) {
      const v = row[c];
      if (v == null) continue;
      if (!isNum(v)) fail(`metric_type_c${c}`);
      else present++;
    }
    if (row[3] !== present) fail("metric_count");
    else if (present < MIN_METRICS) warnings.push(`${t}:unrated_few_metrics`);
    if (entry.sp != null && !isNum(entry.sp)) fail("sp_type");
  }
  return { ok: errors.length === 0, errors, warnings };
}

/** Same percentile definition as the prototype import (mid-rank of ties, rounded 0..100). */
export function universePercentiles(rows: readonly RatingMonthlyRow[]): (number | null)[][] {
  const cols = Array.from({ length: PCT_COLS }, (_, i) =>
    rows.map((r) => r[METRIC_FIRST + i]).filter(isNum).sort((a, b) => a - b),
  );
  const pct = (sorted: number[], x: number) => {
    let lo = 0;
    let hi = sorted.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (sorted[mid]! < x) lo = mid + 1;
      else hi = mid;
    }
    let eq = lo;
    while (eq < sorted.length && sorted[eq] === x) eq++;
    return Math.round((100 * (lo + (eq - lo) / 2)) / Math.max(1, sorted.length));
  };
  return rows.map((r) =>
    Array.from({ length: PCT_COLS }, (_, i) => {
      const v = r[METRIC_FIRST + i];
      return isNum(v) ? pct(cols[i]!, v) : null;
    }),
  );
}

/** Fills omitted Business/Growth/Health scores (cols 7..9) from the row's metrics. */
export function withFundamentalScores(row: RatingMonthlyRow): RatingMonthlyRow {
  const scores = monthlyFundamentalScores(row);
  const out = row.slice();
  for (const [category, { column }] of Object.entries(MONTHLY_FUNDAMENTAL_SCALES)) {
    if (out[column] == null) out[column] = scores[category as keyof typeof scores];
  }
  return out;
}

/** Returns updated records (new month row, flags, percentiles). Call only after validation passed. */
export function mergeMonthlySnapshot(snapshot: MonthlySnapshot, records: readonly RatingTickerRecord[]): RatingTickerRecord[] {
  const rows = records.map((r) => withFundamentalScores(snapshot.rows[r.ticker]!.row));
  const pct = universePercentiles(rows);
  return records.map((r, i) => {
    const e = snapshot.rows[r.ticker]!;
    return {
      ...r,
      months: [...r.months, rows[i]!],
      base: e.base == null ? r.base : [...r.base, [snapshot.monthEnd, e.base, e.sp]],
      pct: { ...r.pct, [snapshot.monthEnd]: pct[i]! },
    };
  });
}
