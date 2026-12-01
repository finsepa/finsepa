import {
  resolveStockDataTicker,
  stockFeelTestApproach,
} from "@/lib/market/stock-feel-test-aliases";

/**
 * Stocks that use Massive (ex-Polygon) for live header / live-price tip.
 * Prefer feel-test aliases (`TSLA_MASSIVE`) for side-by-side compares.
 * Env: `MASSIVE_LIVE_STOCKS=TSLA,AAPL` — empty string disables.
 * Or set `LIVE_TIP_PROVIDER=massive` with `YAHOO_LIVE_STOCKS=*` (shared tip cache;
 * 1D bars stay Yahoo via getLiveEquityTip / getLiveEquity1dBars).
 * Default allowlist is empty — plain TSLA uses the normal WS path.
 */
export const MASSIVE_LIVE_STOCK_DEFAULT_TICKERS: readonly string[] = [];

function parseTickerList(raw: string | undefined): string[] {
  if (!raw?.trim()) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const part of raw.split(",")) {
    const sym = part.trim().toUpperCase();
    if (!sym || seen.has(sym)) continue;
    seen.add(sym);
    out.push(sym);
  }
  return out;
}

/** `MASSIVE_LIVE_STOCKS=TSLA,AAPL` — empty string disables. */
export function massiveLiveStockTickers(): readonly string[] {
  if (process.env.MASSIVE_LIVE_STOCKS === "") return [];
  const fromEnv = parseTickerList(process.env.MASSIVE_LIVE_STOCKS);
  if (fromEnv.length) return fromEnv;
  return [...MASSIVE_LIVE_STOCK_DEFAULT_TICKERS];
}

export function usesMassiveLiveStockSpot(ticker: string): boolean {
  if (stockFeelTestApproach(ticker) === "massive") return true;
  if (stockFeelTestApproach(ticker) != null) return false;
  const sym = resolveStockDataTicker(ticker);
  if (!sym) return false;
  return massiveLiveStockTickers().includes(sym);
}
