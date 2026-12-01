import "server-only";

import { fetchBinanceUsdtLastPrice, usesBinanceHeaderSpot } from "@/lib/market/binance-crypto-ticker";
import {
  eodhdSymbolsForMeta,
  fetchCryptoRealtimePrimaryFirst,
  pickCryptoRealtimePayload,
} from "@/lib/market/crypto-meta";
import { resolveCryptoMetaForProvider } from "@/lib/market/crypto-meta-resolver";
import { getCryptoPerformance } from "@/lib/market/crypto-performance";
import { fetchCryptoMinuteBarsFromDb, fetchLatestCryptoMinuteBarFromDb } from "@/lib/market/crypto-session-minute-bar-store";
import { cryptoMinuteBarsHavePriceVariation } from "@/lib/market/crypto-ws-minute-bar-quality";
import { fetchEodhdIntraday } from "@/lib/market/eodhd-intraday";
import { fetchEodhdRealtimeSymbolsRaw } from "@/lib/market/eodhd-realtime";
import { fetchKrakenUsdLastPrice, usesKrakenHeaderSpot } from "@/lib/market/kraken-crypto-ticker";
import { fetchOkxUsdtLastPrice, usesOkxHeaderSpot } from "@/lib/market/okx-crypto-ticker";
import { fetchYahooChartLastQuote } from "@/lib/market/yahoo-chart-quote";
import {
  usesYahooFeelTestCrypto,
  yahooSymbolForCryptoBase,
} from "@/lib/market/yahoo-feel-test";

export type CryptoLiveSpotSource =
  | "yahoo"
  | "binance"
  | "kraken"
  | "okx"
  | "ws"
  | "realtime"
  | "intraday"
  | "performance";

export type CryptoLiveSpot = {
  price: number;
  /** Data timestamp of the quote (UNIX seconds) — not the render/response time. */
  quotedAtSec: number;
  source: CryptoLiveSpotSource;
};

/** WS bar is only trusted as "live" if its minute bucket is at most this old. */
const WS_FRESHNESS_SEC = 5 * 60;
/** Lookback used to reject heartbeat-frozen WS closes (same price every minute). */
const WS_VARIATION_LOOKBACK_SEC = 60 * 60;

function isPositive(n: unknown): n is number {
  return typeof n === "number" && Number.isFinite(n) && n > 0;
}

/**
 * Freshest spot USD for a **live 24/7 crypto** header (BTC).
 *
 * Source priority (freshest first): Binance / Kraken / OKX last (header allowlists, CMC-style) →
 * live WS minute close → EODHD realtime → latest intraday bar → daily-close performance (last
 * resort). Returns the data timestamp so the header can show when the quote is from, instead of the
 * current render time.
 *
 * Distinct from {@link import("@/lib/market/crypto-live-price").getCryptoLiveSpotPriceUsd}, which
 * intentionally prefers the daily close so portfolio prices match asset pages — that ordering freezes
 * the header intraday, which is wrong for an always-open asset.
 */
export async function getCryptoLiveSpotForHeader(routeSymbol: string): Promise<CryptoLiveSpot | null> {
  const trimmed = routeSymbol.trim();
  const nowSec = Math.floor(Date.now() / 1000);

  // 0a) Weekend feel-test: Yahoo chart last (BTC) before Binance so we can judge Yahoo “live”.
  if (usesYahooFeelTestCrypto(trimmed)) {
    const ySym = yahooSymbolForCryptoBase(trimmed);
    if (ySym) {
      const yq = await fetchYahooChartLastQuote(ySym);
      if (yq) {
        return { price: yq.price, quotedAtSec: yq.quotedAtSec, source: "yahoo" };
      }
    }
  }

  // 0) Free exchange last — header only (chart/sparkline stays on 1m WS bars).
  if (usesBinanceHeaderSpot(trimmed)) {
    const bn = await fetchBinanceUsdtLastPrice(trimmed);
    if (bn) return { price: bn.price, quotedAtSec: bn.quotedAtSec, source: "binance" };
  }
  if (usesKrakenHeaderSpot(trimmed)) {
    const kr = await fetchKrakenUsdLastPrice(trimmed);
    if (kr) return { price: kr.price, quotedAtSec: kr.quotedAtSec, source: "kraken" };
  }
  if (usesOkxHeaderSpot(trimmed)) {
    const ox = await fetchOkxUsdtLastPrice(trimmed);
    if (ox) return { price: ox.price, quotedAtSec: ox.quotedAtSec, source: "okx" };
  }

  // 1) Live WS minute close (Supabase) — freshest when the ingest worker is up and prices move.
  const wsBar = await fetchLatestCryptoMinuteBarFromDb(trimmed);
  if (wsBar && isPositive(wsBar.close) && wsBar.bucket_unix >= nowSec - WS_FRESHNESS_SEC) {
    const recentWs = await fetchCryptoMinuteBarsFromDb(trimmed, nowSec - WS_VARIATION_LOOKBACK_SEC);
    // Fewer than 2 bars: accept the tip (startup). Flat hour of heartbeats: fall through.
    if (recentWs.length < 2 || cryptoMinuteBarsHavePriceVariation(recentWs)) {
      return { price: wsBar.close, quotedAtSec: wsBar.bucket_unix, source: "ws" };
    }
  }

  const meta = await resolveCryptoMetaForProvider(trimmed);

  // 2) EODHD realtime quote.
  if (meta) {
    const map = await fetchCryptoRealtimePrimaryFirst([meta], fetchEodhdRealtimeSymbolsRaw);
    const rt = pickCryptoRealtimePayload(map, meta);
    if (rt && isPositive(rt.close)) {
      const ts = typeof rt.timestamp === "number" && Number.isFinite(rt.timestamp)
        ? (rt.timestamp > 1e12 ? Math.floor(rt.timestamp / 1000) : Math.floor(rt.timestamp))
        : nowSec;
      return { price: rt.close, quotedAtSec: ts, source: "realtime" };
    }
  }

  // 3) Latest intraday bar (1m, then 5m) over the last 24h.
  if (meta) {
    const from = nowSec - 24 * 60 * 60;
    for (const interval of ["1m", "5m"] as const) {
      for (const pair of eodhdSymbolsForMeta(meta)) {
        const bars = await fetchEodhdIntraday(pair, from, nowSec, interval);
        const last = bars?.[bars.length - 1];
        if (last && isPositive(last.close)) {
          return { price: last.close, quotedAtSec: Math.floor(last.timestamp), source: "intraday" };
        }
      }
    }
  }

  // 4) Daily-close performance — last resort (frozen intraday, but better than nothing).
  const perf = await getCryptoPerformance(trimmed);
  if (isPositive(perf.price)) {
    return { price: perf.price, quotedAtSec: nowSec, source: "performance" };
  }

  return null;
}
