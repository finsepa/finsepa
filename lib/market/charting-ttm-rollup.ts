import type { ChartingSeriesPoint } from "@/lib/market/charting-series-types";

function num(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim()) {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function sumQuarterlyField(
  quarters: readonly ChartingSeriesPoint[],
  key: keyof ChartingSeriesPoint,
  requireAll: boolean,
): number | null {
  let sum: number | null = null;
  for (const q of quarters) {
    const v = q[key];
    if (typeof v === "number" && Number.isFinite(v)) sum = (sum ?? 0) + v;
    else if (requireAll) return null;
  }
  return sum;
}

const MS_PER_DAY = 86400000;
/** 52/53-week filers end quarters 84–98 days apart; month-end filers 89–92. */
const MIN_QUARTER_SPACING_DAYS = 70;
const MAX_QUARTER_SPACING_DAYS = 110;
/** TTM period end vs quarterly key (provider `.ttm` dates can differ by a few days). */
const TTM_PERIOD_MATCH_DAYS = 45;

function periodEndMs(periodEnd: string): number | null {
  const s = periodEnd.trim();
  const t = Date.parse(s.includes("T") ? s : `${s}T12:00:00.000Z`);
  return Number.isFinite(t) ? t : null;
}

/** True when each consecutive pair of quarters is one fiscal quarter apart (no gap, no duplicate). */
export function quartersAreContiguous(quarters: readonly { periodEnd: string }[]): boolean {
  for (let i = 1; i < quarters.length; i++) {
    const a = periodEndMs(quarters[i - 1]!.periodEnd);
    const b = periodEndMs(quarters[i]!.periodEnd);
    if (a == null || b == null) return false;
    const days = (b - a) / MS_PER_DAY;
    if (days < MIN_QUARTER_SPACING_DAYS || days > MAX_QUARTER_SPACING_DAYS) return false;
  }
  return true;
}

/** Trailing quarters with no income data (provider placeholder rows) are not reported periods. */
function dropTrailingEmptyQuarters(sorted: ChartingSeriesPoint[]): ChartingSeriesPoint[] {
  let end = sorted.length;
  while (end > 0) {
    const q = sorted[end - 1]!;
    if (q.revenue != null || q.netIncome != null) break;
    end -= 1;
  }
  return sorted.slice(0, end);
}

function sortQuarterly(quarterly: readonly ChartingSeriesPoint[]): ChartingSeriesPoint[] {
  return dropTrailingEmptyQuarters([...quarterly].sort((a, b) => a.periodEnd.localeCompare(b.periodEnd)));
}

/** Income statement + cash flow fields rolled up as sums over the last four quarters. */
const TTM_SUM_FIELDS = [
  "revenue",
  "grossProfit",
  "sga",
  "researchAndDevelopment",
  "otherOperatingExpense",
  "totalOperatingExpenses",
  "operatingIncome",
  "ebit",
  "netIncome",
  "ebitda",
  "eps",
  "epsBasic",
  "incomeBeforeTax",
  "incomeTaxExpense",
  "interestExpense",
  "freeCashFlow",
  "dividendsPaid",
  "dividendsPerShare",
  "cfDepreciationAmortization",
  "cfStockBasedCompensation",
  "cfOtherNonCashItems",
  "cfChangeInReceivables",
  "cfChangeInAccountsPayable",
  "cfChangeInOtherOperating",
  "cfOtherOperatingCashFlow",
  "cfChangeInWorkingCapital",
  "operatingCashFlow",
  "capitalExpenditures",
  "cfSaleOfPpe",
  "cfPurchasesOfInvestments",
  "cfProceedsFromInvestments",
  "cfPaymentsForAcquisitions",
  "cfProceedsFromDivestitures",
  "cfInvestments",
  "cfOtherInvestingCashFlow",
  "investingCashFlow",
  "cfShortTermDebtIssued",
  "cfShortTermDebtRepaid",
  "cfLongTermDebtIssued",
  "cfLongTermDebtRepaid",
  "cfNetDebtIssued",
  "cfIssuanceOfCommonStock",
  "cfRepurchaseOfCommonStock",
  "cfNetCommonStock",
  "cfOtherFinancingCashFlow",
  "financingCashFlow",
  "changeInCash",
  "cfExchangeRateEffect",
  "leveredFreeCashFlow",
  "unleveredFreeCashFlow",
] as const satisfies readonly (keyof ChartingSeriesPoint)[];

/**
 * Headline totals: a TTM figure built from fewer than four quarters understates the year,
 * so these stay null (Highlights TTM patch may fill them) unless all four quarters report.
 */
const TTM_REQUIRE_ALL_QUARTERS = new Set<keyof ChartingSeriesPoint>([
  "revenue",
  "grossProfit",
  "operatingIncome",
  "ebit",
  "netIncome",
  "ebitda",
  "eps",
  "epsBasic",
  "incomeBeforeTax",
  "freeCashFlow",
  "operatingCashFlow",
  "capitalExpenditures",
]);

/** Cleared on LTM — recomputed downstream or not meaningful vs fiscal years. */
const TTM_CLEAR_FIELDS = [
  "effectiveTaxRate",
  "grossMargin",
  "operatingMargin",
  "ebitdaMargin",
  "netMargin",
  "preTaxMargin",
  "fcfMargin",
  "revenueYoy",
  "revenue3yCagr",
  "grossProfitYoy",
  "epsYoy",
  "eps3yCagr",
  "eps5yCagr",
  "dividendsPerShareYoy",
  "netIncomeYoy",
  "sharesOutstandingYoy",
  "marketCapYoy",
  "operatingCashFlowYoy",
  "freeCashFlowYoy",
  "peRatio",
  "trailingPe",
  "forwardPe",
  "psRatio",
  "priceBook",
  "priceFcf",
  "evEbitda",
  "evSales",
  "cashDebt",
  "dividendYield",
  "payoutRatio",
  "returnOnEquity",
  "returnOnAssets",
  "returnOnCapitalEmployed",
  "returnOnInvestment",
  "pegRatio",
  "priceToTangibleBook",
  "priceOcf",
  "evToEbit",
  "evToFcf",
  "debtToEbitda",
  "debtToFcf",
  "netDebtToEquity",
  "netDebtToEbitda",
  "netDebtToFcf",
  "assetTurnover",
  "quickRatio",
  "currentRatio",
  "returnOnInvestedCapital",
  "earningsYield",
  "fcfYield",
  "cashConversion",
  "interestCover",
  "fcfPerShare",
  "drawdown",
] as const satisfies readonly (keyof ChartingSeriesPoint)[];

function chartingPointHasNumericData(p: ChartingSeriesPoint): boolean {
  return Object.values(p).some((v) => typeof v === "number" && Number.isFinite(v));
}

/**
 * Build trailing-twelve-months from the last four quarterly {@link ChartingSeriesPoint} rows.
 * Balance-sheet fields stay at the latest quarter; income / cash-flow fields are summed.
 */
export function rollupChartingPointsToTtm(
  quarterly: readonly ChartingSeriesPoint[],
): ChartingSeriesPoint | null {
  const sorted = sortQuarterly(quarterly);
  const last4 = sorted.slice(-4);
  const latest = last4[last4.length - 1];
  if (!latest) return null;
  const complete = last4.length === 4 && quartersAreContiguous(last4);

  const p: ChartingSeriesPoint = { ...latest, periodEnd: latest.periodEnd };

  for (const key of TTM_CLEAR_FIELDS) {
    p[key] = null;
  }

  for (const key of TTM_SUM_FIELDS) {
    const strict = TTM_REQUIRE_ALL_QUARTERS.has(key);
    p[key] = strict && !complete ? null : sumQuarterlyField(last4, key, strict);
  }

  return chartingPointHasNumericData(p) ? p : null;
}

type TtmYoyField =
  | "revenueYoy"
  | "grossProfitYoy"
  | "netIncomeYoy"
  | "epsYoy"
  | "operatingCashFlowYoy"
  | "freeCashFlowYoy"
  | "dividendsPerShareYoy"
  | "sharesOutstandingYoy";

const TTM_YOY_FLOW_FIELDS: readonly [keyof ChartingSeriesPoint, TtmYoyField][] = [
  ["revenue", "revenueYoy"],
  ["grossProfit", "grossProfitYoy"],
  ["netIncome", "netIncomeYoy"],
  ["eps", "epsYoy"],
  ["operatingCashFlow", "operatingCashFlowYoy"],
  ["freeCashFlow", "freeCashFlowYoy"],
  ["dividendsPerShare", "dividendsPerShareYoy"],
];

function yoyRatio(cur: number | null, prev: number | null): number | null {
  if (cur == null || prev == null || !Number.isFinite(cur) || !Number.isFinite(prev)) return null;
  if (Math.abs(prev) < 1e-9) return null;
  return (cur - prev) / Math.abs(prev);
}

/**
 * TTM vs the prior TTM (quarters t−7…t−4), as decimal ratios — the only like-for-like
 * comparison for a trailing column. Requires eight contiguous quarters ending at `ttmPeriodEnd`.
 */
export function ttmYoyFromQuarterly(
  quarterly: readonly ChartingSeriesPoint[],
  ttmPeriodEnd: string,
): Partial<Pick<ChartingSeriesPoint, TtmYoyField>> {
  const sorted = sortQuarterly(quarterly);
  const target = periodEndMs(ttmPeriodEnd);
  if (target == null) return {};
  let end = -1;
  for (let i = sorted.length - 1; i >= 0; i--) {
    const t = periodEndMs(sorted[i]!.periodEnd);
    if (t != null && Math.abs(t - target) <= TTM_PERIOD_MATCH_DAYS * MS_PER_DAY) {
      end = i;
      break;
    }
  }
  if (end < 7) return {};
  const window = sorted.slice(end - 7, end + 1);
  if (!quartersAreContiguous(window)) return {};
  const prior = window.slice(0, 4);
  const current = window.slice(4);

  const out: Partial<Pick<ChartingSeriesPoint, TtmYoyField>> = {};
  for (const [field, yoyField] of TTM_YOY_FLOW_FIELDS) {
    const strict = TTM_REQUIRE_ALL_QUARTERS.has(field);
    const v = yoyRatio(sumQuarterlyField(current, field, strict), sumQuarterlyField(prior, field, strict));
    if (v != null) out[yoyField] = v;
  }
  const shares = yoyRatio(current[3]!.sharesOutstanding, prior[3]!.sharesOutstanding);
  if (shares != null) out.sharesOutstandingYoy = shares;
  return out;
}

/** Fill gaps on an LTM point from EODHD Highlights (RevenueTTM, EBITDA, etc.). */
export function patchChartingTtmFromHighlights(
  p: ChartingSeriesPoint,
  root: Record<string, unknown>,
): void {
  const hl =
    root.Highlights && typeof root.Highlights === "object"
      ? (root.Highlights as Record<string, unknown>)
      : null;
  if (!hl) return;

  if (p.revenue == null) p.revenue = num(hl.RevenueTTM ?? hl.Revenue ?? hl.TotalRevenue);
  if (p.ebitda == null) p.ebitda = num(hl.EBITDA);
  if (p.eps == null) p.eps = num(hl.EarningsShare ?? hl.DilutedEPS ?? hl.EPS);
  if (p.netIncome == null) p.netIncome = num(hl.NetIncome ?? hl.NetIncomeTTM);
  if (p.marketCap == null) p.marketCap = num(hl.MarketCapitalization);
}
