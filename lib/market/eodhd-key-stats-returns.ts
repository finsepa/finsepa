import "server-only";

import { buildTtmChartingPointFromFundamentalsRoot } from "@/lib/market/eodhd-charting-series";
import { fetchEodhdFundamentalsJson } from "@/lib/market/eodhd-fundamentals";
import { pickLatestFinancialSubTable } from "@/lib/market/eodhd-pick-financial-block";
import { formatRatio, formatRatioAsPercent, unknownUnitRateToRatio } from "@/lib/market/key-stats-basic-format";

function num(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim()) {
    const n = Number(v.replace(/,/g, ""));
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function numFromRow(row: Record<string, unknown> | null, keys: string[]): number | null {
  if (!row) return null;
  for (const k of keys) {
    const n = num(row[k]);
    if (n != null) return n;
  }
  return null;
}

/** Highlights / Valuation are decimal ratios; `Financials.Ratios` rows may be percent points. */
function ratioFromSections(
  ratioSections: (Record<string, unknown> | null | undefined)[],
  ratiosRow: Record<string, unknown> | null,
  keys: string[],
): number | null {
  for (const sec of ratioSections) {
    const n = numFromRow(sec ?? null, keys);
    if (n != null) return n;
  }
  return unknownUnitRateToRatio(numFromRow(ratiosRow, keys));
}

export type KeyStatsReturnsRow = { label: string; value: string };

/**
 * Returns as decimal ratios. Provider TTM fields first, else derived from the TTM point
 * (TTM income / cash flow over the most recent balance sheet) — same as charting
 * `computeDerivedMarginsAndReturns`.
 */
export async function fetchEodhdKeyStatsReturns(
  ticker: string,
  fundamentalsRoot?: Record<string, unknown> | null,
): Promise<{ rows: KeyStatsReturnsRow[] } | null> {
  const root = fundamentalsRoot ?? (await fetchEodhdFundamentalsJson(ticker));
  if (!root) return null;

  const hl = root.Highlights && typeof root.Highlights === "object" ? (root.Highlights as Record<string, unknown>) : null;
  const val = root.Valuation && typeof root.Valuation === "object" ? (root.Valuation as Record<string, unknown>) : null;
  const ratiosRow = pickLatestFinancialSubTable(root, [["Ratios", "Financial_Ratios"]]);
  const ttm = buildTtmChartingPointFromFundamentalsRoot(root);
  const pick = (keys: string[]) => ratioFromSections([hl, val], ratiosRow, keys);

  const roe = pick(["ReturnOnEquityTTM", "ReturnOnEquity", "ROE"]) ?? ttm?.returnOnEquity ?? null;
  const roa = pick(["ReturnOnAssetsTTM", "ReturnOnAssets", "ROA"]) ?? ttm?.returnOnAssets ?? null;
  const roce =
    pick([
      "ReturnOnCapitalEmployedTTM",
      "ReturnOnCapitalEmployed",
      "ROCE",
      "roce",
      "returnOnCapitalEmployed",
      "ReturnOnCapitalEmployedRatio",
      "ROCERatio",
    ]) ??
    ttm?.returnOnCapitalEmployed ??
    null;
  const roi =
    pick(["ReturnOnInvestmentTTM", "ReturnOnInvestment", "ROI", "roi", "returnOnInvestment", "ReturnOnInvestmentRatio"]) ??
    ttm?.returnOnInvestment ??
    pick(["ReturnOnInvestedCapitalTTM", "ReturnOnInvestedCapital", "ROIC", "roic", "returnOnInvestedCapital"]);

  /** Multiple (OCF ÷ net income), not a percent. */
  const cashConversion =
    numFromRow(hl, ["CashConversion", "CashConversionRatio", "CashConversionTTM", "OperatingCashFlowToNetIncome"]) ??
    numFromRow(val, ["CashConversion", "CashConversionRatio", "CashConversionTTM", "OperatingCashFlowToNetIncome"]) ??
    numFromRow(ratiosRow, ["CashConversion", "CashConversionRatio", "CashConversionTTM", "OperatingCashFlowToNetIncome"]) ??
    ttm?.cashConversion ??
    null;

  const rows: KeyStatsReturnsRow[] = [
    { label: "Return on Equity (ROE)", value: roe != null ? formatRatioAsPercent(roe) : "—" },
    { label: "Return on Assets (ROA)", value: roa != null ? formatRatioAsPercent(roa) : "—" },
    { label: "Return on Capital Employed (ROCE)", value: roce != null ? formatRatioAsPercent(roce) : "—" },
    { label: "Return on Investments (ROI)", value: roi != null ? formatRatioAsPercent(roi) : "—" },
    { label: "Cash Conversion", value: cashConversion != null ? formatRatio(cashConversion) : "—" },
  ];

  return { rows };
}
