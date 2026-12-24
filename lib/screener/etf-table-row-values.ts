/**
 * Screener → ETFs row values (pure; `etf-table-row-values.test.ts`).
 *
 * Missing data is never painted as a number: price must be finite and > 0 (a provider `0` is a missing
 * quote, not a $0.00 ETF), percents must be finite. Missing price / 1D are `NaN` on the server (JSON
 * serializes them to `null`); 1M / YTD are `null`. The table renders all of those as "-".
 */

import type { EtfTableRow } from "@/lib/screener/screener-etfs-universe";

export function firstPositivePrice(...values: readonly unknown[]): number | null {
  for (const v of values) {
    if (typeof v === "number" && Number.isFinite(v) && v > 0) return v;
  }
  return null;
}

export function firstFinitePct(...values: readonly unknown[]): number | null {
  for (const v of values) {
    if (typeof v === "number" && Number.isFinite(v)) return v;
  }
  return null;
}

export type EtfRowSources = {
  ticker: string;
  name: string;
  quote?: { price?: number | null; changePercent1D?: number | null } | null;
  derived?: { changePercent1M?: number | null; changePercentYTD?: number | null } | null;
  /** EODHD screener returns from the shared universe call (fallback only). */
  meta: { adjustedClose: number | null; refund1dP: number | null; refund1mP: number | null; refundYtdP: number | null };
};

/** Live hub quote → screener close/returns → missing. 1D from the screener is only used alongside its own close. */
export function buildEtfTableRow(s: EtfRowSources): EtfTableRow {
  const livePrice = firstPositivePrice(s.quote?.price);
  const value = livePrice ?? firstPositivePrice(s.meta.adjustedClose);
  const liveChange = livePrice != null ? firstFinitePct(s.quote?.changePercent1D) : null;
  const change1D = value == null ? null : (liveChange ?? firstFinitePct(s.meta.refund1dP));
  return {
    name: s.name,
    symbol: s.ticker.trim().toUpperCase(),
    value: value ?? Number.NaN,
    change1D: change1D ?? Number.NaN,
    change1M: firstFinitePct(s.derived?.changePercent1M, s.meta.refund1mP),
    changeYTD: firstFinitePct(s.derived?.changePercentYTD, s.meta.refundYtdP),
  };
}

/**
 * Client guard for rows that crossed JSON (`NaN` → `null`, older payloads, hand-built fixtures): keeps
 * every row, coerces missing price / 1D to `NaN` and missing 1M / YTD to `null`. Never yields 0 for missing.
 */
export function normalizeEtfTableRows(rows: readonly unknown[] | null | undefined): EtfTableRow[] {
  if (!Array.isArray(rows)) return [];
  const out: EtfTableRow[] = [];
  for (const raw of rows) {
    if (!raw || typeof raw !== "object") continue;
    const r = raw as Record<string, unknown>;
    const symbol = typeof r.symbol === "string" ? r.symbol.trim().toUpperCase() : "";
    if (!symbol) continue;
    out.push({
      name: typeof r.name === "string" && r.name.trim() ? r.name : symbol,
      symbol,
      value: firstPositivePrice(r.value) ?? Number.NaN,
      change1D: firstFinitePct(r.change1D) ?? Number.NaN,
      change1M: firstFinitePct(r.change1M),
      changeYTD: firstFinitePct(r.changeYTD),
    });
  }
  return out;
}

/** Table cell text (matches `EtfsTable`): "-" for any missing value. */
export function formatEtfPriceCell(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return "-";
  return v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
