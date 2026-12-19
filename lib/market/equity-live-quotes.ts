import "server-only";

import { getLiveEquityTip, resolveLiveTipProvider } from "@/lib/market/live-equity-tip-provider";
import type { EquityLiveQuote } from "@/lib/market/equity-live-quotes-shared";
import {
  equityLiveQuoteBatchSymbols,
  type EquityLiveQuoteBatchOptions,
} from "@/lib/market/equity-live-quotes-batch";
import {
  coalesceInFlight,
  publicMarketCoalesceKey,
} from "@/lib/market/in-flight-coalesce";
import { isTiingoUpstreamEnabled } from "@/lib/market/provider-runtime-controls";
import { fetchTiingoSnapshotQuotes } from "@/lib/market/tiingo-http";
import { tiingoMetricsRecordKillSwitchSkip } from "@/lib/market/tiingo-metrics";
import { logTiingoHttpEvent } from "@/lib/market/tiingo-structured-log";
import { usesYahooLiveIndexSpot } from "@/lib/market/yahoo-live-indices";

export {
  EQUITY_LIVE_QUOTE_MAX_BATCH,
  equityLiveQuoteBatchSymbols,
  equityLiveQuoteHubSlotCount,
  equityLiveQuoteMaxExtrasSlots,
  parseEquityLiveQuoteSymbolsParam,
} from "@/lib/market/equity-live-quotes-batch";

/**
 * Shared tip quotes for screener/mobile.
 * When `LIVE_TIP_PROVIDER=tiingo`, uses one Tiingo 24x5 batch (≤80) and fills the tip cache.
 * Allowlisted cash indices ({@link usesYahooLiveIndexSpot}) still tip via Yahoo — Tiingo has no `.INDX`.
 * Otherwise keeps per-symbol tip providers (Yahoo/Massive) with sharedLiveCache.
 */
export async function getEquityLiveQuotesBatch(
  extraSymbols?: readonly string[],
  opts?: EquityLiveQuoteBatchOptions,
): Promise<{
  quotes: Record<string, EquityLiveQuote>;
  asOfSec: number;
}> {
  const symbols = equityLiveQuoteBatchSymbols(extraSymbols, opts);
  const provider = resolveLiveTipProvider();
  const coalesceKey = publicMarketCoalesceKey({
    kind: "equity_live_quotes_batch",
    provider,
    channel: "regular_live",
    params: `${opts?.includeIndexHubs === false ? "hubs0" : "hubs1"}:${symbols.join(",")}`,
  });

  return coalesceInFlight(coalesceKey, async () => {
    const quotes: Record<string, EquityLiveQuote> = {};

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
            ...(tip.quotedAtInferred ? { quotedAtInferred: true as const } : {}),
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
          ...(q.quotedAtInferred ? { quotedAtInferred: true as const } : {}),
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
  });
}
