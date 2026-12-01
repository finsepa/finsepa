import {
  equityLiveChangePct,
  findEquityLiveQuote,
  type EquityLiveQuote,
} from "@/lib/market/equity-live-quotes-shared";
import type { ScreenerTableRow } from "@/lib/screener/screener-static";

/**
 * Infer prior close from the snapshot row so live tip can refresh 1D % without
 * trusting Yahoo `chartPreviousClose`.
 */
function priorCloseFromPricePct(price: number | null | undefined, pct: number | null | undefined): number | null {
  if (price == null || !Number.isFinite(price) || price <= 0) return null;
  if (pct == null || !Number.isFinite(pct) || pct <= -100) return null;
  const prior = price / (1 + pct / 100);
  return Number.isFinite(prior) && prior > 0 ? prior : null;
}

function priorCloseFromRow(row: ScreenerTableRow): number | null {
  return priorCloseFromPricePct(row.price, row.change1D);
}

/** Overlay shared tip batch onto screener companies / gainers rows (crypto-style). */
export function overlayEquityScreenerRows(
  rows: ScreenerTableRow[],
  quotes: Record<string, EquityLiveQuote> | null,
): ScreenerTableRow[] {
  if (!quotes || rows.length === 0) return rows;
  return rows.map((row) => {
    const q = findEquityLiveQuote(quotes, row.ticker);
    // Never overlay stale last-good as a live screener print.
    if (!q || q.stale) return row;
    const prior = q.previousClose ?? priorCloseFromRow(row);
    const pct = equityLiveChangePct(q.price, prior);
    return {
      ...row,
      price: q.price,
      change1D: pct ?? row.change1D,
    };
  });
}

/** ETF / index tables use `value` + `change1D` instead of `price`. */
export function overlayEquityValueRows<T extends { symbol: string; value: number; change1D: number | null }>(
  rows: T[],
  quotes: Record<string, EquityLiveQuote> | null,
): T[] {
  if (!quotes || rows.length === 0) return rows;
  return rows.map((row) => {
    const q = findEquityLiveQuote(quotes, row.symbol);
    if (!q || q.stale) return row;
    const prior = q.previousClose ?? priorCloseFromPricePct(row.value, row.change1D);
    const pct = equityLiveChangePct(q.price, prior);
    return {
      ...row,
      value: q.price,
      change1D: pct ?? row.change1D,
    };
  });
}
