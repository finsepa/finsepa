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

export type EquityLiveQuoteBatchOptions = {
  /**
   * When false, skip permanently reserved index hubs (markets chrome inactive).
   * Default true — preserves Markets / index card freshness.
   */
  includeIndexHubs?: boolean;
  /** When false, skip mega-cap allowlist fill after extras. Default true. */
  includeAllowlistFill?: boolean;
};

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

/** Unique index-hub symbols reserved ahead of request extras (before allowlist). */
export function equityLiveQuoteHubSymbols(): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (sym: string) => {
    const s = sym.trim().toUpperCase();
    if (!s || s === "*" || seen.has(s)) return;
    seen.add(s);
    out.push(s);
  };
  for (const row of MARKET_INDICES_TODAY) add(row.eodhdSymbol);
  for (const s of YAHOO_LIVE_CARD_INDICES) add(s);
  if (yahooLiveIndicesWildcardEnabled() || yahooLiveIndexTickers().length) {
    for (const s of yahooLiveIndexTickers()) add(s);
  }
  return out.filter((s) => usesYahooLiveIndexSpot(s) || allowsEquityProviderRouting(s));
}

/** How many hub slots the shared batch reserves when hubs are enabled. */
export function equityLiveQuoteHubSlotCount(): number {
  return equityLiveQuoteHubSymbols().length;
}

/**
 * Max extras the client should send so every selected extra fits after hubs.
 * When hubs are skipped, returns the full batch cap.
 */
export function equityLiveQuoteMaxExtrasSlots(includeIndexHubs = true): number {
  const hubs = includeIndexHubs ? equityLiveQuoteHubSlotCount() : 0;
  return Math.max(0, EQUITY_LIVE_QUOTE_MAX_BATCH - hubs);
}

/**
 * Symbols included in the shared equity tip batch.
 *
 * Priority (Phase 2.5 / 2.6.2): optional index hubs → **request extras** (fair-rotated
 * on the client) → allowlist fill. Cap remains {@link EQUITY_LIVE_QUOTE_MAX_BATCH}.
 */
export function equityLiveQuoteBatchSymbols(
  extraSymbols?: readonly string[],
  opts?: EquityLiveQuoteBatchOptions,
): string[] {
  const includeIndexHubs = opts?.includeIndexHubs !== false;
  const includeAllowlistFill = opts?.includeAllowlistFill !== false;
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (sym: string) => {
    const s = sym.trim().toUpperCase();
    if (!s || s === "*" || seen.has(s)) return;
    seen.add(s);
    out.push(s);
  };

  if (includeIndexHubs) {
    for (const s of equityLiveQuoteHubSymbols()) add(s);
  }

  for (const s of extraSymbols ?? []) add(s);

  if (includeAllowlistFill) {
    if (!yahooLiveStocksWildcardEnabled()) {
      for (const s of yahooLiveStockTickers()) add(s);
    } else {
      for (const s of YAHOO_LIVE_STOCK_DEFAULT_TICKERS) add(s);
    }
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
