/**
 * Provider-generated rating records (local Preview) for listings outside the archive.
 *
 * Builds the same 31-column monthly rows from EODHD statements and daily closes:
 * - point in time: a report is usable only after a verified date — its `filing_date` when that is
 *   after the period end (and within {@link MAX_REPORT_LAG_DAYS}), else the actual earnings report
 *   date; reports without either are dropped (never estimated). A month-end uses only reports
 *   dated strictly before it (as `cadence.ts` requires);
 * - metrics follow the archive identities verified against archived rows (fiscal YTD margins and
 *   growth, trailing P/E, annual P/S and FCF yield, latest balance sheet);
 * - Business / Growth / Financial Health come from the recovered monthly formulas;
 * - Technicals anchor = cadence absolute scales on the month-end close (matches the archive);
 * - Valuation anchor: the archive's sector comparison is unknown, so the Preview uses the cadence
 *   absolute scales on P/E, P/B, P/S and FCF yield — explicitly labelled, never archive parity;
 * - statements in a non-USD currency are converted with the month-end FX close for valuation
 *   ratios (margins / growth are currency-neutral);
 * - Opportunity: only the legacy inputs derivable with the prototype's definitions (Business,
 *   FCF margin, revenue growth; see legacy-opportunity.ts) are stored. EPS-based inputs are not,
 *   so the filter can rule Opportunity out but never in; no Exceptional flags.
 */

import type { RatingMonthlyRow } from "@/lib/finsepa-rating/cadence";
import {
  isLegacyFinance,
  legacyBusiness,
  legacyFilingAt,
  legacyFilingRowFromYtd,
  type LegacyFilingRow,
} from "@/lib/finsepa-rating/legacy-opportunity";
import { monthlyFundamentalScores } from "@/lib/finsepa-rating/monthly-formulas";
import { isCalendarMonthEnd } from "@/lib/finsepa-rating/monthly-ingest";
import type { RatingTickerRecord } from "@/lib/finsepa-rating/record";
import { addDaysYmd } from "@/lib/finsepa-rating/sessions";

export const MAX_REPORT_LAG_DAYS = 200;
const DAY_MS = 86_400_000;

export type ProviderReport = {
  period: string;
  available: string;
  dateSource: "filing_date" | "report_date";
  revenue: number | null;
  netIncome: number | null;
  operatingIncome: number | null;
  fcf: number | null;
  totalAssets: number | null;
  currentAssets: number | null;
  currentLiabilities: number | null;
  equity: number | null;
  cash: number | null;
  shares: number | null;
};

export type ParsedFundamentals = {
  name: string;
  sector: string;
  /** Classification only (never used in scoring). */
  industry?: string;
  type: string | null;
  exchange: string | null;
  /** Null when the provider omits it (never assumed USD). */
  priceCurrency: string | null;
  reportCurrency: string | null;
  /** Distinct statement currencies across verified reports (empty = unknown). */
  reportCurrencies: string[];
  quarterly: ProviderReport[];
  annual: ProviderReport[];
  dropped: { noVerifiedDate: number; futureDate: number };
  marketCap: number | null;
  /** Fiscal year-end period dates (annual statement keys), for fiscal year-to-date sums. */
  fiscalYearEnds: string[];
};

type Obj = Record<string, unknown>;
const num = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : Number.NaN;
  return Number.isFinite(n) ? n : null;
};
const ymdOk = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && v !== "0000-00-00";
const daysBetween = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / DAY_MS;

function verifiedDate(period: string, candidates: [unknown, ProviderReport["dateSource"]][], today: string) {
  for (const [d, source] of candidates) {
    if (!ymdOk(d)) continue;
    const lag = daysBetween(period, d);
    if (lag <= 0 || lag > MAX_REPORT_LAG_DAYS) continue;
    if (d > today) return { future: true as const };
    return { date: d, source };
  }
  return null;
}

function reportsFrom(fin: Obj, freq: "quarterly" | "yearly", earnings: Obj, today: string, dropped: ParsedFundamentals["dropped"], fallbackDates?: Map<string, ProviderReport>) {
  const section = (s: string) => (((fin[s] as Obj | undefined)?.[freq] as Record<string, Obj> | undefined) ?? {});
  const is = section("Income_Statement");
  const bs = section("Balance_Sheet");
  const cf = section("Cash_Flow");
  const out: ProviderReport[] = [];
  let currency: string | null = null;
  const currencies = new Set<string>();
  for (const period of Object.keys(is).sort()) {
    if (!ymdOk(period)) continue;
    const i = is[period]!;
    const b = bs[period] ?? {};
    const c = cf[period] ?? {};
    const eh = (earnings[period] as Obj | undefined) ?? {};
    const fb = fallbackDates?.get(period);
    const v = verifiedDate(
      period,
      [
        [i.filing_date, "filing_date"],
        [b.filing_date, "filing_date"],
        [eh.reportDate, "report_date"],
        [fb?.available, fb?.dateSource ?? "filing_date"],
      ],
      today,
    );
    if (!v) {
      dropped.noVerifiedDate++;
      continue;
    }
    if ("future" in v) {
      dropped.futureDate++;
      continue;
    }
    if (typeof i.currency_symbol === "string" && /^[A-Z]{3}$/.test(i.currency_symbol)) {
      currency = i.currency_symbol;
      currencies.add(i.currency_symbol);
    }
    const cfo = num(c.totalCashFromOperatingActivities);
    const capex = num(c.capitalExpenditures);
    out.push({
      period,
      available: v.date,
      dateSource: v.source,
      revenue: num(i.totalRevenue),
      netIncome: num(i.netIncome),
      operatingIncome: num(i.operatingIncome) ?? num(i.ebit),
      fcf: num(c.freeCashFlow) ?? (cfo != null && capex != null ? cfo - Math.abs(capex) : null),
      totalAssets: num(b.totalAssets),
      currentAssets: num(b.totalCurrentAssets),
      currentLiabilities: num(b.totalCurrentLiabilities),
      equity: num(b.totalStockholderEquity),
      cash: num(b.cash) ?? num(b.cashAndShortTermInvestments),
      shares: num(b.commonStockSharesOutstanding),
    });
  }
  return { reports: out, currency, currencies };
}

export function parseFundamentals(root: unknown, today: string): ParsedFundamentals | null {
  const r = root as Obj | null;
  const g = (r?.General as Obj | undefined) ?? null;
  if (!r || !g) return null;
  const fin = (r.Financials as Obj | undefined) ?? {};
  const earnings = (((r.Earnings as Obj | undefined)?.History as Obj | undefined) ?? {}) as Obj;
  const dropped = { noVerifiedDate: 0, futureDate: 0 };
  const q = reportsFrom(fin, "quarterly", earnings, today, dropped);
  const byPeriod = new Map(q.reports.map((x) => [x.period, x]));
  const a = reportsFrom(fin, "yearly", {}, today, { noVerifiedDate: 0, futureDate: 0 }, byPeriod);
  return {
    name: typeof g.Name === "string" ? g.Name : String(g.Code ?? ""),
    sector: typeof g.Sector === "string" ? g.Sector : "",
    industry: typeof g.Industry === "string" ? g.Industry : "",
    type: typeof g.Type === "string" ? g.Type : null,
    exchange: typeof g.Exchange === "string" ? g.Exchange : null,
    priceCurrency: typeof g.CurrencyCode === "string" && g.CurrencyCode ? g.CurrencyCode : null,
    reportCurrency: q.currency ?? a.currency,
    reportCurrencies: [...new Set([...q.currencies, ...a.currencies])].sort(),
    quarterly: q.reports,
    annual: a.reports,
    dropped,
    marketCap: num((r.Highlights as Obj | undefined)?.MarketCapitalization),
    fiscalYearEnds: Object.keys((((fin.Income_Statement as Obj | undefined)?.yearly as Obj | undefined) ?? {}) as Obj)
      .filter(ymdOk)
      .sort(),
  };
}

/** Extra days a report may be reused beyond the company's reporting step. */
export const MAX_REPORT_REUSE_EXTRA_DAYS = 120;
/** FX close must be this recent at the month-end, otherwise valuation is withheld. */
export const MAX_FX_AGE_DAYS = 7;

/** Median gap between recent report periods (91 quarterly, 182 semiannual, 365 annual). */
function reportingStepDays(reports: readonly ProviderReport[], end: number): number {
  const gaps: number[] = [];
  for (let k = end; k >= 1 && gaps.length < 7; k--) gaps.push(daysBetween(reports[k - 1]!.period, reports[k]!.period));
  if (!gaps.length) return 365;
  const m = gaps.sort((a, b) => a - b)[gaps.length >> 1]!;
  return m <= 120 ? 92 : m <= 210 ? 184 : 366;
}

export type PriceBar = { date: string; close: number; adjusted: number };
export type SplitEvent = { date: string; factor: number };

export function parseEodBars(raw: unknown): PriceBar[] {
  if (!Array.isArray(raw)) return [];
  const out: PriceBar[] = [];
  const seen = new Set<string>();
  for (const row of raw as Obj[]) {
    const date = row?.date;
    const close = num(row?.close);
    const adjusted = num(row?.adjusted_close) ?? close;
    if (!ymdOk(date) || close == null || close <= 0 || adjusted == null || adjusted <= 0 || seen.has(date)) continue;
    seen.add(date);
    out.push({ date, close, adjusted });
  }
  return out.sort((x, y) => x.date.localeCompare(y.date));
}

export function parseSplits(raw: unknown): SplitEvent[] {
  if (!Array.isArray(raw)) return [];
  return (raw as Obj[])
    .map((s) => {
      const m = typeof s?.split === "string" ? s.split.match(/^([\d.]+)\/([\d.]+)$/) : null;
      const f = m ? Number(m[1]) / Number(m[2]) : Number.NaN;
      return ymdOk(s?.date) && Number.isFinite(f) && f > 0 ? { date: s.date, factor: f } : null;
    })
    .filter((s): s is SplitEvent => !!s)
    .sort((a, b) => a.date.localeCompare(b.date));
}

/** Same technical inputs as `cadence.ts` (drawdown, RSI-14 Wilder, vs MA50, vs MA200) for every close. */
export function technicalSeries(prices: readonly number[]): (number | null)[][] {
  let u = 0;
  let d = 0;
  let ma50 = 0;
  let ma200 = 0;
  const peak: number[] = [];
  const out: (number | null)[][] = [];
  for (let j = 0; j < prices.length; j++) {
    const p = prices[j]!;
    const change = p - (prices[j - 1] || p);
    u = (u * 13) / 14 + Math.max(0, change);
    d = (d * 13) / 14 + Math.max(0, -change);
    ma50 += p - (prices[j - 50] || 0);
    ma200 += p - (prices[j - 200] || 0);
    while (peak.length && prices[peak[peak.length - 1]!]! <= p) peak.pop();
    peak.push(j);
    if (peak[0]! <= j - 252) peak.shift();
    out.push([
      100 * (p / prices[peak[0]!]! - 1),
      j >= 14 ? Math.round((100 * u) / (u + d || 1)) : null,
      j >= 49 ? 100 * ((50 * p) / ma50 - 1) : null,
      j >= 199 ? 100 * ((200 * p) / ma200 - 1) : null,
    ]);
  }
  return out;
}

function scaled(x: number | null, lo: number, hi: number): number | null {
  return x == null ? null : Math.max(0, Math.min(100, (100 * (x - lo)) / (hi - lo)));
}
function meanOf(xs: (number | null)[]): number | null {
  const v = xs.filter((x): x is number => x != null);
  return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null;
}
/** Cadence absolute scales (`valuation()` / `tech()` in cadence.ts). */
export const valuationAbsolute = (v: (number | null)[]) => meanOf([scaled(v[0]!, 50, 10), scaled(v[1]!, 8, 1), scaled(v[2]!, 12, 1), scaled(v[3]!, -2, 8)]);
export const technicalsAbsolute = (t: (number | null)[]) => meanOf([scaled(t[0]!, 0, -40), scaled(t[1]!, 75, 25), scaled(t[2]!, 20, -20), scaled(t[3]!, 40, -40)]);

const r3 = (v: number | null) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 1000) / 1000);
const pct = (a: number | null, b: number | null) => (a == null || b == null || b === 0 ? null : (100 * a) / b);
const growth = (a: number | null, b: number | null) => (a == null || b == null || b <= 0 ? null : 100 * (a / b - 1));

/** Trailing sums over the latest reports (4 quarters, 2 halves, or 1 annual), or null if not contiguous. */
export function trailing(reports: readonly ProviderReport[], end: number, key: keyof ProviderReport): number | null {
  const last = reports[end];
  if (!last) return null;
  const prev = reports[end - 1];
  const gap = prev ? daysBetween(prev.period, last.period) : 365;
  const n = gap >= 60 && gap <= 120 ? 4 : gap >= 150 && gap <= 210 ? 2 : gap >= 330 && gap <= 400 ? 1 : 0;
  if (!n || end - n + 1 < 0) return null;
  let sum = 0;
  for (let k = end - n + 1; k <= end; k++) {
    const r = reports[k]!;
    if (k > end - n + 1 && Math.abs(daysBetween(reports[k - 1]!.period, r.period) - gap) > 45) return null;
    const v = r[key];
    if (typeof v !== "number") return null;
    sum += v;
  }
  if (daysBetween(reports[end - n + 1]!.period, last.period) > 400) return null;
  return sum;
}

/**
 * Fiscal year-to-date sum through `reports[end]` (the figure a 10-Q / 10-K reports cumulatively),
 * or null when a period in the fiscal year is missing.
 */
export function fiscalYtd(reports: readonly ProviderReport[], end: number, key: keyof ProviderReport, fiscalYearEnds: readonly string[]): number | null {
  const cur = reports[end];
  if (!cur) return null;
  let fyStart: string | null = null;
  for (const fy of fiscalYearEnds) if (fy < cur.period) fyStart = fy;
  if (!fyStart || daysBetween(fyStart, cur.period) > 380) return null;
  // Reporting cadence from the median of recent gaps, so one missing quarter isn't read as semiannual.
  const gaps: number[] = [];
  for (let k = end; k >= 1 && gaps.length < 7; k--) gaps.push(daysBetween(reports[k - 1]!.period, reports[k]!.period));
  const step = gaps.length ? gaps.sort((a, b) => a - b)[gaps.length >> 1]! : 365;
  const unit = step >= 60 && step <= 120 ? 91.3 : step >= 150 && step <= 210 ? 182.6 : 365.25;
  const expected = Math.max(1, Math.round(daysBetween(fyStart, cur.period) / unit));
  let sum = 0;
  let count = 0;
  for (let k = end; k >= 0 && reports[k]!.period > fyStart; k--) {
    const v = reports[k]![key];
    if (typeof v !== "number") return null;
    sum += v;
    count++;
  }
  return count === expected ? sum : null;
}

export type GenerateInputs = {
  ticker: string;
  fundamentals: ParsedFundamentals;
  bars: PriceBar[];
  splits: SplitEvent[];
  /** USD per unit of the report currency, by date (empty when the report currency is USD). */
  fx: { date: string; close: number }[];
  /** S&P 500 index closes for column 6. */
  spx: { date: string; close: number }[];
  /** Universe percentiles by month: sorted values for metric columns 12..22 (archive cross-section). */
  xsection?: Record<string, number[][]>;
  fromMonth?: string;
};

function lastOnOrBefore<T extends { date: string }>(xs: readonly T[], ymd: string): T | null {
  let lo = 0;
  let hi = xs.length - 1;
  let best: T | null = null;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (xs[mid]!.date <= ymd) {
      best = xs[mid]!;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return best;
}

function percentileOf(sorted: number[], x: number): number {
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
 * Legacy Opportunity filing rows from verified reports: each report is a filing (`available` =
 * verified filing date) with fiscal year-to-date flows vs the same year-to-date a year earlier.
 */
export function previewLegacyFilings(f: Pick<ParsedFundamentals, "quarterly" | "annual" | "fiscalYearEnds">): LegacyFilingRow[] {
  const q = f.quarterly.length > 0;
  const series = q ? f.quarterly : f.annual;
  const ytd = (k: keyof ProviderReport, i: number) => (q ? fiscalYtd(series, i, k, f.fiscalYearEnds) : ((series[i]?.[k] as number | null) ?? null));
  const rows: LegacyFilingRow[] = [];
  for (let i = 0; i < series.length; i++) {
    let ago = -1;
    for (let k = i - 1; k >= 0; k--) {
      const lag = daysBetween(series[k]!.period, series[i]!.period);
      if (lag >= 330 && lag <= 400) {
        ago = k;
        break;
      }
      if (lag > 400) break;
    }
    if (ago < 0) continue;
    const row = legacyFilingRowFromYtd({
      filed: series[i]!.available,
      end: series[i]!.period,
      rev: ytd("revenue", i),
      rev0: ytd("revenue", ago),
      op: ytd("operatingIncome", i),
      op0: ytd("operatingIncome", ago),
      ni: ytd("netIncome", i),
      ni0: ytd("netIncome", ago),
      fcf: ytd("fcf", i),
    });
    if (row) rows.push(row);
  }
  return rows.sort((a, b) => a.filed.localeCompare(b.filed));
}

/** Per month-end legacy inputs (Business, FCF margin, revenue growth) of the filing in force. */
export function previewLegacyInputs(monthEnds: readonly string[], filings: readonly LegacyFilingRow[], sector: string): NonNullable<RatingTickerRecord["legacy"]> {
  const finance = isLegacyFinance(sector);
  return monthEnds.map((m) => {
    const j = legacyFilingAt(filings, m);
    if (j < 0) return [m, null, null, null];
    return [m, legacyBusiness(filings, j, finance).b, filings[j]!.fc, filings[j]!.rev];
  });
}

export type GenerateResult = { record: RatingTickerRecord; notes: string[] };

export function generateProviderRecord(input: GenerateInputs): GenerateResult | { error: string } {
  const f = input.fundamentals;
  const notes: string[] = [];
  if (!f.priceCurrency) return { error: "price_currency_unknown" };
  if (f.priceCurrency !== "USD") return { error: `price_currency_${f.priceCurrency}` };
  if (input.bars.length < 260) return { error: "insufficient_price_history" };
  // Statement currency must be known and consistent; never assumed to be USD.
  if (!f.reportCurrency || !f.reportCurrencies.length) return { error: "report_currency_unknown" };
  if (f.reportCurrencies.length > 1) return { error: "report_currency_mixed" };
  const needFx = f.reportCurrency !== "USD";
  if (needFx && !input.fx.length) return { error: `fx_missing_${f.reportCurrency}` };
  if (needFx) notes.push(`fx_${f.reportCurrency}_to_USD`);
  if (!f.quarterly.length && !f.annual.length) return { error: "no_verified_reports" };

  const dates = input.bars.map((b) => b.date);
  const adjusted = input.bars.map((b) => b.adjusted);
  const tech = technicalSeries(adjusted);
  const idx = new Map(dates.map((d, i) => [d, i]));
  const spxCloses = input.spx.map((s) => s.close);
  const spxIdx = new Map(input.spx.map((s, i) => [s.date, i]));
  const reports = f.quarterly;
  const months: RatingMonthlyRow[] = [];
  const pctOut: Record<string, (number | null)[]> = {};
  let staleReportMonths = 0;
  let shareJumpMonths = 0;
  let staleFxMonths = 0;

  for (const date of dates) {
    if (!isCalendarMonthEnd(date) || (input.fromMonth && date < input.fromMonth)) continue;
    const usable = reports.filter((r) => r.available < date);
    const annual = f.annual.filter((r) => r.available < date);
    if (!usable.length && !annual.length) continue;
    const qe = usable.length - 1;
    const q0 = usable[qe] ?? null;
    const a0 = annual.at(-1) ?? null;
    const latest = q0 && (!a0 || q0.period >= a0.period) ? q0 : a0!;
    const series = q0 ? usable : annual;
    const end = q0 ? qe : annual.length - 1;
    const ttm = (k: keyof ProviderReport) => trailing(series, end, k);
    // A report is reused only within its reporting cadence + 120 days (no indefinite carry-forward
    // when the provider stops delivering newer filings).
    if (daysBetween(latest.period, date) > reportingStepDays(series, end) + MAX_REPORT_REUSE_EXTRA_DAYS) {
      staleReportMonths++;
      continue;
    }

    const ni = ttm("netIncome");
    // Margins, YoY growth and profitability use fiscal year-to-date figures (as reported in each
    // 10-Q / 10-K, matching the archive); P/E uses trailing earnings, P/S and FCF yield the latest annual report.
    const yearAgo = (() => {
      for (let k = end - 1; k >= 0; k--) {
        const lag = daysBetween(series[k]!.period, series[end]!.period);
        if (lag >= 330 && lag <= 400) return k;
        if (lag > 400) break;
      }
      return -1;
    })();
    const cur = series[end]!;
    const ago = yearAgo >= 0 ? series[yearAgo]! : null;
    const fye = f.fiscalYearEnds;
    const ytd = (k: keyof ProviderReport, i = end) => (q0 ? fiscalYtd(series, i, k, fye) : (series[i]?.[k] as number | null) ?? null);
    const ytdRev = ytd("revenue");
    const ytdNi = ytd("netIncome");
    const ytdOp = ytd("operatingIncome");
    const agoRev = yearAgo >= 0 ? ytd("revenue", yearAgo) : null;
    const agoNi = yearAgo >= 0 ? ytd("netIncome", yearAgo) : null;
    const shares = latest.shares;
    const eps = ytdNi != null && cur.shares ? ytdNi / cur.shares : null;
    const epsPrev = agoNi != null && ago?.shares ? agoNi / ago.shares : null;
    const prevReport = end >= 1 ? series[end - 1]! : null;
    const bvps = latest.equity != null && shares ? latest.equity / shares : null;
    const bvpsPrev = prevReport?.equity != null && prevReport.shares ? prevReport.equity / prevReport.shares : null;

    const flags: number[] = [];
    for (let k = Math.max(0, end - 7); k <= end; k++) {
      const v = ytd("netIncome", k);
      if (v != null) flags.push(v > 0 ? 100 : 0);
    }

    // Valuation at the month-end raw close; shares split-adjusted from the report period to the month-end.
    const bar = input.bars[idx.get(date)!]!;
    const splitFactor = input.splits.filter((s) => s.date > latest.period && s.date <= date).reduce((p, s) => p * s.factor, 1);
    const fxPoint = needFx ? lastOnOrBefore(input.fx, date) : null;
    const fxFresh = !needFx || (fxPoint != null && daysBetween(fxPoint.date, date) <= MAX_FX_AGE_DAYS);
    if (!fxFresh) staleFxMonths++;
    const fxRate = !needFx ? 1 : fxFresh ? fxPoint!.close : null;
    // Unexplained share-count jumps (ADR ratio changes, class mix-ups, unit errors) withhold valuation.
    const prevShares = prevReport?.shares;
    const splitSincePrev = prevReport
      ? input.splits.filter((s) => s.date > prevReport.period && s.date <= latest.period).reduce((p, s) => p * s.factor, 1)
      : 1;
    const shareJump = !!(shares && prevShares && prevShares > 0 && !(shares / (prevShares * splitSincePrev) >= 0.5 && shares / (prevShares * splitSincePrev) <= 2));
    if (shareJump) shareJumpMonths++;
    const sharesNow = shares && !shareJump ? shares * splitFactor : null;
    const mcap = sharesNow && fxRate ? bar.close * sharesNow : null;
    const usd = (v: number | null) => (v == null || fxRate == null ? null : v * fxRate);
    const pe = mcap != null && ni != null && ni > 0 ? mcap / usd(ni)! : null;
    const pb = mcap != null && latest.equity != null && latest.equity > 0 ? mcap / usd(latest.equity)! : null;
    // P/S and FCF yield use the latest annual report (matches the archive); P/E uses trailing earnings.
    const annRev = a0?.revenue ?? null;
    const annFcf = a0?.fcf ?? null;
    const ps = mcap != null && annRev != null && annRev > 0 ? mcap / usd(annRev)! : null;
    const fy = mcap != null && annFcf != null && mcap > 0 ? (100 * usd(annFcf)!) / mcap : null;

    const annualRoce =
      a0 && a0.operatingIncome != null && a0.totalAssets != null && a0.currentLiabilities != null && a0.totalAssets - a0.currentLiabilities > 0
        ? (100 * a0.operatingIncome) / (a0.totalAssets - a0.currentLiabilities)
        : null;
    const t = tech[idx.get(date)!]!;
    const si = spxIdx.get(date);
    let spDraw: number | null = null;
    if (si != null) {
      let hi = 0;
      for (let k = Math.max(0, si - 251); k <= si; k++) hi = Math.max(hi, spxCloses[k]!);
      spDraw = hi > 0 ? 100 * (spxCloses[si]! / hi - 1) : null;
    }

    const metrics: (number | null)[] = [
      r3(pct(ytdNi, ytdRev)),
      r3(pct(ytdOp, ytdRev)),
      r3(annualRoce),
      ytdNi == null ? null : ytdNi > 0 ? 100 : 0,
      flags.length ? r3(flags.reduce((s, x) => s + x, 0) / flags.length) : null,
      r3(growth(ytdRev, agoRev)),
      r3(eps != null && epsPrev != null && epsPrev > 0 ? 100 * (eps / epsPrev - 1) : null),
      r3(growth(bvps, bvpsPrev)),
      r3(pct(latest.equity, latest.totalAssets)),
      r3(latest.currentAssets != null && latest.currentLiabilities ? latest.currentAssets / latest.currentLiabilities : null),
      r3(pct(latest.cash, latest.totalAssets)),
      r3(pe),
      r3(pb),
      r3(ps),
      r3(fy),
      r3(t[0]!),
      t[1] ?? null,
      r3(t[2]!),
      r3(t[3]!),
    ];
    const row: RatingMonthlyRow = Array(31).fill(null);
    row[0] = date;
    row[3] = metrics.filter((v) => v != null).length;
    row[4] = latest.available;
    row[5] = a0?.available ?? null;
    row[6] = r3(spDraw);
    metrics.forEach((v, k) => (row[12 + k] = v));
    const fs = monthlyFundamentalScores(row);
    row[7] = fs.business;
    row[8] = fs.growth;
    row[9] = fs.health;
    const val = valuationAbsolute(metrics.slice(11, 15));
    const tec = technicalsAbsolute(t);
    row[10] = val == null ? null : Math.round(val);
    row[11] = tec == null ? null : Math.round(tec);
    months.push(row);

    const xs = input.xsection?.[date];
    if (xs) pctOut[date] = Array.from({ length: 11 }, (_, k) => (typeof row[12 + k] === "number" && xs[k]?.length ? percentileOf(xs[k]!, row[12 + k] as number) : null));
  }
  if (!months.length) return { error: staleReportMonths ? "stale_reports_only" : "no_month_rows" };
  if (staleReportMonths) notes.push(`stale_report_months_${staleReportMonths}`);
  if (shareJumpMonths) notes.push(`share_jump_months_${shareJumpMonths}`);
  if (staleFxMonths) notes.push(`stale_fx_months_${staleFxMonths}`);

  // Share-basis check (ADR ratios, share-class splits): implied market cap at the last close must
  // agree with the provider's reported market cap, otherwise valuation inputs are withheld.
  const lastBar = input.bars.at(-1)!;
  const shareReport = [...reports, ...f.annual]
    .filter((r) => r.available <= lastBar.date && r.shares != null && r.shares > 0)
    .sort((a, b) => a.period.localeCompare(b.period))
    .at(-1);
  if (shareReport && f.marketCap && f.marketCap > 0) {
    const factor = input.splits.filter((s) => s.date > shareReport.period && s.date <= lastBar.date).reduce((p, s) => p * s.factor, 1);
    const ratio = (lastBar.close * shareReport.shares! * factor) / f.marketCap;
    if (!(ratio >= 0.6 && ratio <= 1.67)) {
      notes.push("valuation_withheld_share_basis_mismatch");
      for (const row of months) {
        for (let c = 23; c <= 26; c++) row[c] = null;
        row[10] = null;
        row[3] = row.slice(12, 31).filter((v) => typeof v === "number").length;
      }
    }
  } else {
    // Without an independent market cap the share basis can't be verified: withhold valuation.
    notes.push(shareReport ? "valuation_withheld_no_market_cap" : "valuation_withheld_no_share_count");
    for (const row of months) {
      for (let c = 23; c <= 26; c++) row[c] = null;
      row[10] = null;
      row[3] = row.slice(12, 31).filter((v) => typeof v === "number").length;
    }
  }

  return {
    record: {
      version: 1,
      ticker: input.ticker,
      name: f.name,
      sector: f.sector,
      dates,
      closes: adjusted,
      months,
      base: [],
      pct: pctOut,
      legacy: previewLegacyInputs(
        months.map((r) => String(r[0])),
        previewLegacyFilings(f),
        f.sector,
      ),
    },
    notes,
  };
}

/** Calendar date `days` before `ymd`. */
export const minusDays = (ymd: string, days: number) => addDaysYmd(ymd, -days);
