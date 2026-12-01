import "server-only";

import {
  getScreenerUsMarketCacheEpoch,
  withScreenerUsMarketCache,
} from "@/lib/screener/screener-us-market-cache";
import type { IndexCardData } from "@/lib/screener/indices-today";
import {
  indexCardsHaveAnyPrice,
  withIndexCardLocalFallbacks,
} from "@/lib/screener/screener-index-card-fallbacks";
import {
  getSimpleIndicesDerived,
  getSimpleMarketDataIndicesTab,
  type SimpleIndicesDerived,
  type SimpleMarketData,
} from "@/lib/market/simple-market-layer";
import { MARKET_SNAPSHOT_KEY } from "@/lib/market/market-snapshot-keys";
import { readMarketSnapshot } from "@/lib/market/market-snapshot-store";
import { rebuildMarketSnapshotBlobSingleFlight } from "@/lib/market/market-snapshot-rebuild";
import { loadPortfolioSymbolEodBars } from "@/lib/portfolio/data/load-portfolio-eod-bars";
import { fetchEodhdIntraday } from "@/lib/market/eodhd-intraday";
import { getLiveEquity1dBars } from "@/lib/market/live-equity-tip-provider";
import { usesYahooLiveIndexSpot } from "@/lib/market/yahoo-live-indices";

const INDEX_CARD_EODHD_SYMBOLS = ["GSPC.INDX", "NDX.INDX", "DJI.INDX", "IWM.US", "VIX.INDX"] as const;

/** Shared-cache Yahoo 1m closes → downsampled sparkline for index cards. */
async function yahooSparklineSeries(eodhdSymbol: string): Promise<number[]> {
  if (!usesYahooLiveIndexSpot(eodhdSymbol)) return [];
  const bars = await getLiveEquity1dBars(eodhdSymbol);
  if (bars.length < 2) return [];
  const nowSec = Math.floor(Date.now() / 1000);
  const dayStart = nowSec - 20 * 3600;
  const closes = bars
    .filter((b) => b.time >= dayStart && b.time <= nowSec)
    .map((b) => b.value)
    .filter((v) => Number.isFinite(v) && v > 0);
  return sample(closes);
}

function indexCardSymbolsHaveDerivedSparklines(indicesDerived: SimpleIndicesDerived): boolean {
  return INDEX_CARD_EODHD_SYMBOLS.every((sym) => (indicesDerived[sym]?.last5DailyCloses?.length ?? 0) >= 2);
}

function toUtcDateStr(d: Date): string {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())).toISOString().slice(0, 10);
}

function sample(series: number[], targetPoints = 18): number[] {
  if (series.length <= targetPoints) return series;
  const out: number[] = [];
  const lastIdx = series.length - 1;
  const step = lastIdx / (targetPoints - 1);
  for (let i = 0; i < targetPoints; i++) {
    const idx = Math.min(lastIdx, Math.max(0, Math.round(i * step)));
    out.push(series[idx]!);
  }
  return out;
}

function alignIntraday(series: number[], prevClose: number | null, lastPrice: number | null): number[] | null {
  if (series.length < 2) return null;
  const out = [...series];
  if (prevClose != null && Number.isFinite(prevClose)) out[0] = prevClose;
  if (lastPrice != null && Number.isFinite(lastPrice)) out[out.length - 1] = lastPrice;
  return out;
}

/** Reject flat series so we fall back to daily / derived closes (intraday can repeat the same close). */
function hasMinVariance(points: number[]): boolean {
  if (points.length < 2) return false;
  const min = Math.min(...points);
  const max = Math.max(...points);
  return max > min;
}

/** Last ~3 weeks of daily closes, downsampled — used when 5m intraday is empty or too sparse (IWM, VIX). */
async function loadDailySparklineFallback(symbol: string): Promise<number[] | null> {
  const now = new Date();
  const toStr = toUtcDateStr(now);
  const from = new Date(now);
  from.setUTCDate(from.getUTCDate() - 21);
  const fromStr = toUtcDateStr(from);
  const daily = await loadPortfolioSymbolEodBars(symbol, fromStr, toStr);
  const closes = daily.map((b) => b.close).filter((v) => Number.isFinite(v));
  if (closes.length < 2) return null;
  return sample(closes, 18);
}

function sparklineIntradayOrDaily(
  intradaySeries: number[],
  dailyFallback: number[] | null,
  prevClose: number | null,
  lastPrice: number | null,
): number[] | null {
  const fromIntraday = alignIntraday(intradaySeries, prevClose, lastPrice);
  if (fromIntraday && hasMinVariance(fromIntraday)) return fromIntraday;
  const fb = dailyFallback && dailyFallback.length >= 2 ? dailyFallback : [];
  const fromDaily = alignIntraday(fb, prevClose, lastPrice);
  if (fromDaily && hasMinVariance(fromDaily)) return fromDaily;
  if (fromIntraday) return fromIntraday;
  return fromDaily;
}

/**
 * Per-ticker sparkline: prefer last 5 daily closes from the same EOD pipeline as the Indices table,
 * then intraday + ~3w daily fallback (each symbol’s own history).
 */
function sparklineForIndexCard(
  eodhdSymbol: string,
  intradaySeries: number[],
  dailyFb: number[] | null,
  indicesDerived: SimpleIndicesDerived,
  indicesQuote: SimpleMarketData["indices"],
  lastFromIntraday: number | null,
): number[] | null {
  const prevClose = indicesQuote[eodhdSymbol]?.previousClose ?? null;
  const lastPrice =
    lastFromIntraday != null && Number.isFinite(lastFromIntraday)
      ? lastFromIntraday
      : indicesQuote[eodhdSymbol]?.price ?? null;

  const closes5 = indicesDerived[eodhdSymbol]?.last5DailyCloses;
  if (closes5 && closes5.length >= 2) {
    const aligned = alignIntraday(closes5, prevClose, lastPrice);
    if (aligned && hasMinVariance(aligned)) return aligned;
  }

  return sparklineIntradayOrDaily(intradaySeries, dailyFb, prevClose, lastPrice);
}

function compute1d(lastPrice: number | null, prevClose: number | null): number | null {
  if (lastPrice == null || prevClose == null) return null;
  if (!Number.isFinite(lastPrice) || !Number.isFinite(prevClose) || prevClose <= 0) return null;
  return ((lastPrice - prevClose) / prevClose) * 100;
}

async function loadSimpleIndexCardsUncached(): Promise<IndexCardData[]> {
  const [data, indicesDerived] = await Promise.all([getSimpleMarketDataIndicesTab(), getSimpleIndicesDerived()]);

  const epoch = getScreenerUsMarketCacheEpoch();
  const now = new Date();
  const toUnix = Math.floor(now.getTime() / 1000);
  const fromUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0);
  const fromUnix = Math.floor(fromUtc / 1000);

  const skipIntraday =
    epoch.mode === "frozen" || indexCardSymbolsHaveDerivedSparklines(indicesDerived);

  // Prefer shared Yahoo 1D bars when YAHOO_LIVE_INDICES / stock `*` is on (same cache as asset pages).
  const [yahooSpx, yahooNdx, yahooDji, yahooRut, yahooVix] = await Promise.all([
    yahooSparklineSeries("GSPC.INDX"),
    yahooSparklineSeries("NDX.INDX"),
    yahooSparklineSeries("DJI.INDX"),
    yahooSparklineSeries("IWM.US"),
    yahooSparklineSeries("VIX.INDX"),
  ]);
  const yahooCovers =
    yahooSpx.length >= 2 &&
    yahooNdx.length >= 2 &&
    yahooDji.length >= 2 &&
    yahooRut.length >= 2 &&
    yahooVix.length >= 2;

  const [spxIntradaySettled, ndxIntradaySettled, djiIntradaySettled, rutIntradaySettled, vixIntradaySettled] =
    skipIntraday || yahooCovers
    ? [
        { status: "fulfilled" as const, value: [] },
        { status: "fulfilled" as const, value: [] },
        { status: "fulfilled" as const, value: [] },
        { status: "fulfilled" as const, value: [] },
        { status: "fulfilled" as const, value: [] },
      ]
    : await Promise.allSettled([
    fetchEodhdIntraday("GSPC.INDX", fromUnix, toUnix, "5m"),
    fetchEodhdIntraday("NDX.INDX", fromUnix, toUnix, "5m"),
    fetchEodhdIntraday("DJI.INDX", fromUnix, toUnix, "5m"),
    // Russell 2000 proxy: IWM ETF
    fetchEodhdIntraday("IWM.US", fromUnix, toUnix, "5m"),
    fetchEodhdIntraday("VIX.INDX", fromUnix, toUnix, "5m"),
  ]);

  const eodhdSeries = (settled: PromiseSettledResult<{ close: number }[] | null | undefined>) =>
    settled.status === "fulfilled" && settled.value
      ? sample(settled.value.map((b) => b.close).filter((v) => Number.isFinite(v)))
      : [];

  const spxSeries = yahooSpx.length >= 2 ? yahooSpx : eodhdSeries(spxIntradaySettled);
  const ndxSeries = yahooNdx.length >= 2 ? yahooNdx : eodhdSeries(ndxIntradaySettled);
  const djiSeries = yahooDji.length >= 2 ? yahooDji : eodhdSeries(djiIntradaySettled);
  const rutSeries = yahooRut.length >= 2 ? yahooRut : eodhdSeries(rutIntradaySettled);
  const vixSeries = yahooVix.length >= 2 ? yahooVix : eodhdSeries(vixIntradaySettled);

  const hasDerived = (sym: string) => (indicesDerived[sym]?.last5DailyCloses?.length ?? 0) >= 2;
  /** Longer EOD window when the screener-derived 5d strip is missing (still per-ticker). */
  const needSpxDaily = !hasDerived("GSPC.INDX");
  const needNdxDaily = !hasDerived("NDX.INDX");
  const needDjiDaily = !hasDerived("DJI.INDX");
  const needRutDaily = !hasDerived("IWM.US");
  const needVixDaily = !hasDerived("VIX.INDX");
  const [spxDailyFb, ndxDailyFb, djiDailyFb, rutDailyFb, vixDailyFb] = await Promise.all([
    needSpxDaily ? loadDailySparklineFallback("GSPC.INDX") : Promise.resolve(null),
    needNdxDaily ? loadDailySparklineFallback("NDX.INDX") : Promise.resolve(null),
    needDjiDaily ? loadDailySparklineFallback("DJI.INDX") : Promise.resolve(null),
    needRutDaily ? loadDailySparklineFallback("IWM.US") : Promise.resolve(null),
    needVixDaily ? loadDailySparklineFallback("VIX.INDX") : Promise.resolve(null),
  ]);

  const spxLast = spxSeries.length ? spxSeries[spxSeries.length - 1]! : null;
  const ndxLast = ndxSeries.length ? ndxSeries[ndxSeries.length - 1]! : null;
  const djiLast = djiSeries.length ? djiSeries[djiSeries.length - 1]! : null;
  const rutLast = rutSeries.length ? rutSeries[rutSeries.length - 1]! : null;
  const vixLast = vixSeries.length ? vixSeries[vixSeries.length - 1]! : null;

  const ix = data.indices;
  const frozen = epoch.mode === "frozen";

  /** Last EOD close (+ 1D vs the prior close) when the realtime/frozen quote came back empty. */
  function derivedCloseQuote(eodhdSymbol: string): { price: number | null; changePercent1D: number | null } {
    const closes = (indicesDerived[eodhdSymbol]?.last5DailyCloses ?? []).filter((v) => Number.isFinite(v));
    const last = closes.length ? closes[closes.length - 1]! : null;
    const prev = closes.length >= 2 ? closes[closes.length - 2]! : null;
    return { price: last, changePercent1D: compute1d(last, prev) };
  }

  function indexLiveOrClose(
    eodhdSymbol: string,
    intradayLast: number | null,
  ): { price: number | null; changePercent1D: number | null } {
    const quote = ix[eodhdSymbol];
    const quotePrice = quote?.price != null && Number.isFinite(quote.price) ? quote.price : null;
    const price = frozen
      ? quotePrice
      : intradayLast != null && Number.isFinite(intradayLast)
        ? intradayLast
        : quotePrice;
    if (price == null) return derivedCloseQuote(eodhdSymbol);
    return {
      price,
      changePercent1D:
        quote?.changePercent1D ?? compute1d(price, quote?.previousClose ?? null),
    };
  }

  const spx = indexLiveOrClose("GSPC.INDX", spxLast);
  const ndx = indexLiveOrClose("NDX.INDX", ndxLast);
  const dji = indexLiveOrClose("DJI.INDX", djiLast);
  const rut = indexLiveOrClose("IWM.US", rutLast);
  const vix = indexLiveOrClose("VIX.INDX", vixLast);

  return withIndexCardLocalFallbacks([
    {
      name: "S&P 500",
      price: spx.price,
      changePercent1D: spx.changePercent1D,
      sparklineToday: sparklineForIndexCard(
        "GSPC.INDX",
        spxSeries,
        spxDailyFb,
        indicesDerived,
        ix,
        spxLast,
      ),
    },
    {
      name: "Nasdaq 100",
      price: ndx.price,
      changePercent1D: ndx.changePercent1D,
      sparklineToday: sparklineForIndexCard(
        "NDX.INDX",
        ndxSeries,
        ndxDailyFb,
        indicesDerived,
        ix,
        ndxLast,
      ),
    },
    {
      name: "Dow Jones",
      price: dji.price,
      changePercent1D: dji.changePercent1D,
      sparklineToday: sparklineForIndexCard(
        "DJI.INDX",
        djiSeries,
        djiDailyFb,
        indicesDerived,
        ix,
        djiLast,
      ),
    },
    {
      name: "Russell 2000",
      price: rut.price,
      changePercent1D: rut.changePercent1D,
      sparklineToday: sparklineForIndexCard(
        "IWM.US",
        rutSeries,
        rutDailyFb,
        indicesDerived,
        ix,
        rutLast,
      ),
    },
    {
      name: "VIX",
      price: vix.price,
      changePercent1D: vix.changePercent1D,
      sparklineToday: sparklineForIndexCard(
        "VIX.INDX",
        vixSeries,
        vixDailyFb,
        indicesDerived,
        ix,
        vixLast,
      ),
    },
  ]);
}

export async function getSimpleIndexCards(): Promise<IndexCardData[]> {
  const fromSnapshot = await readMarketSnapshot<IndexCardData[]>(MARKET_SNAPSHOT_KEY.indexCards);
  if (indexCardsHaveAnyPrice(fromSnapshot)) return fromSnapshot!;
  return rebuildMarketSnapshotBlobSingleFlight<IndexCardData[]>({
    key: MARKET_SNAPSHOT_KEY.indexCards,
    tier: "hot",
    loadUncached: () =>
      withScreenerUsMarketCache("simple-index-cards-v11-derived-close", () => loadSimpleIndexCardsUncached()),
    emptyFallback: () => [],
    isUsable: indexCardsHaveAnyPrice,
  });
}

/** Cron ingest — uses tab + derived snapshots when present. */
export async function buildMarketSnapshotIndexCardsForIngest(): Promise<IndexCardData[]> {
  return loadSimpleIndexCardsUncached();
}

