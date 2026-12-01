import { resolveStockDataTicker } from "@/lib/market/stock-feel-test-aliases";

/**
 * Map Finsepa / EODHD equity symbols to Tiingo 24x5 tickers.
 * Tiingo uses dashes for share classes (`BRK-A`).
 *
 * Cash indices (GSPC/NDX/DJI/VIX) are not usable on 24x5 equity intraday in our probes —
 * return null so callers keep EODHD/snapshot paths. ETF proxies (SPY/QQQ/DIA/IWM) map normally.
 */
export function tiingoSymbolForEquity(finsepaSymbol: string): string | null {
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
  if (s.endsWith(".US")) s = s.slice(0, -3);
  s = s.replace(/\./g, "-");
  if (!/^[A-Z][A-Z0-9-]*$/.test(s)) return null;
  return s;
}
