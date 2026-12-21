import "server-only";

import type { ChartingSeriesPoint } from "@/lib/market/charting-series-types";
import {
  buildChartingPointsFromFundamentalsRoot,
  buildTtmChartingPointFromFundamentalsRoot,
} from "@/lib/market/eodhd-charting-series";
import { fetchEodhdFundamentalsJson } from "@/lib/market/eodhd-fundamentals";
import { formatUsdCompact, formatUsdPrice } from "@/lib/market/key-stats-basic-format";

function num(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim()) {
    const n = Number(v.replace(/,/g, ""));
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

export type KeyStatsRevenueProfitRow = { label: string; value: string };

const DAY_MS = 86400000;
/** Share counts across the four TTM quarters may drift (buybacks/issuance) but not jump like a split. */
const TTM_SHARE_DRIFT_MAX = 1.25;
/** Summed quarterly EPS vs TTM net income ÷ latest shares. */
const TTM_EPS_CROSSCHECK_TOLERANCE = 0.1;

function ymdMs(v: unknown): number | null {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}/.test(v) || v.startsWith("0000")) return null;
  const t = Date.parse(`${v.slice(0, 10)}T12:00:00.000Z`);
  return Number.isFinite(t) ? t : null;
}

function quarterlyIncomeRow(root: Record<string, unknown>, periodEnd: string): Record<string, unknown> | null {
  const fin = root.Financials as Record<string, unknown> | undefined;
  const is = fin?.Income_Statement as Record<string, unknown> | undefined;
  const q = is?.quarterly as Record<string, unknown> | undefined;
  const row = q?.[periodEnd.slice(0, 10)];
  return row && typeof row === "object" ? (row as Record<string, unknown>) : null;
}

/** Net income ≠ income applicable to common (> 0.5%) — preferred dividends or other common adjustments. */
function hasPreferredDividendGap(root: Record<string, unknown>, periodEnd: string): boolean {
  const row = quarterlyIncomeRow(root, periodEnd);
  const ni = num(row?.netIncome);
  const common = num(row?.netIncomeApplicableToCommonShares);
  if (ni == null || common == null || Math.abs(ni) < 1e-9) return false;
  return Math.abs(ni - common) / Math.abs(ni) > 0.005;
}

/**
 * Statement TTM diluted EPS (sum of four contiguous GAAP quarters) when it is internally consistent.
 * Returns null — so the caller falls back to the vendor figure — when a split falls inside or after the
 * window (quarters on different share bases than today's price), share counts jump, or the sum
 * disagrees with TTM net income ÷ latest shares.
 */
export function validatedStatementTtmEps(root: Record<string, unknown>, ttm: ChartingSeriesPoint | null): number | null {
  if (!ttm || ttm.eps == null || !Number.isFinite(ttm.eps)) return null;
  const quarters = buildChartingPointsFromFundamentalsRoot(root, "quarterly");
  const end = quarters.findIndex((p) => p.periodEnd.slice(0, 10) === ttm.periodEnd.slice(0, 10));
  if (end < 3) return null;
  const window = quarters.slice(end - 3, end + 1);
  if (window.some((p) => p.eps == null || !Number.isFinite(p.eps))) return null;

  const sd = root.SplitsDividends && typeof root.SplitsDividends === "object"
    ? (root.SplitsDividends as Record<string, unknown>)
    : null;
  const splitMs = ymdMs(sd?.LastSplitDate);
  const windowStartMs = ymdMs(window[0]!.periodEnd);
  if (splitMs != null && windowStartMs != null && splitMs > windowStartMs - 92 * DAY_MS) return null;

  const shares = window.map((p) => p.sharesOutstanding);
  if (shares.some((s) => s == null || !Number.isFinite(s) || s <= 0)) return null;
  const nums = shares as number[];
  if (Math.max(...nums) / Math.min(...nums) > TTM_SHARE_DRIFT_MAX) return null;

  // Statement EPS is often derived from total net income; with preferred dividends (JPM) that overstates
  // common EPS unless every quarter reports income applicable to common shares.
  if (window.some((p) => hasPreferredDividendGap(root, p.periodEnd))) return null;

  if (ttm.netIncome != null && Number.isFinite(ttm.netIncome)) {
    const implied = ttm.netIncome / nums[nums.length - 1]!;
    if (Math.abs(implied) > 1e-9 && Math.abs(ttm.eps - implied) / Math.abs(implied) > TTM_EPS_CROSSCHECK_TOLERANCE) {
      return null;
    }
  }
  return ttm.eps;
}

/**
 * Trailing-twelve-months figures — the same TTM point as the Financials “TTM” column
 * (provider `.ttm` block, else four contiguous quarters). EPS is the validated statement TTM diluted EPS
 * (NVDA $9.31 = issuer 9M 7.55 + Q4 1.76); vendor `DilutedEpsTTM` ($9.54, the P/E basis) only when the
 * statement sum fails validation. Adjusted `Earnings.History` EPS is never used here.
 */
export async function fetchEodhdKeyStatsRevenueProfit(
  ticker: string,
  fundamentalsRoot?: Record<string, unknown> | null,
): Promise<{ rows: KeyStatsRevenueProfitRow[] } | null> {
  const root = fundamentalsRoot ?? (await fetchEodhdFundamentalsJson(ticker));
  if (!root) return null;

  const hl = root.Highlights && typeof root.Highlights === "object" ? (root.Highlights as Record<string, unknown>) : null;
  const ttm = buildTtmChartingPointFromFundamentalsRoot(root);

  const revenue = ttm?.revenue ?? num(hl?.RevenueTTM);
  const grossProfit = ttm?.grossProfit ?? num(hl?.GrossProfitTTM);
  const operatingIncome = ttm?.operatingIncome ?? null;
  const netIncome = ttm?.netIncome ?? null;
  const ebitda = ttm?.ebitda ?? num(hl?.EBITDA);
  const eps = validatedStatementTtmEps(root, ttm) ?? num(hl?.DilutedEpsTTM ?? hl?.EarningsShare);
  const fcf = ttm?.freeCashFlow ?? null;
  const capex = ttm?.capitalExpenditures ?? null;

  const rows: KeyStatsRevenueProfitRow[] = [
    { label: "Revenue", value: revenue != null ? formatUsdCompact(revenue) : "—" },
    { label: "Gross Profit", value: grossProfit != null ? formatUsdCompact(grossProfit) : "—" },
    { label: "Operating Income", value: operatingIncome != null ? formatUsdCompact(operatingIncome) : "—" },
    { label: "Net Income", value: netIncome != null ? formatUsdCompact(netIncome) : "—" },
    { label: "EBITDA", value: ebitda != null ? formatUsdCompact(ebitda) : "—" },
    { label: "EPS", value: eps != null ? formatUsdPrice(eps) : "—" },
    /** Dollar free cash flow — distinct from Margins “Free Cash Flow Margin”. */
    { label: "Free Cash Flow", value: fcf != null ? formatUsdCompact(fcf) : "—" },
    { label: "CapEx", value: capex != null ? formatUsdCompact(capex) : "—" },
  ];

  return { rows };
}
