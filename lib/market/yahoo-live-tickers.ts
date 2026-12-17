import { allowsEquityProviderRouting } from "@/lib/market/instrument-identity";
import {
  resolveStockDataTicker,
  stockFeelTestApproach,
} from "@/lib/market/stock-feel-test-aliases";
import { YAHOO_LIVE_STOCK_DEFAULT_TICKERS } from "@/lib/market/yahoo-live-top-stocks";

/**
 * Stocks that use Yahoo chart last price for live header / 1D tip
 * (same public endpoints yfinance wraps — Node HTTP, no Python).
 *
 * Prefer feel-test route aliases (`TSLA_YAHOO`) over env for side-by-side compares.
 * Env: `YAHOO_LIVE_STOCKS=JPM,AAPL` or `YAHOO_LIVE_STOCKS=*` for all US stock/ETF asset pages.
 * Empty string disables env allowlist (no defaults).
 * Default when unset: top-50 mega-caps + SPY/QQQ ({@link YAHOO_LIVE_STOCK_DEFAULT_TICKERS}).
 */
export { YAHOO_LIVE_STOCK_DEFAULT_TICKERS };

function parseTickerList(raw: string | undefined): string[] {
  if (raw == null) return [];
  if (!raw.trim()) return [];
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

export function yahooLiveStockTickers(): readonly string[] {
  // Explicit empty disables (no default list).
  if (process.env.YAHOO_LIVE_STOCKS === "") return [];
  if (process.env.YAHOO_LIVE_STOCKS != null) {
    const fromEnv = parseTickerList(process.env.YAHOO_LIVE_STOCKS);
    if (fromEnv.length) return fromEnv;
  }
  return [...YAHOO_LIVE_STOCK_DEFAULT_TICKERS];
}

/** `YAHOO_LIVE_STOCKS=*` — every stock/ETF asset page uses Yahoo tip + multi-session 1D. */
export function yahooLiveStocksWildcardEnabled(): boolean {
  return yahooLiveStockTickers().includes("*");
}

export function usesYahooLiveStockSpot(ticker: string): boolean {
  if (stockFeelTestApproach(ticker) === "yahoo") {
    return allowsEquityProviderRouting(ticker, { assetClass: "equity" });
  }
  if (stockFeelTestApproach(ticker) != null) return false;
  if (yahooLiveStocksWildcardEnabled()) {
    const sym = resolveStockDataTicker(ticker);
    // Indices use YAHOO_LIVE_INDICES / wildcard indices helper — not this stock gate.
    if (!sym || /\.INDX$/i.test(sym)) return false;
    return allowsEquityProviderRouting(sym);
  }
  const sym = resolveStockDataTicker(ticker);
  if (!sym || !allowsEquityProviderRouting(sym)) return false;
  return yahooLiveStockTickers().includes(sym);
}
