/**
 * Supplementary archive import: tickers that exist in the prototype's `wide-data.js` /
 * `wide-universal.js` (real archived monthly scores incl. Valuation, dates, adjusted closes) but
 * were left out of the 488 only by the `sample.csv` selection. They carry no Opportunity (`Base`)
 * flags and never produce alerts. Files are parsed as data only; no archive code is evaluated.
 */

import type { RatingMonthlyRow } from "@/lib/finsepa-rating/cadence";
import { MONTHLY_FORMULA_TOLERANCE, monthlyCategoryExact } from "@/lib/finsepa-rating/monthly-formulas";
import { isCalendarMonthEnd } from "@/lib/finsepa-rating/monthly-ingest";
import type { RatingManifest, RatingTickerRecord } from "@/lib/finsepa-rating/record";
import type { RatingCoverage } from "@/lib/finsepa-rating/types";
import { isUsEquitySession } from "@/lib/finsepa-rating/sessions";

export const SUPPLEMENT_TICKERS = ["ALAB", "ALNY", "CRWV", "MELI", "MSTR", "RKLB", "SHOP", "SN", "SPCX"] as const;

export type SupplementManifest = {
  version: 1;
  importedAt: string;
  source: { label: string; files: { name: string; sha256: string }[]; note: string };
  tickers: string[];
  lastClose: string;
  checks: Record<string, SupplementChecks>;
};

export type SupplementChecks = {
  closes: number;
  months: number;
  ratedMonths: number;
  firstMonth: string;
  lastMonth: string;
  lastClose: string;
  nonSessionDates: number;
  nonMonthEndRows: number;
  filingNotBeforeMonthEnd: number;
  categoryFormulaMismatches: number;
};

export const SUPPLEMENT_SOURCE_LABEL = "Archived Finsepa Rating prototype (supplementary listings)";
export const SUPPLEMENT_NOTE =
  "Archived monthly scores, filings and adjusted closes for listings outside the historical S&P 500 sample selection. " +
  "No Opportunity flags or alerts. Closes after the archive come from the EOD provider.";

/** `const X = <json>;` → parsed JSON, without evaluating anything. */
export function parseJsAssignmentJson(text: string): unknown {
  const eq = text.indexOf("=");
  if (eq < 0) throw new Error("no assignment found");
  let body = text.slice(eq + 1).trim();
  if (body.endsWith(";")) body = body.slice(0, -1);
  return JSON.parse(body);
}

export type ArchiveDbEntry = [string, string, unknown[], number, [number, number][], number[]];

function percentile(sorted: number[], x: number): number {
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
}

/**
 * Builds a record exactly like the prototype importer (calendar index + gaps → dates; archived
 * rows unchanged), except `base` is empty and percentiles rank against the archive cross-section.
 */
export function buildSupplementRecord(args: {
  ticker: string;
  entry: ArchiveDbEntry;
  calendar: readonly string[];
  rows: RatingMonthlyRow[];
  xsection: Record<string, number[][]>;
}): { record: RatingTickerRecord; checks: SupplementChecks } | { error: string } {
  const [name, sector, , startIdx, gaps, prices] = args.entry;
  if (!Array.isArray(prices) || !prices.length) return { error: "no_closes" };
  if (!args.rows.length) return { error: "no_monthly_rows" };
  const g = new Map(gaps);
  let n = startIdx;
  const dates = prices.map((_, i) => {
    if (g.has(i)) n = g.get(i)!;
    return args.calendar[n++];
  });
  if (dates.some((d) => typeof d !== "string")) return { error: "calendar_overflow" };
  for (let i = 1; i < dates.length; i++) if (!(dates[i]! > dates[i - 1]!)) return { error: "dates_not_increasing" };
  if (prices.some((c) => typeof c !== "number" || !Number.isFinite(c) || c <= 0)) return { error: "bad_close" };
  if (args.rows.some((r) => !Array.isArray(r) || r.length !== 31)) return { error: "bad_row_shape" };

  let filingNotBeforeMonthEnd = 0;
  let categoryFormulaMismatches = 0;
  let ratedMonths = 0;
  for (const r of args.rows) {
    const m = String(r[0]);
    if ((typeof r[4] === "string" && r[4] >= m) || (typeof r[5] === "string" && r[5] >= m)) filingNotBeforeMonthEnd++;
    if ([7, 8, 9, 10, 11].every((c) => typeof r[c] === "number")) ratedMonths++;
    for (const [category, col] of [["business", 7], ["growth", 8], ["health", 9]] as const) {
      const v = monthlyCategoryExact(r, category);
      if (typeof r[col] === "number" && v != null && Math.abs((r[col] as number) - v) > MONTHLY_FORMULA_TOLERANCE) categoryFormulaMismatches++;
    }
  }
  const pct: Record<string, (number | null)[]> = {};
  for (const r of args.rows) {
    const cols = args.xsection[String(r[0])];
    if (!cols) continue;
    pct[String(r[0])] = Array.from({ length: 11 }, (_, i) => {
      const v = r[12 + i];
      return typeof v === "number" && Number.isFinite(v) && cols[i]?.length ? percentile(cols[i]!, v) : null;
    });
  }
  const record: RatingTickerRecord = {
    version: 1,
    ticker: args.ticker,
    name,
    sector,
    dates: dates as string[],
    closes: prices,
    months: args.rows,
    base: [],
    pct,
  };
  return {
    record,
    checks: {
      closes: prices.length,
      months: args.rows.length,
      ratedMonths,
      firstMonth: String(args.rows[0]![0]),
      lastMonth: String(args.rows.at(-1)![0]),
      lastClose: dates.at(-1)!,
      nonSessionDates: dates.filter((d) => !isUsEquitySession(d!)).length,
      nonMonthEndRows: args.rows.filter((r) => !isCalendarMonthEnd(String(r[0]))).length,
      filingNotBeforeMonthEnd,
      categoryFormulaMismatches,
    },
  };
}

/**
 * Archived rows first; Preview rows only for month-ends after the archive's last month (labelled
 * via `previewFrom`). Closes stay on the archive basis (later closes come from the refresh overlay).
 */
export function mergeSupplementWithPreview(
  supplement: RatingTickerRecord,
  preview: RatingTickerRecord | null,
): { record: RatingTickerRecord; previewFrom: string | null } {
  const lastMonth = String(supplement.months.at(-1)?.[0] ?? "");
  const later = (preview?.months ?? []).filter((r) => String(r[0]) > lastMonth);
  if (!later.length) return { record: supplement, previewFrom: null };
  const pct = { ...supplement.pct };
  for (const r of later) {
    const p = preview!.pct[String(r[0])];
    if (p) pct[String(r[0])] = p;
  }
  return { record: { ...supplement, months: [...supplement.months, ...later], pct }, previewFrom: String(later[0]![0]) };
}

export function supplementSource(m: SupplementManifest): Pick<RatingManifest, "importedAt" | "source"> {
  return { importedAt: m.importedAt, source: { label: m.source.label, archives: m.source.files, note: m.source.note } };
}

export function supplementCoverage(m: SupplementManifest, previewFrom: string | null): RatingCoverage {
  return { kind: "supplement", importedAt: m.importedAt, note: m.source.note, previewFrom };
}
