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
function priorCloseFromRow(row: ScreenerTableRow): number | null {
  const price = row.price;
  const pct = row.change1D;
  if (price == null || !Number.isFinite(price) || price <= 0) return null;
  if (pct == null || !Number.isFinite(pct) || pct <= -100) return null;
  const prior = price / (1 + pct / 100);
  return Number.isFinite(prior) && prior > 0 ? prior : null;
}

/** Overlay shared tip batch onto screener companies / gainers rows (crypto-style). */
export function overlayEquityScreenerRows(
  rows: ScreenerTableRow[],
  quotes: Record<string, EquityLiveQuote> | null,
): ScreenerTableRow[] {
  if (!quotes || rows.length === 0) return rows;
  return rows.map((row) => {
    const q = findEquityLiveQuote(quotes, row.ticker);
    if (!q) return row;
    const prior = q.previousClose ?? priorCloseFromRow(row);
    const pct = equityLiveChangePct(q.price, prior);
    return {
      ...row,
      price: q.price,
      change1D: pct ?? row.change1D,
    };
  });
}
