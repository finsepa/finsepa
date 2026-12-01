import { resolveStockDataTicker, stockFeelTestLabel } from "@/lib/market/stock-feel-test-aliases";
import { companyLogoUrlForTicker } from "@/lib/screener/company-logo-url";
import { resolveEquityLogoUrlFromTicker } from "@/lib/screener/resolve-equity-logo-url";
import { TOP10_META, type Top10Ticker } from "@/lib/screener/top10-config";

export type StockDetailMeta = {
  ticker: string;
  name: string;
  logoUrl: string | null;
  /** Present on feel-test aliases (`TSLA_YAHOO`) for a small header hint. */
  feelTestLabel?: string | null;
};

function isTop10Ticker(t: string): t is Top10Ticker {
  return Object.prototype.hasOwnProperty.call(TOP10_META, t);
}

export function getStockDetailMetaFromTicker(ticker: string): StockDetailMeta {
  const route = ticker.trim().toUpperCase();
  const sym = resolveStockDataTicker(route);
  const feel = stockFeelTestLabel(route);
  if (isTop10Ticker(sym)) {
    const meta = TOP10_META[sym];
    return {
      ticker: sym,
      name: meta.name,
      logoUrl: companyLogoUrlForTicker(sym, meta.domain),
      feelTestLabel: feel,
    };
  }
  const resolved = sym ? resolveEquityLogoUrlFromTicker(sym).trim() : "";
  return {
    ticker: sym || "?",
    name: sym || "Unknown",
    logoUrl: resolved || null,
    feelTestLabel: feel,
  };
}

