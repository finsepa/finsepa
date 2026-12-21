import "server-only";

import { buildTtmChartingPointFromFundamentalsRoot } from "@/lib/market/eodhd-charting-series";
import { fetchEodhdFundamentalsJson } from "@/lib/market/eodhd-fundamentals";
import { pickLatestFinancialSubTable } from "@/lib/market/eodhd-pick-financial-block";
import { formatRatioAsPercent, unknownUnitRateToRatio } from "@/lib/market/key-stats-basic-format";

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

export type KeyStatsMarginsRow = { label: string; value: string };

/**
 * TTM margins as decimal ratios. Provider TTM fields first, else derived from the same TTM point as
 * Key Stats “Revenue & Profit” / Financials TTM (so every margin shares one revenue base).
 * "Free Cash Flow Margin" is **FCF ÷ revenue**.
 */
export async function fetchEodhdKeyStatsMargins(
  ticker: string,
  fundamentalsRoot?: Record<string, unknown> | null,
): Promise<{ rows: KeyStatsMarginsRow[] } | null> {
  const root = fundamentalsRoot ?? (await fetchEodhdFundamentalsJson(ticker));
  if (!root) return null;

  const hl = root.Highlights && typeof root.Highlights === "object" ? (root.Highlights as Record<string, unknown>) : null;
  const val = root.Valuation && typeof root.Valuation === "object" ? (root.Valuation as Record<string, unknown>) : null;
  const ratiosRow = pickLatestFinancialSubTable(root, [["Ratios", "Financial_Ratios"]]);
  const ttm = buildTtmChartingPointFromFundamentalsRoot(root);
  const pick = (keys: string[]) => ratioFromSections([hl, val], ratiosRow, keys);

  const gross =
    pick(["GrossMarginTTM", "GrossMargin", "GrossProfitMargin", "grossMargin", "GrossMarginRatio"]) ??
    ttm?.grossMargin ??
    null;
  const operating =
    pick(["OperatingMarginTTM", "OperatingMargin", "OperationMargin", "operatingMargin", "OperatingMarginRatio"]) ??
    ttm?.operatingMargin ??
    null;
  const ebitda =
    pick(["EBITDAMargin", "EBITDAMarginTTM", "EbitdaMargin", "ebitdaMargin", "EBITDAMarginRatio"]) ??
    ttm?.ebitdaMargin ??
    null;
  const preTax =
    pick(["PreTaxMargin", "PretaxMargin", "PreTaxMarginTTM", "preTaxMargin", "IncomeBeforeTaxMargin"]) ??
    ttm?.preTaxMargin ??
    null;
  const net =
    pick(["ProfitMargin", "NetMargin", "NetProfitMargin", "ProfitMarginTTM", "NetProfitMarginTTM", "NetMarginTTM"]) ??
    ttm?.netMargin ??
    null;
  const fcfMargin =
    pick(["FreeCashFlowMargin", "FreeCashFlowMarginTTM", "FCFMargin", "FreeCashFlowToRevenue"]) ??
    ttm?.fcfMargin ??
    null;

  const rows: KeyStatsMarginsRow[] = [
    { label: "Gross Margin", value: gross != null ? formatRatioAsPercent(gross) : "—" },
    { label: "Operating Margin", value: operating != null ? formatRatioAsPercent(operating) : "—" },
    { label: "EBITDA Margin", value: ebitda != null ? formatRatioAsPercent(ebitda) : "—" },
    { label: "Pre-Tax Margin", value: preTax != null ? formatRatioAsPercent(preTax) : "—" },
    { label: "Net Margin", value: net != null ? formatRatioAsPercent(net) : "—" },
    { label: "Free Cash Flow Margin", value: fcfMargin != null ? formatRatioAsPercent(fcfMargin) : "—" },
  ];

  return { rows };
}
