/**
 * Price-only history before the rating archive's display window, and date-based chart windows.
 * Pure (client-safe). Earlier sessions carry closes only: every score column stays null and every
 * flag 0, so nothing is rated before the archive's real rating boundary.
 */

import { isUsEquitySession } from "@/lib/finsepa-rating/sessions";
import type { RatingFullPayload, RatingPriceHistory, RatingSeries } from "@/lib/finsepa-rating/types";

export type RatingRange = "1Y" | "3Y" | "5Y" | "10Y" | "ALL";

/** Trailing calendar years per range; "All" is capped at 20 years. */
export const RATING_RANGE_YEARS: Record<RatingRange, number> = { "1Y": 1, "3Y": 3, "5Y": 5, "10Y": 10, ALL: 20 };

/** Longest window the chart can show; history is never requested further back than this. */
export const RATING_HISTORY_YEARS = RATING_RANGE_YEARS.ALL;

/** Minimum archive/provider overlap sessions required to put provider closes on the archive's basis. */
export const HISTORY_MIN_OVERLAP = 5;
/** Max spread of per-session archive/provider ratios around their median (basis must be consistent). */
export const HISTORY_MAX_BASIS_SPREAD = 0.02;
/** A one-session move beyond this factor (either direction) is treated as an unadjusted split; older data is dropped. */
export const HISTORY_MAX_SESSION_FACTOR = 2.5;

const pad = (v: number) => String(v).padStart(2, "0");

/** Same calendar day `years` earlier; Feb 29 maps to Feb 28 in non-leap years. */
export function yearsBefore(ymd: string, years: number): string {
  const [y, m, d] = ymd.split("-").map(Number) as [number, number, number];
  const ty = y - years;
  const daysInMonth = new Date(Date.UTC(ty, m, 0)).getUTCDate();
  return `${ty}-${pad(m)}-${pad(Math.min(d, daysInMonth))}`;
}

function addDays(ymd: string, days: number): string {
  const t = new Date(`${ymd}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + days);
  return t.toISOString().slice(0, 10);
}

function lowerBound(dates: readonly string[], ymd: string): number {
  let lo = 0;
  let hi = dates.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (dates[mid]! < ymd) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Index window `[start, end)` covering sessions on/after the same calendar day `years` before the
 * window's last close. With `focusDate` (not "All"), the window is centred on it where possible.
 */
export function ratingRangeWindow(
  dates: readonly string[],
  range: RatingRange,
  focusDate?: string | null,
): { start: number; end: number; from: string } {
  const n = dates.length;
  if (!n) return { start: 0, end: 0, from: "" };
  const years = RATING_RANGE_YEARS[range];
  let endDate = dates[n - 1]!;
  if (focusDate && range !== "ALL") {
    const centred = addDays(focusDate, Math.round((years * 365.25) / 2));
    const fullFromStart = yearsBefore(dates[0]!, -years);
    const target = centred > fullFromStart ? centred : fullFromStart;
    if (target < endDate) endDate = target;
  }
  const end = lowerBound(dates, addDays(endDate, 1));
  const from = yearsBefore(endDate, years);
  return { start: Math.min(lowerBound(dates, from), Math.max(0, end - 1)), end, from };
}

/** True when the series doesn't reach back to the start of `range` (earlier prices may exist). */
export function needsRatingHistory(payload: Pick<RatingFullPayload, "series" | "asOf">, range: RatingRange): boolean {
  if (range !== "10Y" && range !== "ALL") return false;
  const first = payload.series.d[0];
  return !!first && first > yearsBefore(payload.asOf.close, RATING_RANGE_YEARS[range]);
}

function median(values: number[]): number {
  const s = values.slice().sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

const roundPrice = (v: number) => (v >= 10 ? Math.round(v * 100) / 100 : Math.round(v * 10000) / 10000);

export type StitchResult =
  | { ok: true; dates: string[]; closes: number[]; factor: number; overlap: number; truncatedAt: string | null }
  | { ok: false; reason: "no_overlap" | "basis_mismatch" | "no_earlier_sessions" };

/**
 * Puts provider adjusted closes on the archive's price basis using the sessions both cover, and
 * keeps only provider sessions strictly before the archive's first date. Never invents sessions.
 */
export function stitchProviderHistory(args: {
  archiveDates: readonly string[];
  archiveCloses: readonly number[];
  bars: readonly { date: string; close: number }[];
  from: string;
}): StitchResult {
  const { archiveDates, archiveCloses, bars, from } = args;
  const archiveFirst = archiveDates[0];
  if (!archiveFirst) return { ok: false, reason: "no_overlap" };
  const archiveIdx = new Map(archiveDates.map((d, i) => [d, i]));
  const ratios: number[] = [];
  for (const b of bars) {
    const i = archiveIdx.get(b.date);
    if (i == null || !(b.close > 0) || !(archiveCloses[i]! > 0)) continue;
    ratios.push(archiveCloses[i]! / b.close);
  }
  if (ratios.length < HISTORY_MIN_OVERLAP) return { ok: false, reason: "no_overlap" };
  const factor = median(ratios);
  if (ratios.some((r) => Math.abs(r / factor - 1) > HISTORY_MAX_BASIS_SPREAD)) return { ok: false, reason: "basis_mismatch" };

  const earlier = bars.filter((b) => b.date >= from && b.date < archiveFirst && b.close > 0 && Number.isFinite(b.close) && isUsEquitySession(b.date));
  if (!earlier.length) return { ok: false, reason: "no_earlier_sessions" };

  // Walk backwards from the archive seam; stop at the first implausible jump (likely an unadjusted split).
  const kept: { date: string; close: number }[] = [];
  let next = archiveCloses[0]!;
  let truncatedAt: string | null = null;
  for (let i = earlier.length - 1; i >= 0; i--) {
    const close = earlier[i]!.close * factor;
    const move = Math.max(close / next, next / close);
    if (move > HISTORY_MAX_SESSION_FACTOR) {
      truncatedAt = earlier[i]!.date;
      break;
    }
    kept.push({ date: earlier[i]!.date, close });
    next = close;
  }
  if (!kept.length) return { ok: false, reason: "no_earlier_sessions" };
  kept.reverse();
  return {
    ok: true,
    dates: kept.map((b) => b.date),
    closes: kept.map((b) => roundPrice(b.close)),
    factor,
    overlap: ratios.length,
    truncatedAt,
  };
}

/** Prepends price-only sessions before `payload.series`; returns the number of sessions added. */
export function extendRatingSeries(
  payload: RatingFullPayload,
  history: RatingPriceHistory | null | undefined,
): { payload: RatingFullPayload; historyCount: number } {
  const first = payload.series.d[0];
  if (!history || !first) return { payload, historyCount: 0 };
  const take: number[] = [];
  let prev = "";
  for (let i = 0; i < history.d.length; i++) {
    const d = history.d[i]!;
    const c = history.c[i]!;
    if (d >= first || d <= prev || !(c > 0)) continue;
    take.push(i);
    prev = d;
  }
  const k = take.length;
  if (!k) return { payload, historyCount: 0 };
  const nulls = () => new Array<number | null>(k).fill(null);
  const zeros = () => new Array<0 | 1>(k).fill(0);
  const s = payload.series;
  const series: RatingSeries = {
    d: [...take.map((i) => history.d[i]!), ...s.d],
    c: [...take.map((i) => history.c[i]!), ...s.c],
    s: [...nulls(), ...s.s],
    r: [...nulls(), ...s.r],
    b: [...nulls(), ...s.b],
    g: [...nulls(), ...s.g],
    h: [...nulls(), ...s.h],
    p: [...nulls(), ...s.p],
    t: [...nulls(), ...s.t],
    o: [...zeros(), ...s.o],
    x: [...zeros(), ...s.x],
    f: [...zeros(), ...s.f],
  };
  return {
    payload: {
      ...payload,
      series,
      currentFromIndex: payload.currentFromIndex == null ? null : payload.currentFromIndex + k,
    },
    historyCount: k,
  };
}
