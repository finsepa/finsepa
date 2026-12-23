/**
 * Inputs of the original Opportunity filter, ported from the prototype research code
 * (Finsepa-21-34 `old/early.py` filing rows + `old/score.js` per-session series; Base rule in
 * {@link evaluateOpportunityBase}). Verified by `scripts/finsepa-rating/verify-legacy-opportunity.ts`
 * against the prototype's own month-end output.
 *
 * Legacy `business` / `val` are the prototype's scores, never the archived Business / Valuation
 * categories, and are not substituted for them.
 */

import { evaluateOpportunityBase, type OpportunityBaseInputs, type OpportunityBaseResult } from "@/lib/finsepa-rating/opportunity-base";

/** One quarterly/annual filing with the same-period prior-year comparatives (`*0`). */
export type LegacyReport = {
  filed: string;
  end: string;
  acc?: string | null;
  /** Period length in days (≥ 340 = annual). */
  days: number;
  rev: number | null;
  op: number | null;
  eps: number | null;
  ni: number | null;
  cfo: number | null;
  capex: number | null;
  rev0: number | null;
  op0: number | null;
  eps0: number | null;
  ni0: number | null;
  /** Cumulative split factor at the filing date (EPS ÷ factor = split-adjusted EPS). */
  splitFactor: number;
};

/** `early.py` row: growth (%), margins (%), TTM EPS (split-adjusted), deltas (pp). */
export type LegacyFilingRow = {
  filed: string;
  end: string;
  rev: number | null;
  eps: number | null;
  op: number | null;
  /** Operating margin. */
  m: number | null;
  /** CFO / revenue. */
  c: number | null;
  /** FCF / net income. */
  conv: number | null;
  /** Operating-margin change vs prior year. */
  dm: number | null;
  /** Net margin. */
  nm: number | null;
  /** FCF margin. */
  fc: number | null;
  ttm: number | null;
  /** Net-margin change vs prior year. */
  dn: number | null;
  /** Net-income growth. */
  ni: number | null;
};

const DAY = 86_400_000;
const fin = (x: number | null | undefined): x is number => typeof x === "number" && Number.isFinite(x);
/** Python `round(float(x), 5)` for finite values, else null (as `early.py` serialises). */
const r5 = (x: number): number | null => (Number.isFinite(x) ? Number(x.toFixed(5)) : null);
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / DAY);
const n = (x: number | null) => (fin(x) ? x : NaN);

/**
 * Filing rows as `early.py`: reports with revenue and prior revenue > 0 and net income present,
 * ordered by filing date. TTM EPS: an annual filing sets it; a quarter adds its year-over-year
 * EPS change to the last annual EPS when that annual period ended 65–315 days earlier.
 */
export function legacyFilingRows(reports: readonly LegacyReport[]): LegacyFilingRow[] {
  const usable = reports
    .filter((h) => fin(h.rev) && h.rev > 0 && fin(h.rev0) && h.rev0 > 0 && fin(h.ni))
    .slice()
    .sort((a, b) => a.filed.localeCompare(b.filed));
  const growth = (x: number, y: number) => (y > 0 ? 100 * (x / y - 1) : NaN);
  let year: { end: string; eps: number } | null = null;
  return usable.map((h) => {
    const rev = h.rev!;
    const rev0 = h.rev0!;
    const ni = h.ni!;
    const af = h.splitFactor;
    let ttm: number;
    if (h.days >= 340) {
      year = { end: h.end, eps: n(h.eps) / af };
      ttm = year.eps;
    } else {
      const gap = year ? daysBetween(year.end, h.end) : NaN;
      ttm = year && gap > 65 && gap < 315 ? year.eps + (n(h.eps) - n(h.eps0)) / af : NaN;
    }
    const fcf = n(h.cfo) - n(h.capex);
    return {
      filed: h.filed,
      end: h.end,
      rev: r5(growth(rev, rev0)),
      eps: r5(growth(n(h.eps), n(h.eps0))),
      op: r5(growth(n(h.op), n(h.op0))),
      m: r5((100 * n(h.op)) / rev),
      c: r5((100 * n(h.cfo)) / rev),
      conv: r5(ni > 0 ? (100 * fcf) / ni : NaN),
      dm: r5(100 * (n(h.op) / rev - n(h.op0) / rev0)),
      nm: r5((100 * ni) / rev),
      fc: r5((100 * fcf) / rev),
      ttm: r5(ttm),
      dn: r5(100 * (ni / rev - n(h.ni0) / rev0)),
      ni: r5(growth(ni, n(h.ni0))),
    };
  });
}

/**
 * A filing row from fiscal year-to-date flows (Preview statements) with the same definitions as
 * {@link legacyFilingRows}. EPS-based fields stay null: the prototype used reported diluted EPS,
 * which provider statements don't carry, so TTM P/E, its median and acceleration are not derived.
 */
export function legacyFilingRowFromYtd(y: {
  filed: string;
  end: string;
  rev: number | null;
  rev0: number | null;
  op: number | null;
  op0: number | null;
  ni: number | null;
  ni0: number | null;
  fcf: number | null;
}): LegacyFilingRow | null {
  if (!fin(y.rev) || y.rev <= 0 || !fin(y.rev0) || y.rev0 <= 0 || !fin(y.ni)) return null;
  const growth = (x: number, b: number) => (b > 0 ? 100 * (x / b - 1) : NaN);
  return {
    filed: y.filed,
    end: y.end,
    rev: r5(growth(y.rev, y.rev0)),
    eps: null,
    op: r5(growth(n(y.op), n(y.op0))),
    m: r5((100 * n(y.op)) / y.rev),
    c: null,
    conv: null,
    dm: r5(100 * (n(y.op) / y.rev - n(y.op0) / y.rev0)),
    nm: r5((100 * y.ni) / y.rev),
    fc: r5((100 * n(y.fcf)) / y.rev),
    ttm: null,
    dn: r5(100 * (y.ni / y.rev - n(y.ni0) / y.rev0)),
    ni: r5(growth(y.ni, n(y.ni0))),
  };
}

/** Filing in force on `date` (`score.js`): filed strictly before, at most 160 days earlier; else -1. */
export function legacyFilingAt(filings: readonly LegacyFilingRow[], date: string): number {
  let j = -1;
  while (j + 1 < filings.length && filings[j + 1]!.filed < date) j++;
  return j >= 0 && Date.parse(date) - Date.parse(filings[j]!.filed) <= 160 * DAY ? j : -1;
}

/** Prototype sector naming: Finance skips the operating / FCF margin terms of Business. */
export function isLegacyFinance(sector: string): boolean {
  return sector === "Finance" || /^financial/i.test(sector);
}

const clip = (x: number) => Math.max(0, Math.min(100, x));
/** `score.js` avg: mean of finite values rounded (JS Math.round), null when none. */
const avg = (vs: (number | null)[]) => {
  const a = vs.filter((v): v is number => fin(v));
  return a.length ? Math.round(a.reduce((s, x) => s + x, 0) / a.length) : null;
};
const scale = (v: number | null, b: number, d: number) => (v == null ? null : clip(b + v * d));

/** Legacy Business score of filing `j` (`score.js` metrics: margins, margin change, profit history, FCF). */
export function legacyBusiness(rows: readonly LegacyFilingRow[], j: number, finance: boolean): { b: number | null; profit: number } {
  const h = rows[j]!;
  const prior = rows.slice(Math.max(0, j - 7), j + 1);
  const profit = (100 * prior.filter((t) => (t.nm ?? NaN) > 0).length) / prior.length;
  const b = avg([scale(h.nm, 25, 3.75), scale(h.dn, 65, 5), profit, finance ? null : scale(h.m, 25, 2.5), finance ? null : scale(h.fc, 35, 3)]);
  return { b, profit };
}

export type LegacySessionRow = {
  date: string;
  /** Priced sessions since the series start, inclusive (`early.py` `sessions`). */
  sessions: number;
  /** Filing in force (filed strictly before `date`, at most 160 days earlier), or -1. */
  filing: number;
  b: number | null;
  pe: number | null;
  med: number | null;
  val: number | null;
  /** Drawdown from the 252-session high (%). */
  dd: number;
};

/** Own P/E median: sampled every 5 sessions over the last 756, at least 52 samples (upper median). */
export const LEGACY_MEDIAN = { every: 5, window: 756, minSamples: 52 } as const;

/**
 * `score.js` `series()` for the Opportunity inputs: legacy Business of the filing in force,
 * P/E on split-adjusted closes and TTM EPS, own P/E median, price score and 252-session drawdown.
 * `closes` are split-adjusted (not dividend-adjusted) and strictly positive, one per session.
 */
export function legacySessionRows(args: {
  dates: readonly string[];
  closes: readonly number[];
  filings: readonly LegacyFilingRow[];
  finance: boolean;
}): LegacySessionRow[] {
  const { dates, closes: p, filings: hs } = args;
  const metrics = hs.map((_, j) => legacyBusiness(hs, j, args.finance).b);
  const out: LegacySessionRow[] = [];
  const priorPE: [number, number][] = [];
  let seen: number | null = null;
  let j = -1;
  for (let i = 0; i < p.length; i++) {
    const d = dates[i]!;
    const price = p[i]!;
    while (j + 1 < hs.length && hs[j + 1]!.filed < d) j++;
    const valid = j >= 0 && Date.parse(d) - Date.parse(hs[j]!.filed) <= 160 * DAY;
    const h = valid ? hs[j]! : null;
    let hi = -Infinity;
    for (let k = Math.max(i - 251, 0); k <= i; k++) hi = Math.max(hi, p[k]!);
    const dd = (price / hi - 1) * 100;
    const pe = h && (h.ttm ?? NaN) > 0 ? price / h.ttm! : null;
    if (pe && i % LEGACY_MEDIAN.every === 0) priorPE.push([i, pe]);
    while (priorPE.length && priorPE[0]![0] < i - LEGACY_MEDIAN.window) priorPE.shift();
    let med: number | null;
    if (i % LEGACY_MEDIAN.every) med = seen;
    else if (priorPE.length >= LEGACY_MEDIAN.minSamples) {
      const s = priorPE.map((o) => o[1]).sort((a, b) => a - b);
      med = s[Math.floor(s.length / 2)]!;
    } else med = null;
    seen = med;
    const val = pe ? avg([scale(pe, 143, -3.5), med ? clip(50 + 140 * (1 - pe / med)) : null]) : null;
    out.push({ date: d, sessions: i + 1, filing: valid ? j : -1, b: valid ? metrics[j]! : null, pe, med, val, dd });
  }
  return out;
}

/** S&P drawdown (%) from its 252-observation high on each date (pandas rolling(252) — null before 252). */
export function marketDrawdowns(dates: readonly string[], closes: readonly number[]): Map<string, number> {
  const out = new Map<string, number>();
  for (let i = 251; i < closes.length; i++) {
    let hi = -Infinity;
    for (let k = i - 251; k <= i; k++) hi = Math.max(hi, closes[k]!);
    out.set(dates[i]!, (closes[i]! / hi - 1) * 100);
  }
  return out;
}

export type LegacyMonthRow = {
  date: string;
  sessions: number;
  b: number | null;
  val: number | null;
  pe: number | null;
  med: number | null;
  dd: number;
  file: string | null;
  rev: number | null;
  eps: number | null;
  nm: number | null;
  fc: number | null;
  market: number | null;
  acc: boolean | null;
};

/**
 * Month-end rows (`early.py`): last session of each calendar month, market = S&P drawdown on that
 * session, acc = revenue and EPS growth both positive and above the previous distinct filing seen
 * at a month end, filed 40–150 days earlier (null without a filing in force).
 */
export function legacyMonthRows(args: {
  dates: readonly string[];
  closes: readonly number[];
  filings: readonly LegacyFilingRow[];
  finance: boolean;
  market: ReadonlyMap<string, number>;
}): LegacyMonthRow[] {
  const s = legacySessionRows(args);
  const rows: LegacyMonthRow[] = [];
  let prevFile: LegacyFilingRow | null = null;
  const accByFile = new Map<string, boolean>();
  for (let i = 0; i < s.length; i++) {
    const r = s[i]!;
    if (r.date.slice(0, 7) === s[i + 1]?.date.slice(0, 7)) continue;
    const h = r.filing >= 0 ? args.filings[r.filing]! : null;
    if (h && !accByFile.has(h.filed)) {
      const ok =
        prevFile != null &&
        (h.rev ?? NaN) > (prevFile.rev ?? NaN) &&
        (h.eps ?? NaN) > (prevFile.eps ?? NaN) &&
        (h.rev ?? NaN) > 0 &&
        (h.eps ?? NaN) > 0 &&
        daysBetween(prevFile.filed, h.filed) >= 40 &&
        daysBetween(prevFile.filed, h.filed) <= 150;
      accByFile.set(h.filed, ok);
      prevFile = h;
    }
    rows.push({
      date: r.date,
      sessions: r.sessions,
      b: r.b,
      val: r.val,
      pe: r.pe,
      med: r.med,
      dd: r.dd,
      file: h?.filed ?? null,
      rev: h?.rev ?? null,
      eps: h?.eps ?? null,
      nm: h?.nm ?? null,
      fc: h?.fc ?? null,
      market: args.market.get(r.date) ?? null,
      acc: h ? accByFile.get(h.filed)! : null,
    });
  }
  return rows;
}

/** Base inputs of a month-end row. Missing filing → unknown (never false, never substituted). */
export function legacyBaseInputs(r: LegacyMonthRow): OpportunityBaseInputs {
  return {
    sessions: r.sessions,
    fc: r.fc,
    rev: r.rev,
    pe: r.pe,
    med: r.med,
    business: r.b,
    val: r.val,
    draw: r.dd,
    sp: r.market,
    acc: r.file ? r.acc : null,
  };
}

export function legacyOpportunity(r: LegacyMonthRow): OpportunityBaseResult {
  return evaluateOpportunityBase(legacyBaseInputs(r));
}
