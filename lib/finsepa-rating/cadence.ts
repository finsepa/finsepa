/**
 * Daily Finsepa Rating cadence — TypeScript port of the archived prototype `cadence.js`
 * (re-implemented from its source as data; the archive code is never executed).
 *
 * Output is keyed by the **close** the rating is computed from (prototype row `i` ↔ close `i - 1`).
 * - Fundamental scores (Business, Growth, Financial Health) are fixed inside a month.
 * - Valuation and Technicals are re-scored daily: the monthly score is bumped by the change in the
 *   mean of the scaled valuation / technical inputs since the month-end close.
 * - Confirmation: a new zone is adopted after N consecutive sessions in it, with a B-point buffer
 *   past the boundary. Until then the last score of the old zone is kept. A grey (unrated) period
 *   resets confirmation.
 * - Shock rule: on a month change, Business or Financial Health −15 or Growth −20 confirms a
 *   downgrade immediately.
 */

import { RATING_ZONE_BOUNDS, ratingZoneIndex } from "@/lib/finsepa-rating/zones";

/** One archived monthly row (31 columns, see `metrics.ts`). */
export type RatingMonthlyRow = (string | number | null)[];

export type CadenceConfirmation = { sessions: number; buffer: number };

/** Prototype variants: `three`, `buffer` (shipped), `five`. */
export const CADENCE_VARIANTS: readonly CadenceConfirmation[] = [
  { sessions: 3, buffer: 0 },
  { sessions: 3, buffer: 2 },
  { sessions: 5, buffer: 2 },
];
/** Index into {@link CADENCE_VARIANTS} used for the displayed confirmed rating. */
export const SHIPPED_VARIANT = 1;

export type CadenceDay = {
  /** Close date the rating is computed from. */
  asOf: string;
  /** Month-end row in effect. */
  month: string;
  /** Daily-adjusted row (categories 7..11, metrics 12..30). */
  v: (string | number | null)[];
  /** Unfiltered Classic score for this close. */
  raw: number;
  /** Classic score of the month-end row. */
  monthly: number;
  /** Confirmed scores per {@link CADENCE_VARIANTS}. */
  confirmed: number[];
  shock: boolean;
};

const DAY_MS = 86_400_000;

function mean(a: readonly number[]): number {
  const b = a.filter(Number.isFinite);
  return b.reduce((s, v) => s + v, 0) / b.length;
}

function scaled(x: unknown, l: number, h: number): number {
  if (x == null || typeof x !== "number") return Number.NaN;
  return Math.max(0, Math.min(100, (100 * (x - l)) / (h - l)));
}

function valuation(a: readonly unknown[]): number {
  return mean([scaled(a[0], 50, 10), scaled(a[1], 8, 1), scaled(a[2], 12, 1), scaled(a[3], -2, 8)]);
}

function tech(a: readonly unknown[]): number {
  return mean([scaled(a[0], 0, -40), scaled(a[1], 75, 25), scaled(a[2], 20, -20), scaled(a[3], 40, -40)]);
}

function num(v: unknown): number {
  return typeof v === "number" ? v : Number.NaN;
}

/** Next weekday after `ymd` (stand-in for the next session when none is known yet). */
export function nextWeekdayYmd(ymd: string): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  do d.setUTCDate(d.getUTCDate() + 1);
  while (d.getUTCDay() === 0 || d.getUTCDay() === 6);
  return d.toISOString().slice(0, 10);
}

/** Classic = rounded mean of the five category scores. */
export function classicScore(categories: readonly number[]): number {
  return Math.round(mean(categories));
}

export function dailyRatings(
  days: readonly string[],
  prices: readonly number[],
  history: readonly RatingMonthlyRow[],
  variants: readonly CadenceConfirmation[] = CADENCE_VARIANTS,
): (CadenceDay | null)[] {
  const months = new Map<string, RatingMonthlyRow>(history.map((v) => [String(v[0]), v]));
  const bounds = RATING_ZONE_BOUNDS;
  let u = 0;
  let d = 0;
  let ma50 = 0;
  let ma200 = 0;
  const peak: number[] = [];
  let start = 0;
  let base: RatingMonthlyRow | null = null;
  let fix = 0;
  let old = 0;
  let prev: (string | number | null)[] | null = null;
  const states = variants.map((c) => ({ ...c, value: null as number | null, count: 0, last: -1 }));

  const out: (CadenceDay | null)[] = [];
  for (let j = 0; j < prices.length; j++) {
    const day = days[j + 1] ?? nextWeekdayYmd(days[j]!);
    const p = prices[j]!;
    const change = p - (prices[j - 1] || p);
    u = (u * 13) / 14 + Math.max(0, change);
    d = (d * 13) / 14 + Math.max(0, -change);
    ma50 += p - (prices[j - 50] || 0);
    ma200 += p - (prices[j - 200] || 0);
    while (peak.length && prices[peak[peak.length - 1]!]! <= p) peak.pop();
    peak.push(j);
    if (peak[0]! <= j - 252) peak.shift();
    const t: (number | null)[] = [
      100 * (p / prices[peak[0]!]! - 1),
      j >= 14 ? Math.round((100 * u) / (u + d || 1)) : null,
      j >= 49 ? 100 * ((50 * p) / ma50 - 1) : null,
      j >= 199 ? 100 * ((200 * p) / ma200 - 1) : null,
    ];
    const m = months.get(days[j]!);
    if (m) {
      base = m;
      start = p;
      fix = tech(t);
      old = valuation(base.slice(23, 27));
    }
    if (
      !base ||
      (typeof base[3] === "number" ? base[3] : 0) < 12 ||
      base.slice(7, 12).some((n) => !Number.isFinite(n as number) || typeof n !== "number") ||
      [base[4], base[5]].some((x) => x && String(x) >= String(base![0])) ||
      Date.parse(day) - Date.parse(String(base[0])) > 35 * DAY_MS
    ) {
      states.forEach((s) => (s.value = null));
      prev = null;
      out.push(null);
      continue;
    }
    const v = base.slice();
    const ratio = p / start;
    for (let h = 23; h < 27; h++) if (v[h] != null) v[h] = num(v[h]) * (h === 26 ? 1 / ratio : ratio);
    v.splice(27, 4, ...t);
    const bump = (s: number, delta: number) => Math.max(0, Math.min(100, Math.round(s + delta)));
    v[10] = bump(num(base[10]), valuation(v.slice(23, 27)) - old);
    v[11] = bump(num(base[11]), tech(t) - fix);
    const raw = Math.round(mean(v.slice(7, 12).map(num)));
    const monthly = Math.round(mean(base.slice(7, 12).map(num)));
    const shock = !!(
      m &&
      prev &&
      (num(prev[7]) - num(v[7]) >= 15 || num(prev[8]) - num(v[8]) >= 20 || num(prev[9]) - num(v[9]) >= 15)
    );
    const confirmed = states.map((s) => {
      const z = s.value == null ? 0 : ratingZoneIndex(s.value);
      const next = ratingZoneIndex(raw);
      if (s.value == null || next === z || (shock && next < z)) {
        s.value = raw;
        s.count = 0;
      } else {
        const pass = next > z ? raw >= bounds[z]! + s.buffer : raw < bounds[z - 1]! - s.buffer;
        s.count = pass ? (s.last === next ? s.count + 1 : 1) : 0;
        s.last = next;
        if (s.count >= s.sessions) {
          s.value = raw;
          s.count = 0;
        }
      }
      return s.value;
    });
    prev = v;
    out.push({ asOf: days[j]!, month: String(base[0]), v, raw, monthly, confirmed, shock });
  }
  return out;
}
