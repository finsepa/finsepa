import {
  allowsEquityProviderRouting,
  type EquityProviderRoutingOptions,
} from "@/lib/market/instrument-identity";
import { resolveStockDataTicker } from "@/lib/market/stock-feel-test-aliases";

export type { EquityProviderRoutingOptions };

/**
 * Map Finsepa / EODHD equity symbols to Tiingo 24x5 tickers.
 * Tiingo uses dashes for share classes (`BRK-A`).
 *
 * Cash indices (GSPC/NDX/DJI/VIX) are not usable on 24x5 equity intraday —
 * return null so callers keep EODHD/snapshot / Yahoo index paths.
 *
 * Crypto-catalog bare tickers (`BTC`, `ETH`, …) return null unless
 * `opts.assetClass` is explicitly `"equity"` or `"etf"` (collision-safe).
 * Prefer {@link tiingoSymbolForEquityRoute} on stock/ETF API routes.
 */
export function tiingoSymbolForEquity(
  finsepaSymbol: string,
  opts?: EquityProviderRoutingOptions,
): string | null {
  if (!allowsEquityProviderRouting(finsepaSymbol, opts)) return null;

  let s = resolveStockDataTicker(finsepaSymbol).trim().toUpperCase();
  if (!s) return null;

  // Unsupported cash index keys on Tiingo 24x5 (empty/null quotes in probes).
  if (
    s === "GSPC.INDX" ||
    s === "NDX.INDX" ||
    s === "DJI.INDX" ||
    s === "VIX.INDX" ||
    s === "^GSPC" ||
    s === "^NDX" ||
    s === "^DJI" ||
    s === "^VIX"
  ) {
    return null;
  }

  if (/\.INDX$/i.test(s)) return null;
  if (/\.CC$/i.test(s) || /\.FOREX$/i.test(s)) return null;
  if (s.endsWith(".US")) s = s.slice(0, -3);
  s = s.replace(/\./g, "-");
  if (!/^[A-Z][A-Z0-9-]*$/.test(s)) return null;
  return s;
}

/**
 * Stock / ETF route helper — explicit equity class so catalog collisions
 * (`BTC` equity vs Bitcoin) can still map when the caller is on an equity path.
 */
export function tiingoSymbolForEquityRoute(finsepaSymbol: string): string | null {
  return tiingoSymbolForEquity(finsepaSymbol, { assetClass: "equity" });
}
