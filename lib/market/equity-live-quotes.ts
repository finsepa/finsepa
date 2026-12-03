import "server-only";

import { MARKET_INDICES_TODAY } from "@/lib/screener/indices-config";
import { getLiveEquityTip, resolveLiveTipProvider } from "@/lib/market/live-equity-tip-provider";
import type { EquityLiveQuote } from "@/lib/market/equity-live-quotes-shared";
import { isTiingoUpstreamEnabled } from "@/lib/market/provider-runtime-controls";
import { fetchTiingoSnapshotQuotes } from "@/lib/market/tiingo-http";
import { tiingoMetricsRecordKillSwitchSkip } from "@/lib/market/tiingo-metrics";
import { logTiingoHttpEvent } from "@/lib/market/tiingo-structured-log";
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

  for (const row of MARKET_INDICES_TODAY) add(row.eodhdSymbol);
  for (const s of YAHOO_LIVE_CARD_INDICES) add(s);

  if (yahooLiveIndicesWildcardEnabled() || yahooLiveIndexTickers().length) {
    for (const s of yahooLiveIndexTickers()) add(s);
  }

  if (!yahooLiveStocksWildcardEnabled()) {
    for (const s of yahooLiveStockTickers()) add(s);
  } else {
    for (const s of YAHOO_LIVE_STOCK_DEFAULT_TICKERS) add(s);
  }

  for (const s of extraSymbols ?? []) add(s);

  return out.slice(0, EQUITY_LIVE_QUOTE_MAX_BATCH);
}

/**
 * Shared tip quotes for screener/mobile.
 * When `LIVE_TIP_PROVIDER=tiingo`, uses one Tiingo 24x5 batch (≤80) and fills the tip cache.
 * Allowlisted cash indices ({@link usesYahooLiveIndexSpot}) still tip via Yahoo — Tiingo has no `.INDX`.
 * Otherwise keeps per-symbol tip providers (Yahoo/Massive) with sharedLiveCache.
 */
export async function getEquityLiveQuotesBatch(extraSymbols?: readonly string[]): Promise<{
  quotes: Record<string, EquityLiveQuote>;
  asOfSec: number;
}> {
  const symbols = equityLiveQuoteBatchSymbols(extraSymbols);
  const quotes: Record<string, EquityLiveQuote> = {};
  const provider = resolveLiveTipProvider();

  const fillFromTip = async (syms: readonly string[]) => {
    await Promise.all(
      syms.map(async (sym) => {
        const tip = await getLiveEquityTip(sym);
        if (!tip) return;
        quotes[sym] = {
          price: tip.price,
          previousClose: tip.previousClose,
          source: tip.source,
          stale: tip.stale,
          quotedAtSec: tip.quotedAtSec,
        };
      }),
    );
  };

  const fillFromTiingoBatch = async (syms: readonly string[]) => {
    if (!(await isTiingoUpstreamEnabled())) {
      tiingoMetricsRecordKillSwitchSkip();
      logTiingoHttpEvent({
        ok: false,
        stale: false,
        fromCache: false,
        status: null,
        bucket: "kill_switch",
        kind: "batch",
        latencyMs: null,
        bytes: null,
        symbol: null,
        tickerCount: syms.length,
        killSwitch: true,
      });
      return;
    }
    const map = await fetchTiingoSnapshotQuotes(syms);
    for (const [sym, q] of map) {
      quotes[sym] = {
        price: q.price,
        previousClose: q.previousClose,
        source: "tiingo",
        stale: q.stale,
        quotedAtSec: q.quotedAtSec,
      };
    }
  };

  if (provider === "tiingo") {
    await fillFromTiingoBatch(symbols);
    // Unmapped cash indices are absent from Tiingo — fill via Yahoo tip path.
    await fillFromTip(symbols.filter((s) => usesYahooLiveIndexSpot(s) && quotes[s] == null));
    return { quotes, asOfSec: Math.floor(Date.now() / 1000) };
  }

  await fillFromTip(symbols);

  // Overnight: Yahoo tip path used to return nothing when session===closed, so Markets
  // kept a stale screener %. Prefer Tiingo cash close + prior for any still-missing symbols.
  const missing = symbols.filter((s) => quotes[s] == null && !usesYahooLiveIndexSpot(s));
  if (missing.length) {
    await fillFromTiingoBatch(missing);
  }

  return { quotes, asOfSec: Math.floor(Date.now() / 1000) };
}

export function parseEquityLiveQuoteSymbolsParam(raw: string | null): string[] {
  return parseSymbolList(raw).slice(0, EQUITY_LIVE_QUOTE_MAX_BATCH);
}
