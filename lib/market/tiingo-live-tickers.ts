import { allowsEquityProviderRouting } from "@/lib/market/instrument-identity";
import {
  resolveStockDataTicker,
  stockFeelTestApproach,
} from "@/lib/market/stock-feel-test-aliases";

/**
 * Stocks that use Tiingo 24x5 for live tip (+ feel-test 1D bars).
 * Prefer feel-test aliases (`TSLA_TIINGO` / `TSLA_TINGO`).
 * Env: `TIINGO_LIVE_STOCKS=TSLA,AAPL` — empty string disables. Default empty.
 */
export const TIINGO_LIVE_STOCK_DEFAULT_TICKERS: readonly string[] = [];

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

export function tiingoLiveStockTickers(): readonly string[] {
  if (process.env.TIINGO_LIVE_STOCKS === "") return [];
  const fromEnv = parseTickerList(process.env.TIINGO_LIVE_STOCKS);
  if (fromEnv.length) return fromEnv;
  return [...TIINGO_LIVE_STOCK_DEFAULT_TICKERS];
}

export function usesTiingoLiveStockSpot(ticker: string): boolean {
  if (stockFeelTestApproach(ticker) === "tiingo") {
    return allowsEquityProviderRouting(ticker, { assetClass: "equity" });
  }
  if (stockFeelTestApproach(ticker) != null) return false;
  const sym = resolveStockDataTicker(ticker);
  if (!sym || !allowsEquityProviderRouting(sym)) return false;
  return tiingoLiveStockTickers().includes(sym);
}
