import "server-only";

import {
  REVALIDATE_STOCK_1D_LIVE_CHART,
  REVALIDATE_STOCK_1D_LIVE_SPOT,
} from "@/lib/data/cache-policy";
import { sharedLiveCacheGet } from "@/lib/market/live-equity-shared-cache";
import { fetchMassiveUsStockLiveQuote } from "@/lib/market/massive-us-stock-snapshot";
import {
  isTiingoUpstreamEnabled,
  isYahooUpstreamEnabled,
} from "@/lib/market/provider-runtime-controls";
import { indexDisablesUsSessionFilters } from "@/lib/market/index-page-shared";
import { resolveStockDataTicker, stockFeelTestApproach } from "@/lib/market/stock-feel-test-aliases";
import {
  resolveLiveTipProvider,
  type LiveTipProvider,
} from "@/lib/market/live-tip-provider";
import {
  allowsEquityProviderRouting,
  equityProviderCacheSegment,
  type EquityProviderRoutingOptions,
} from "@/lib/market/instrument-identity";
import { tiingoSymbolForEquity } from "@/lib/market/tiingo-equity-symbol";
import { fetchTiingo1mBars } from "@/lib/market/tiingo-http";
import { fetchTiingoUsStockLiveQuote } from "@/lib/market/tiingo-us-stock-snapshot";
import { tiingoMetricsRecordKillSwitchSkip } from "@/lib/market/tiingo-metrics";
import { logTiingoHttpEvent } from "@/lib/market/tiingo-structured-log";
import { getUsEquityMarketSession } from "@/lib/market/us-equity-market-session";
import { usesYahooLiveIndexSpot } from "@/lib/market/yahoo-live-indices";
import { yahooSymbolForEquity } from "@/lib/market/yahoo-equity-symbol";
import {
  fetchYahooChartExtendedHoursQuote,
  fetchYahooChartLastQuote,
  type YahooChartExtendedHoursQuote,
  type YahooChartLastQuote,
} from "@/lib/market/yahoo-chart-quote";
import { fetchYahooChartHttp } from "@/lib/market/yahoo-http";
import {
  yahooMetricsRecordKillSwitchSkip,
  yahooMetricsRecordMassiveTip,
  yahooMetricsRecordSkippedClosedSession,
  yahooMetricsRecordYahooAfterMassive,
} from "@/lib/market/yahoo-metrics";
import { logYahooHttpEvent } from "@/lib/market/yahoo-structured-log";

export type { LiveTipProvider };
export { resolveLiveTipProvider };

export type LiveEquityTip = {
  price: number;
  /** Prefer not to trust for % — callers should overlay EODHD / official close. */
  previousClose: number | null;
  quotedAtSec: number;
  /** True when the upstream row had no usable event time and `quotedAtSec` is fetch time. */
  quotedAtInferred?: true;
  source: "yahoo" | "massive" | "tiingo";
  /** Last-good / circuit fallback — not a fresh upstream print. */
  stale: boolean;
};

export type LiveEquity1dBar = { time: number; value: number };

const TIP_TTL_MS = REVALIDATE_STOCK_1D_LIVE_SPOT * 1000;
const BARS_TTL_MS = REVALIDATE_STOCK_1D_LIVE_CHART * 1000;

function positive(n: unknown): number | null {
  const v = typeof n === "string" || typeof n === "number" ? Number(n) : NaN;
  return Number.isFinite(v) && v > 0 ? v : null;
}

type YahooBarsJson = {
  chart?: {
    result?: Array<{
      timestamp?: number[];
      indicators?: { quote?: Array<{ close?: Array<number | null> }> };
    }>;
  };
};

async function assertYahooUpstreamOrSkip(symbol: string, range: "1d" | "5d"): Promise<boolean> {
  const ok = await isYahooUpstreamEnabled();
  if (ok) return true;
  yahooMetricsRecordKillSwitchSkip();
  logYahooHttpEvent({
    ok: false,
    stale: false,
    fromCache: false,
    status: null,
    bucket: "kill_switch",
    range,
    latencyMs: null,
    symbol,
    killSwitch: true,
  });
  return false;
}

async function assertTiingoUpstreamOrSkip(symbol: string): Promise<boolean> {
  const ok = await isTiingoUpstreamEnabled();
  if (ok) return true;
  tiingoMetricsRecordKillSwitchSkip();
  logTiingoHttpEvent({
    ok: false,
    stale: false,
    fromCache: false,
    status: null,
    bucket: "kill_switch",
    kind: "snapshot",
    latencyMs: null,
    bytes: null,
    symbol,
    tickerCount: 1,
    killSwitch: true,
  });
  return false;
}

async function fetchYahoo1mPrePostBarsUncached(yahooSymbol: string): Promise<LiveEquity1dBar[]> {
  if (!(await assertYahooUpstreamOrSkip(yahooSymbol, "5d"))) return [];
  const res = await fetchYahooChartHttp(yahooSymbol, "5d", { timeoutMs: 6_000 });
  if (!res.ok || !res.json) return [];
  const json = res.json as YahooBarsJson;
  const result = json.chart?.result?.[0];
  const ts = result?.timestamp ?? [];
  const closes = result?.indicators?.quote?.[0]?.close ?? [];
  const out: LiveEquity1dBar[] = [];
  for (let i = 0; i < ts.length; i++) {
    const time = typeof ts[i] === "number" ? Math.floor(ts[i]!) : null;
    const value = positive(closes[i]);
    if (time == null || value == null) continue;
    out.push({ time, value });
  }
  return out;
}

/**
 * Live tip for an equity / ETF / allowlisted cash index. Uses shared TTL cache.
 * Outside pre/RTH/AH, returns null (snapshot / EODHD own overnight) unless feel-test
 * or a non-US index (`indexDisablesUsSessionFilters`).
 * When provider is `tiingo`, stocks do **not** fall through to Yahoo — except
 * {@link usesYahooLiveIndexSpot} symbols, which always tip via Yahoo (Tiingo has no `.INDX`).
 *
 * Pass `opts.assetClass: "equity"` only when the caller intentionally wants the equity
 * interpretation of a crypto-catalog ticker (collision). Bare `BTC` / `ETH` without that
 * return null and never hit Tiingo/Yahoo equity tips.
 */
export async function getLiveEquityTip(
  finsepaSymbol: string,
  opts?: EquityProviderRoutingOptions,
): Promise<LiveEquityTip | null> {
  const route = finsepaSymbol.trim().toUpperCase();
  if (!route) return null;
  const dataTicker = resolveStockDataTicker(route);
  const indexYahooAllowlisted =
    usesYahooLiveIndexSpot(dataTicker) || usesYahooLiveIndexSpot(route);
  // Cash `.INDX` has no Tiingo map — force Yahoo. ETF proxies (IWM) stay on tip provider.
  const forceYahooIndex =
    indexYahooAllowlisted && tiingoSymbolForEquity(dataTicker, opts) == null;
  if (!forceYahooIndex && !allowsEquityProviderRouting(route, opts)) {
    return null;
  }
  const provider: LiveTipProvider = forceYahooIndex ? "yahoo" : resolveLiveTipProvider(route);
  const yahooSym = forceYahooIndex || allowsEquityProviderRouting(dataTicker, opts)
    ? yahooSymbolForEquity(dataTicker)
    : null;
  if (!yahooSym && provider === "yahoo") return null;

  const feelTest = stockFeelTestApproach(route) != null;
  const session = getUsEquityMarketSession(new Date());
  // Non-US indices: ignore US session gate. US cash indices: RTH only (no pre/AH tip).
  const nonUsIndex = forceYahooIndex && indexDisablesUsSessionFilters(dataTicker);
  const usCashIndexRthOnly = forceYahooIndex && !nonUsIndex;
  if (!feelTest && usCashIndexRthOnly && session !== "regular") {
    yahooMetricsRecordSkippedClosedSession();
    return null;
  }
  // Stocks/ETFs: allow overnight tips (cash close + prior). Markets was empty on
  // `GET /api/equities/live-quotes` after the close and kept a stale screener %.

  const idSeg =
    equityProviderCacheSegment(route, opts) ??
    (forceYahooIndex ? `index:${dataTicker}` : `deny:${dataTicker}`);
  // v2 — isolate from pre-identity tip cache entries that may have keyed bare crypto as equity.
  const cacheKey = `live-tip|v2|${idSeg}|${provider}|${yahooSym ?? ""}`;
  return sharedLiveCacheGet(
    cacheKey,
    TIP_TTL_MS,
    async () => {
      if (provider === "tiingo") {
        if (!tiingoSymbolForEquity(dataTicker, opts)) return null;
        if (!(await assertTiingoUpstreamOrSkip(dataTicker))) return null;
        const tiingo = await fetchTiingoUsStockLiveQuote(dataTicker, opts);
        if (!tiingo) return null;
        return {
          price: tiingo.price,
          previousClose: tiingo.previousClose,
          quotedAtSec: tiingo.quotedAtSec,
          ...(tiingo.quotedAtInferred ? { quotedAtInferred: true as const } : {}),
          source: "tiingo" as const,
          stale: tiingo.stale,
        };
      }
      if (provider === "massive") {
        const massive = await fetchMassiveUsStockLiveQuote(dataTicker);
        if (massive) {
          yahooMetricsRecordMassiveTip();
          return {
            price: massive.price,
            previousClose: massive.previousClose,
            quotedAtSec: massive.quotedAtSec,
            ...(massive.quotedAtInferred ? { quotedAtInferred: true as const } : {}),
            source: "massive" as const,
            stale: false,
          };
        }
        yahooMetricsRecordYahooAfterMassive();
        // Massive feel/env may fall through to Yahoo for rollback continuity.
      }
      if (!yahooSym) return null;
      if (!(await assertYahooUpstreamOrSkip(yahooSym, "1d"))) return null;
      const yahoo = await fetchYahooChartLastQuote(yahooSym);
      if (!yahoo) return null;
      return {
        price: yahoo.price,
        previousClose: yahoo.previousClose,
        quotedAtSec: yahoo.quotedAtSec,
        ...(yahoo.quotedAtInferred ? { quotedAtInferred: true as const } : {}),
        source: "yahoo" as const,
        stale: yahoo.stale,
      };
    },
    (v) => v != null && Number.isFinite(v.price) && v.price > 0,
  );
}

/** Yahoo extended-hours print (pre/AH header) — shares 1d chart JSON with tip. */
export async function getLiveEquityExtendedHoursQuote(
  finsepaSymbol: string,
  now: Date = new Date(),
  opts?: EquityProviderRoutingOptions,
): Promise<YahooChartExtendedHoursQuote | null> {
  if (!allowsEquityProviderRouting(finsepaSymbol, opts)) return null;
  const dataTicker = resolveStockDataTicker(finsepaSymbol);
  const yahooSym = yahooSymbolForEquity(dataTicker);
  if (!yahooSym) return null;

  const wall = getUsEquityMarketSession(now);
  if (wall !== "pre" && wall !== "post" && wall !== "overnight") {
    if (wall === "closed" && stockFeelTestApproach(finsepaSymbol) == null) {
      yahooMetricsRecordSkippedClosedSession();
      return null;
    }
  }

  const sessionBucket = Math.floor(now.getTime() / 60_000);
  const idSeg = equityProviderCacheSegment(finsepaSymbol, opts) ?? `equity:${dataTicker}`;
  return sharedLiveCacheGet(
    `live-ext|v2|${idSeg}|${yahooSym}|${sessionBucket}`,
    TIP_TTL_MS,
    async () => {
      if (!(await assertYahooUpstreamOrSkip(yahooSym, "1d"))) return null;
      return fetchYahooChartExtendedHoursQuote(yahooSym, now);
    },
    (v) => v != null && Number.isFinite(v.price) && v.price > 0,
  );
}

/**
 * 1m includePrePost bars for multi-session / live 1D — shared ~30s cache.
 * Tiingo provider / feel-test uses Tiingo 1m; allowlisted cash indices stay on Yahoo
 * (Tiingo has no `.INDX` map).
 */
export async function getLiveEquity1dBars(
  finsepaSymbol: string,
  opts?: EquityProviderRoutingOptions,
): Promise<LiveEquity1dBar[]> {
  const route = finsepaSymbol.trim().toUpperCase();
  const dataTicker = resolveStockDataTicker(route);
  const indexYahooAllowlisted =
    usesYahooLiveIndexSpot(dataTicker) || usesYahooLiveIndexSpot(route);
  const forceYahooIndex =
    indexYahooAllowlisted && tiingoSymbolForEquity(dataTicker, opts) == null;
  if (!forceYahooIndex && !allowsEquityProviderRouting(route, opts)) {
    return [];
  }
  const useTiingo =
    !forceYahooIndex &&
    (stockFeelTestApproach(route) === "tiingo" || resolveLiveTipProvider(route) === "tiingo");

  const idSeg =
    equityProviderCacheSegment(route, opts) ??
    (forceYahooIndex ? `index:${dataTicker}` : `deny:${dataTicker}`);

  if (useTiingo) {
    if (!tiingoSymbolForEquity(dataTicker, opts)) return [];
    return sharedLiveCacheGet(
      `live-1d-bars|v2|tiingo|${idSeg}`,
      BARS_TTL_MS,
      async () => {
        if (!(await assertTiingoUpstreamOrSkip(dataTicker))) return [];
        const { bars } = await fetchTiingo1mBars(dataTicker, { rangeDays: 5, assetClass: opts?.assetClass });
        return bars.map((b) => ({ time: b.time, value: b.close }));
      },
      (bars) => Array.isArray(bars) && bars.length > 0,
    );
  }

  const yahooSym = yahooSymbolForEquity(dataTicker);
  if (!yahooSym) return [];
  return sharedLiveCacheGet(
    `live-1d-bars|v2|${idSeg}|${yahooSym}`,
    BARS_TTL_MS,
    () => fetchYahoo1mPrePostBarsUncached(yahooSym),
    (bars) => Array.isArray(bars) && bars.length > 0,
  );
}

/** @internal test helper */
export async function getLiveEquityYahooLastQuoteCached(
  yahooSymbol: string,
): Promise<YahooChartLastQuote | null> {
  return sharedLiveCacheGet(
    `yahoo-last|${yahooSymbol}`,
    TIP_TTL_MS,
    () => fetchYahooChartLastQuote(yahooSymbol),
    (v) => v != null,
  );
}
