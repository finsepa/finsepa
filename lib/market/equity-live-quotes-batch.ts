/**
 * Shared equity tip batch membership (client-safe).
 * Cap + priority order used by GET /api/equities/live-quotes.
 */

import { MARKET_INDICES_TODAY } from "@/lib/screener/indices-config";
import { allowsEquityProviderRouting } from "@/lib/market/instrument-identity";
import {
  usesYahooLiveIndexSpot,
  yahooLiveIndicesWildcardEnabled,
  yahooLiveIndexTickers,
} from "@/lib/market/yahoo-live-indices";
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
 * Symbols included in the shared equity tip batch.
 *
 * Priority (Phase 2.5): small index hubs → **request extras** (active asset, portfolio,
 * visible watchlist) → allowlist fill. Prevents mega-cap allowlist from starving
 * visible holdings beyond the 80 cap.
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

  // Compact index hubs first (markets chrome).
  for (const row of MARKET_INDICES_TODAY) add(row.eodhdSymbol);
  for (const s of YAHOO_LIVE_CARD_INDICES) add(s);
  if (yahooLiveIndicesWildcardEnabled() || yahooLiveIndexTickers().length) {
    for (const s of yahooLiveIndexTickers()) add(s);
  }

  // Visible / active consumers before the large stock allowlist.
  for (const s of extraSymbols ?? []) add(s);

  if (!yahooLiveStocksWildcardEnabled()) {
    for (const s of yahooLiveStockTickers()) add(s);
  } else {
    for (const s of YAHOO_LIVE_STOCK_DEFAULT_TICKERS) add(s);
  }

  // Drop crypto-catalog / forex / ambiguous bare tickers — never batch them as US equities.
  return out
    .filter((s) => usesYahooLiveIndexSpot(s) || allowsEquityProviderRouting(s))
    .slice(0, EQUITY_LIVE_QUOTE_MAX_BATCH);
}

/**
 * Parse client `?symbols=` extras. Allow more than the batch cap so
 * {@link equityLiveQuoteBatchSymbols} can apply hub → extras → allowlist priority
 * before the final 80 cut (avoids alphabetical pre-truncation starving holdings).
 */
export const EQUITY_LIVE_QUOTE_EXTRAS_PARSE_MAX = 200;

export function parseEquityLiveQuoteSymbolsParam(raw: string | null): string[] {
  return parseSymbolList(raw).slice(0, EQUITY_LIVE_QUOTE_EXTRAS_PARSE_MAX);
}
