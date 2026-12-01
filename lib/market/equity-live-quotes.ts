import "server-only";

import { MARKET_INDICES_TODAY } from "@/lib/screener/indices-config";
import { getLiveEquityTip } from "@/lib/market/live-equity-tip-provider";
import type { EquityLiveQuote } from "@/lib/market/equity-live-quotes-shared";
import { yahooLiveIndicesWildcardEnabled, yahooLiveIndexTickers } from "@/lib/market/yahoo-live-indices";
import {
  yahooLiveStocksWildcardEnabled,
  yahooLiveStockTickers,
} from "@/lib/market/yahoo-live-tickers";
import {
  YAHOO_LIVE_CARD_INDICES,
  YAHOO_LIVE_STOCK_DEFAULT_TICKERS,
} from "@/lib/market/yahoo-live-top-stocks";

/** Cap tip-batch size — visible screener rows + hubs, not full universe fan-out. */
export const EQUITY_LIVE_QUOTE_MAX_BATCH = 80;

function parseSymbolList(raw: string | null | undefined): string[] {
  if (!raw?.trim()) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const part of raw.split(",")) {
    const s = part.trim().toUpperCase();
    if (!s || s === "*" || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out;
}

/**
 * Symbols included in the shared equity tip batch (index cards + allowlist / visible extras).
 */
export function equityLiveQuoteBatchSymbols(extraSymbols?: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (sym: string) => {
    const s = sym.trim().toUpperCase();
    if (!s || s === "*" || seen.has(s)) return;
    seen.add(s);
    out.push(s);
  };

  // Always seed the four equity index cards (+ VIX on the strip when present).
  for (const row of MARKET_INDICES_TODAY) add(row.eodhdSymbol);
  for (const s of YAHOO_LIVE_CARD_INDICES) add(s);

  if (yahooLiveIndicesWildcardEnabled() || yahooLiveIndexTickers().length) {
    for (const s of yahooLiveIndexTickers()) add(s);
  }

  if (!yahooLiveStocksWildcardEnabled()) {
    for (const s of yahooLiveStockTickers()) add(s);
  } else {
    // Asset pages are wildcard; tip-batch still starts from mega-caps + SPY/QQQ.
    for (const s of YAHOO_LIVE_STOCK_DEFAULT_TICKERS) add(s);
  }

  for (const s of extraSymbols ?? []) add(s);

  return out.slice(0, EQUITY_LIVE_QUOTE_MAX_BATCH);
}

/**
 * Shared tip quotes for screener/mobile — one Yahoo/Massive pass per symbol per tip TTL.
 * `extraSymbols` = currently visible screener rows (capped with the default set).
 */
export async function getEquityLiveQuotesBatch(extraSymbols?: readonly string[]): Promise<{
  quotes: Record<string, EquityLiveQuote>;
  asOfSec: number;
}> {
  const symbols = equityLiveQuoteBatchSymbols(extraSymbols);
  const quotes: Record<string, EquityLiveQuote> = {};
  await Promise.all(
    symbols.map(async (sym) => {
      const tip = await getLiveEquityTip(sym);
      if (!tip) return;
      quotes[sym] = {
        price: tip.price,
        previousClose: tip.previousClose,
        source: tip.source,
      };
    }),
  );
  return { quotes, asOfSec: Math.floor(Date.now() / 1000) };
}

export function parseEquityLiveQuoteSymbolsParam(raw: string | null): string[] {
  return parseSymbolList(raw).slice(0, EQUITY_LIVE_QUOTE_MAX_BATCH);
}
