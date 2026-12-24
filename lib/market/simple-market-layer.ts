import "server-only";

import { unstable_cache } from "next/cache";

import {
  REVALIDATE_SCREENER_MARKET,
  REVALIDATE_TIER_SCREENER_COMBINED,
  REVALIDATE_TIER_SCREENER_DERIVED,
} from "@/lib/data/cache-policy";
import {
  getScreenerUsMarketCacheEpoch,
  withScreenerUsMarketCache,
} from "@/lib/screener/screener-us-market-cache";
import {
  CRYPTO_SCREENER_ALL,
  CRYPTO_SCREENER_PAGE2,
  CRYPTO_TOP10,
  type CryptoMeta,
  fetchCryptoMarketCapUsdForMeta,
  fetchCryptoRealtimePrimaryFirst,
  fetchEodhdCryptoDailyBarsForMeta,
  pickCryptoRealtimePayload,
} from "@/lib/market/eodhd-crypto";
import { loadEodhdRealtimeQuotes } from "@/lib/market/eodhd-realtime-quotes";
import { fetchEodhdRealtimeSymbolsRaw } from "@/lib/market/eodhd-realtime";
import type { EodhdRealtimePayload } from "@/lib/market/eodhd-realtime";
import { getEodhdApiKey } from "@/lib/env/server";
import { fetchEodhdEodDailyScreener, type EodhdDailyBar } from "@/lib/market/eodhd-eod";
import {
  deriveMetricsFromDailyBars,
  eodFetchWindowUtc,
  CRYPTO_HUB_MIN_FILL_RATIO,
  isUsableCryptoDerivedHub,
} from "@/lib/screener/eod-derived-metrics";
import { getScreenerCompaniesStaticLayer } from "@/lib/screener/screener-companies-layers";
import { pickScreenerPage2Tickers } from "@/lib/screener/pick-screener-page2-tickers";
import {
  SCREENER_EOD_DERIVED_CRYPTO_CONCURRENCY,
  SCREENER_EOD_DERIVED_INDEX_CONCURRENCY,
  SCREENER_EOD_DERIVED_STOCK_CONCURRENCY,
} from "@/lib/screener/screener-scale-config";
import { TOP10_TICKERS, type Top10Ticker } from "@/lib/screener/top10-config";
import { getScreenerEtfsTop, screenerEtfTickers } from "@/lib/screener/screener-etfs-universe";
import { etfsTabCoversUniverse, resolveEtfsDerivedForRequest } from "@/lib/screener/screener-etfs-universe-model";
import { readScreenerEodBarsSnapshotsBatch } from "@/lib/screener/screener-eod-bars-snapshot";
import { SCREENER_INDEX_SYMBOLS } from "@/lib/screener/screener-indices-universe";
import { toEodhdSymbol, toEodhdUsSymbol } from "@/lib/market/eodhd-symbol";
import { runWithConcurrencyLimit } from "@/lib/utils/run-with-concurrency-limit";
import { MARKET_SNAPSHOT_KEY } from "@/lib/market/market-snapshot-keys";
import { readMarketSnapshot, readMarketSnapshotSlow } from "@/lib/market/market-snapshot-store";
import { rebuildMarketSnapshotBlobSingleFlight, readMarketBlobForRebuild } from "@/lib/market/market-snapshot-rebuild";
import { readCryptoDerivedSnapshot, upsertCryptoDerivedSnapshot, isUsableCryptoDerivedSnapshot } from "@/lib/market/crypto-derived-snapshot";
import { readUsQuotesBulkMap, usQuotesBulkKey, usQuotesBulkReadEnabled } from "@/lib/market/us-quotes-bulk";
import { mergeCryptoQuoteMaps } from "@/lib/market/merge-crypto-quotes";
import { resolveCryptoMarketCapUsd } from "@/lib/market/crypto-mcap-fallback";
import {
  mergeWatchlistStockMarketSlice,
  pickScreenerDerivedForTickers,
  sliceSimpleMarketDataForStockTickers,
  stockTickersMissingFromMarketSlice,
  sliceSimpleMarketDataScreenerStocksPage1,
  stockQuoteDatum,
} from "@/lib/market/market-snapshot-slice";

/**
 * EODHD bills per historical EOD symbol; we cannot merge multi-symbol ranges in one HTTP call.
 * Screener stocks: top 10 + every page-2 ticker each get a daily-bars fetch.
 */

export type SimpleMarketDatum = {
  price: number | null;
  previousClose: number | null;
  changePercent1D: number | null;
};

export type SimpleMarketData = {
  stocks: Record<Top10Ticker, SimpleMarketDatum>;
  /**
   * Next screener page: largest US names not on page 1, by cached universe market-cap order.
   * Quotes share the same realtime batch as page 1 (no extra HTTP).
   */
  screenerStocksPage2Tickers: string[];
  /** Uppercase ticker → quote slice for {@link screenerStocksPage2Tickers}. */
  extraScreenerStocks: Record<string, SimpleMarketDatum>;
  /** Screener crypto grid (page 1 + page 2) — keyed by display symbol (e.g. BTC). */
  crypto: Record<string, SimpleMarketDatum>;
  /** Screener + index cards: keyed by full EODHD symbol (e.g. GSPC.INDX). */
  indices: Record<string, SimpleMarketDatum>;
};

export type SimpleScreenerStockDerived = {
  changePercent7D: number | null;
  changePercent1M: number | null;
  changePercentYTD: number | null;
  last5DailyCloses: number[];
};

/** Top-10 curated rows + screener page-2 tickers (same EOD bar batch). */
export type SimpleScreenerDerived = {
  top10: Record<Top10Ticker, SimpleScreenerStockDerived>;
  /** Uppercase ticker → 1M/YTD/spark from daily bars (matches page 1 derivation). */
  page2: Record<string, SimpleScreenerStockDerived>;
};

export type CryptoDerivedSlice = {
  changePercent7D: number | null;
  changePercent1M: number | null;
  changePercentYTD: number | null;
  last5DailyCloses: number[];
  /** From EODHD crypto fundamentals when available (screener M Cap column). */
  marketCapUsd: number | null;
};

export type SimpleCryptoDerived = Record<string, CryptoDerivedSlice>;

export type SimpleIndicesDerived = Record<string, CryptoDerivedSlice>;

export type SimpleEtfsDerived = Record<string, CryptoDerivedSlice>;

function emptyDatum(): SimpleMarketDatum {
  return { price: null, previousClose: null, changePercent1D: null };
}

function emptyStockDerived(): SimpleScreenerStockDerived {
  return { changePercent7D: null, changePercent1M: null, changePercentYTD: null, last5DailyCloses: [] };
}

function emptyCryptoDerived(): CryptoDerivedSlice {
  return {
    changePercent7D: null,
    changePercent1M: null,
    changePercentYTD: null,
    last5DailyCloses: [],
    marketCapUsd: null,
  };
}

function hasPositiveCryptoPrice(d: SimpleMarketDatum | null | undefined): boolean {
  return typeof d?.price === "number" && Number.isFinite(d.price) && d.price > 0;
}

/**
 * Hub `crypto_tab` must have prices for enough of TOP10 — partial null rows
 * (ETH/XRP/BNB empty while BTC present) were treated as valid weekend cache hits.
 */
export function isUsableCryptoTabMarketData(data: SimpleMarketData | null | undefined): boolean {
  if (!data?.crypto) return false;
  let ok = 0;
  for (const m of CRYPTO_TOP10) {
    if (hasPositiveCryptoPrice(data.crypto[m.symbol] ?? data.crypto[m.symbol.toUpperCase()])) ok += 1;
  }
  return ok >= Math.ceil(CRYPTO_TOP10.length * CRYPTO_HUB_MIN_FILL_RATIO);
}

/**
 * Hub `crypto_page2` must cover enough of the current PAGE2 universe — an older
 * ~40-symbol snap must not stick after the curated list grows to ~80.
 */
export function isUsableCryptoPage2MarketData(data: SimpleMarketData | null | undefined): boolean {
  if (!data?.crypto) return false;
  if (CRYPTO_SCREENER_PAGE2.length === 0) return true;
  let ok = 0;
  for (const m of CRYPTO_SCREENER_PAGE2) {
    if (hasPositiveCryptoPrice(data.crypto[m.symbol] ?? data.crypto[m.symbol.toUpperCase()])) ok += 1;
  }
  return ok >= Math.ceil(CRYPTO_SCREENER_PAGE2.length * CRYPTO_HUB_MIN_FILL_RATIO);
}

export { mergeCryptoQuoteMaps };

export function mergeCryptoMarketDataLayers(tab: SimpleMarketData, page2: SimpleMarketData): SimpleMarketData {
  return {
    ...tab,
    crypto: mergeCryptoQuoteMaps(tab.crypto ?? {}, page2.crypto ?? {}),
  };
}

function datumFromEodDailyBars(bars: EodhdDailyBar[]): SimpleMarketDatum {
  if (!bars.length) return emptyDatum();
  const sorted = [...bars].sort((a, b) => a.date.localeCompare(b.date));
  const last = sorted[sorted.length - 1]!;
  const prev = sorted.length >= 2 ? sorted[sorted.length - 2]! : null;
  const price = typeof last.close === "number" && Number.isFinite(last.close) && last.close > 0 ? last.close : null;
  const previousClose =
    prev && typeof prev.close === "number" && Number.isFinite(prev.close) && prev.close > 0 ? prev.close : null;
  const changePercent1D =
    price != null && previousClose != null && previousClose > 0
      ? ((price - previousClose) / previousClose) * 100
      : null;
  return { price, previousClose, changePercent1D };
}

function toDatum(p: EodhdRealtimePayload | undefined): SimpleMarketDatum {
  if (!p) return emptyDatum();
  const asFinite = (v: unknown): number | null => {
    if (typeof v === "number") return Number.isFinite(v) ? v : null;
    if (typeof v === "string") {
      const n = Number(v);
      return Number.isFinite(n) ? n : null;
    }
    return null;
  };

  const priceRaw = asFinite(p.close);
  const price = priceRaw != null && priceRaw > 0 ? priceRaw : null;
  const previousCloseRaw = asFinite(p.previousClose);
  const previousClose = previousCloseRaw != null && previousCloseRaw > 0 ? previousCloseRaw : null;
  // EODHD `change_p` drifts from close/previousClose: after the US close it tracks the after-hours move
  // (GOOGL −0.57% on a −12.6% day) and small-price crypto often reports 0. Derive 1D from the pair when present.
  const changePercent1D =
    price != null && previousClose != null
      ? ((price - previousClose) / previousClose) * 100
      : asFinite(p.change_p);

  return { price, previousClose, changePercent1D };
}

/** When realtime returns NA for a pair, fill price/1D from recent EOD bars (same pairs as derived). */
async function fillMissingCryptoQuotesFromEod(
  crypto: Record<string, SimpleMarketDatum>,
  metas: readonly CryptoMeta[],
): Promise<void> {
  const missing = metas.filter((c) => !hasPositiveCryptoPrice(crypto[c.symbol]));
  if (!missing.length) return;
  const window = eodFetchWindowUtc();
  const barsList = await runWithConcurrencyLimit(missing, SCREENER_EOD_DERIVED_CRYPTO_CONCURRENCY, (c) =>
    fetchEodhdCryptoDailyBarsForMeta(c, window.from, window.to),
  );
  missing.forEach((c, i) => {
    const bars = barsList[i];
    if (!Array.isArray(bars) || !bars.length) return;
    const datum = datumFromEodDailyBars(bars);
    if (hasPositiveCryptoPrice(datum)) crypto[c.symbol] = datum;
  });
}

function buildEmptyMarketData(): SimpleMarketData {
  const stocks = {} as Record<Top10Ticker, SimpleMarketDatum>;
  for (const t of TOP10_TICKERS) stocks[t] = emptyDatum();
  const crypto: Record<string, SimpleMarketDatum> = {};
  for (const c of CRYPTO_SCREENER_ALL) crypto[c.symbol] = emptyDatum();
  const indices: Record<string, SimpleMarketDatum> = {};
  for (const sym of SCREENER_INDEX_SYMBOLS) indices[sym] = emptyDatum();
  return {
    stocks,
    screenerStocksPage2Tickers: [],
    extraScreenerStocks: {},
    crypto,
    indices,
  };
}

function isUsableStocksAllPagesMarketData(d: SimpleMarketData | null | undefined): d is SimpleMarketData {
  return !!d && Object.keys(d.stocks ?? {}).length > 0;
}

/**
 * Visitor path for `stocks_all_pages`: warm/stale snapshot only.
 * Cron owns full rebuilds — a page view must never fan out EODHD for ~500 quotes.
 */
async function readStocksAllPagesSnapshotPreferStale(): Promise<SimpleMarketData> {
  const fromSnapshot = await readMarketSnapshot<SimpleMarketData>(MARKET_SNAPSHOT_KEY.stocksAllPages);
  if (isUsableStocksAllPagesMarketData(fromSnapshot)) return fromSnapshot;

  const stale = await readMarketBlobForRebuild<SimpleMarketData>(MARKET_SNAPSHOT_KEY.stocksAllPages, "hot");
  if (stale && isUsableStocksAllPagesMarketData(stale.payload)) return stale.payload;

  return buildEmptyMarketData();
}

type SimpleMarketBatchOpts = {
  /** When false, TOP10 keys are present but quotes are empty (tab-only loads). */
  includeTop10Stocks: boolean;
  page2Tickers: string[];
  includeCrypto: boolean;
  /** When `includeCrypto`: load quotes for page-1 only, page-2 only, or the full screener grid. */
  cryptoBatch: "top10" | "page2" | "all";
  includeIndices: boolean;
};

function cryptoMetasForBatch(mode: "top10" | "page2" | "all"): CryptoMeta[] {
  if (mode === "top10") return [...CRYPTO_TOP10];
  if (mode === "page2") return [...CRYPTO_SCREENER_PAGE2];
  return [...CRYPTO_SCREENER_ALL];
}

async function loadUsStockDatumsFromEodDaily(
  includeTop10Stocks: boolean,
  page2Tickers: string[],
): Promise<{ stocks: Record<Top10Ticker, SimpleMarketDatum>; extraScreenerStocks: Record<string, SimpleMarketDatum> }> {
  const tickers: string[] = [];
  if (includeTop10Stocks) tickers.push(...TOP10_TICKERS);
  tickers.push(...page2Tickers);
  const barsPerTicker = tickers.length ? await getCachedScreenerEodBarsForTickers(tickers) : [];

  const stocks = {} as Record<Top10Ticker, SimpleMarketDatum>;
  for (const t of TOP10_TICKERS) {
    stocks[t] = emptyDatum();
  }
  if (includeTop10Stocks) {
    TOP10_TICKERS.forEach((t, i) => {
      const raw = barsPerTicker[i];
      stocks[t] = datumFromEodDailyBars(Array.isArray(raw) ? raw : []);
    });
  }

  const extraScreenerStocks: Record<string, SimpleMarketDatum> = {};
  const topLen = includeTop10Stocks ? TOP10_TICKERS.length : 0;
  page2Tickers.forEach((t, i) => {
    const raw = barsPerTicker[topLen + i];
    extraScreenerStocks[t] = datumFromEodDailyBars(Array.isArray(raw) ? raw : []);
  });
  return { stocks, extraScreenerStocks };
}

async function loadIndexDatumsFromEodDaily(): Promise<Record<string, SimpleMarketDatum>> {
  const barsPerSymbol = await getCachedIndexEodBars();
  const indices: Record<string, SimpleMarketDatum> = {};
  SCREENER_INDEX_SYMBOLS.forEach((sym, i) => {
    const raw = barsPerSymbol[i];
    indices[sym] = datumFromEodDailyBars(Array.isArray(raw) ? raw : []);
  });
  return indices;
}

/**
 * Shared index EOD bars — frozen quotes + 1M/YTD derived reuse one fan-out per US session segment
 * (same idea as {@link getCachedScreenerEodBarsForTickers} for equities).
 */
function getCachedIndexEodBars(): Promise<(EodhdDailyBar[] | null)[]> {
  return withScreenerUsMarketCache("screener-index-eod-bars-v1", async () => {
    const window = eodFetchWindowUtc();
    return runWithConcurrencyLimit(
      [...SCREENER_INDEX_SYMBOLS],
      SCREENER_EOD_DERIVED_INDEX_CONCURRENCY,
      (sym) => fetchEodhdEodDailyScreener(sym, window.from, window.to),
    );
  });
}

/** Realtime batch: configurable US top10, page-2 slice, crypto, indices — chunked EODHD requests. */
async function loadSimpleMarketDataBatch(opts: SimpleMarketBatchOpts): Promise<SimpleMarketData> {
  const { page2Tickers, includeCrypto, cryptoBatch, includeIndices, includeTop10Stocks } = opts;
  const key = getEodhdApiKey();
  const empty = buildEmptyMarketData();
  if (!key) return empty;

  const epoch = getScreenerUsMarketCacheEpoch();
  const usStocksNeeded = includeTop10Stocks || page2Tickers.length > 0;

  if (epoch.mode === "frozen" && (usStocksNeeded || includeIndices)) {
    try {
      const [stockQuotes, indexQuotes] = await Promise.all([
        usStocksNeeded ? loadUsStockDatumsFromEodDaily(includeTop10Stocks, page2Tickers) : null,
        includeIndices ? loadIndexDatumsFromEodDaily() : null,
      ]);

      // Only keys for this batch — null stubs for the full universe overwrite sibling hubs on merge.
      const crypto: Record<string, SimpleMarketDatum> = {};
      if (includeCrypto) {
        const cryptoMetas = cryptoMetasForBatch(cryptoBatch);
        // Cron / scripts: use raw multi-fetch (not Next `unstable_cache` per-symbol batching).
        const map = await fetchCryptoRealtimePrimaryFirst(cryptoMetas, fetchEodhdRealtimeSymbolsRaw);
        for (const c of cryptoMetas) {
          crypto[c.symbol] = toDatum(pickCryptoRealtimePayload(map, c));
        }
        await fillMissingCryptoQuotesFromEod(crypto, cryptoMetas);
      }

      const indices: Record<string, SimpleMarketDatum> = {};
      for (const sym of SCREENER_INDEX_SYMBOLS) {
        indices[sym] = indexQuotes?.[sym] ?? emptyDatum();
      }

      return {
        stocks: stockQuotes?.stocks ?? empty.stocks,
        screenerStocksPage2Tickers: page2Tickers,
        extraScreenerStocks: stockQuotes?.extraScreenerStocks ?? {},
        crypto,
        indices,
      };
    } catch {
      return empty;
    }
  }

  try {
    const bulk = usStocksNeeded && usQuotesBulkReadEnabled("batch") ? await readUsQuotesBulkMap() : null;
    const bulkPayload = (t: string): EodhdRealtimePayload | undefined => {
      const q = bulk?.get(usQuotesBulkKey(t));
      if (!q) return undefined;
      return {
        close: q.price,
        previousClose: q.previousClose ?? undefined,
        change_p: q.changePct ?? undefined,
        timestamp: q.tsSec ?? undefined,
      };
    };

    const symbolList: string[] = [];
    if (includeTop10Stocks) {
      symbolList.push(...TOP10_TICKERS.filter((t) => !bulkPayload(t)).map((t) => toEodhdUsSymbol(t)));
    }
    symbolList.push(...page2Tickers.filter((t) => !bulkPayload(t)).map((t) => toEodhdUsSymbol(t)));
    const cryptoMetas = includeCrypto ? cryptoMetasForBatch(cryptoBatch) : [];
    if (includeIndices) {
      symbolList.push(...SCREENER_INDEX_SYMBOLS);
    }

    const [map, cryptoMap] = await Promise.all([
      symbolList.length ? loadEodhdRealtimeQuotes(symbolList) : Promise.resolve(new Map<string, EodhdRealtimePayload>()),
      fetchCryptoRealtimePrimaryFirst(cryptoMetas, fetchEodhdRealtimeSymbolsRaw),
    ]);

    const stocks = {} as Record<Top10Ticker, SimpleMarketDatum>;
    for (const t of TOP10_TICKERS) {
      const sym = toEodhdUsSymbol(t).toUpperCase();
      const payload =
        bulkPayload(t) ??
        map.get(sym) ??
        // Some EODHD realtime responses return `code` without exchange suffix (e.g. `AAPL`).
        map.get(sym.replace(/\.US$/i, "")) ??
        // Others may normalize `.` to `-` differently depending on endpoint.
        map.get(sym.replace(/\.US$/i, "").replace(/\./g, "-"));
      stocks[t] = includeTop10Stocks ? toDatum(payload) : emptyDatum();
    }
    const extraScreenerStocks: Record<string, SimpleMarketDatum> = {};
    for (const t of page2Tickers) {
      const sym = toEodhdUsSymbol(t).toUpperCase();
      const payload =
        bulkPayload(t) ??
        map.get(sym) ??
        map.get(sym.replace(/\.US$/i, "")) ??
        map.get(sym.replace(/\.US$/i, "").replace(/\./g, "-"));
      extraScreenerStocks[t] = toDatum(payload);
    }
    const crypto: Record<string, SimpleMarketDatum> = {};
    if (includeCrypto) {
      for (const c of cryptoMetas) {
        crypto[c.symbol] = toDatum(pickCryptoRealtimePayload(cryptoMap, c));
      }
      await fillMissingCryptoQuotesFromEod(crypto, cryptoMetas);
    }

    const indices: Record<string, SimpleMarketDatum> = {};
    for (const sym of SCREENER_INDEX_SYMBOLS) {
      const k = sym.toUpperCase();
      const payload = map.get(k) ?? map.get(k.split(".")[0] ?? k);
      indices[sym] = includeIndices ? toDatum(payload) : emptyDatum();
    }

    return {
      stocks,
      screenerStocksPage2Tickers: page2Tickers,
      extraScreenerStocks,
      crypto,
      indices,
    };
  } catch {
    return empty;
  }
}

async function loadSimpleMarketDataForPage2Tickers(page2Tickers: string[]): Promise<SimpleMarketData> {
  return loadSimpleMarketDataBatch({
    includeTop10Stocks: true,
    page2Tickers,
    includeCrypto: true,
    cryptoBatch: "all",
    includeIndices: true,
  });
}

async function loadSimpleMarketDataUncached(): Promise<SimpleMarketData> {
  const { universe } = await getScreenerCompaniesStaticLayer();
  const page2Tickers = pickScreenerPage2Tickers(universe);
  return loadSimpleMarketDataForPage2Tickers(page2Tickers);
}

/** Stocks screener only: TOP10 + page-2 quotes — no crypto or index symbols (Gainers/Losers, etc.). */
async function loadSimpleMarketDataScreenerStocksAllPagesUncached(): Promise<SimpleMarketData> {
  const { universe } = await getScreenerCompaniesStaticLayer();
  const page2Tickers = pickScreenerPage2Tickers(universe);
  return loadSimpleMarketDataBatch({
    includeTop10Stocks: true,
    page2Tickers,
    includeCrypto: false,
    cryptoBatch: "all",
    includeIndices: false,
  });
}

/**
 * First-paint screener path: same realtime batch as full data but **without** page-2 stock symbols.
 * Avoids tying the critical path to the full page-2 stock quote batch.
 */
async function loadSimpleMarketDataSlimUncached(): Promise<SimpleMarketData> {
  return loadSimpleMarketDataBatch({
    includeTop10Stocks: true,
    page2Tickers: [],
    includeCrypto: true,
    cryptoBatch: "top10",
    includeIndices: true,
  });
}

/** Crypto tab: crypto quotes only (US stocks + indices empty). */
async function loadSimpleMarketDataCryptoTabUncached(): Promise<SimpleMarketData> {
  return loadSimpleMarketDataBatch({
    includeTop10Stocks: false,
    page2Tickers: [],
    includeCrypto: true,
    cryptoBatch: "top10",
    includeIndices: false,
  });
}

/** Indices tab: benchmark quotes only. */
async function loadSimpleMarketDataIndicesTabUncached(): Promise<SimpleMarketData> {
  return loadSimpleMarketDataBatch({
    includeTop10Stocks: false,
    page2Tickers: [],
    includeCrypto: false,
    cryptoBatch: "all",
    includeIndices: true,
  });
}

/** ETFs tab: live quotes for top ETF tickers only. */
async function loadSimpleMarketDataEtfsTabUncached(): Promise<SimpleMarketData> {
  const metas = await getScreenerEtfsTop();
  const etfTickers = screenerEtfTickers(metas);
  return loadSimpleMarketDataBatch({
    includeTop10Stocks: false,
    page2Tickers: etfTickers,
    includeCrypto: false,
    cryptoBatch: "all",
    includeIndices: false,
  });
}

/**
 * On-demand page-2 slice: quotes for `page2Tickers` only (no TOP10/crypto/indices in the batch).
 * Used by `/api/screener/companies` pagination to avoid the full 30+ symbol quote fan-out.
 */
export async function getSimpleMarketDataForScreenerPage2Slice(page2Tickers: string[]): Promise<SimpleMarketData> {
  const full = await readStocksAllPagesSnapshotPreferStale();
  return sliceSimpleMarketDataForStockTickers(full, page2Tickers);
}

/** Watchlist rail/page: quotes for saved stock tickers only (top-10 batch + page-2 slice). */
export async function getSimpleMarketDataForWatchlistStocks(stockTickers: string[]): Promise<SimpleMarketData> {
  const normalized = [...new Set(stockTickers.map((t) => t.trim().toUpperCase()).filter(Boolean))].sort();
  const fromSnapshot = await readMarketSnapshot<SimpleMarketData>(MARKET_SNAPSHOT_KEY.stocksAllPages);
  if (fromSnapshot && normalized.length) {
    const sliced = sliceSimpleMarketDataForStockTickers(fromSnapshot, normalized);
    let missing = stockTickersMissingFromMarketSlice(sliced, normalized);
    if (!missing.length) return sliced;

    const top10Set = new Set<string>(TOP10_TICKERS);
    if (usQuotesBulkReadEnabled("watchlist")) {
      const bulk = await readUsQuotesBulkMap();
      if (bulk) {
        const stillMissing: string[] = [];
        for (const tk of missing) {
          const q = bulk.get(usQuotesBulkKey(tk));
          if (!q) {
            stillMissing.push(tk);
            continue;
          }
          const datum: SimpleMarketDatum = {
            price: q.price,
            previousClose: q.previousClose,
            changePercent1D: q.changePct,
          };
          if (top10Set.has(tk)) {
            sliced.stocks[tk as Top10Ticker] = datum;
          } else {
            sliced.extraScreenerStocks[tk] = datum;
            sliced.screenerStocksPage2Tickers.push(tk);
          }
        }
        missing = stillMissing;
        if (!missing.length) return sliced;
      }
    }
    const includeTop10Stocks = missing.some((t) => top10Set.has(t));
    const page2Tickers = missing.filter((t) => !top10Set.has(t));
    const tickersKey = missing.join(",");
    const fetched = await withScreenerUsMarketCache(
      "simple-market-data-watchlist-stocks-off-universe-v1",
      () =>
        loadSimpleMarketDataBatch({
          includeTop10Stocks,
          page2Tickers,
          includeCrypto: false,
          cryptoBatch: "all",
          includeIndices: false,
        }),
      [tickersKey],
    );
    return mergeWatchlistStockMarketSlice(sliced, fetched);
  }
  if (!normalized.length) {
    return loadSimpleMarketDataBatch({
      includeTop10Stocks: false,
      page2Tickers: [],
      includeCrypto: false,
      cryptoBatch: "all",
      includeIndices: false,
    });
  }
  const top10Set = new Set<string>(TOP10_TICKERS);
  const includeTop10Stocks = normalized.some((t) => top10Set.has(t));
  const page2Tickers = normalized.filter((t) => !top10Set.has(t));
  const tickersKey = normalized.join(",");
  return withScreenerUsMarketCache(
    "simple-market-data-watchlist-stocks-v2",
    () =>
      loadSimpleMarketDataBatch({
        includeTop10Stocks,
        page2Tickers,
        includeCrypto: false,
        cryptoBatch: "all",
        includeIndices: false,
      }),
    [tickersKey],
  );
}

/** Screener Crypto tab page 2 — quotes for {@link CRYPTO_SCREENER_PAGE2} only (on-demand pagination). */
export async function getSimpleMarketDataCryptoScreenerPage2(): Promise<SimpleMarketData> {
  const snap = await readMarketSnapshot<SimpleMarketData>(MARKET_SNAPSHOT_KEY.cryptoPage2);
  if (snap && isUsableCryptoPage2MarketData(snap)) return snap;
  return rebuildMarketSnapshotBlobSingleFlight<SimpleMarketData>({
    key: MARKET_SNAPSHOT_KEY.cryptoPage2,
    tier: "hot",
    loadUncached: () =>
      loadSimpleMarketDataBatch({
        includeTop10Stocks: false,
        page2Tickers: [],
        includeCrypto: true,
        cryptoBatch: "page2",
        includeIndices: false,
      }),
    emptyFallback: () => buildEmptyMarketData(),
    isUsable: (d) => isUsableCryptoPage2MarketData(d),
  });
}

export const getSimpleMarketData = unstable_cache(loadSimpleMarketDataUncached, ["simple-market-data-v15-stocks500"], {
  /** ~3m batch quote snapshot — scales to many concurrent users under a 4k EODHD/hour budget. */
  revalidate: REVALIDATE_TIER_SCREENER_COMBINED,
});

export async function getSimpleMarketDataSlim(): Promise<SimpleMarketData> {
  return withScreenerUsMarketCache("simple-market-data-v14-slim-session", () => loadSimpleMarketDataSlimUncached());
}

export async function getSimpleMarketDataScreenerStocks(): Promise<SimpleMarketData> {
  const fromSnapshot = await readStocksAllPagesSnapshotPreferStale();
  return sliceSimpleMarketDataScreenerStocksPage1(fromSnapshot);
}

async function getSimpleMarketDataCryptoTabCached(): Promise<SimpleMarketData> {
  return unstable_cache(
    loadSimpleMarketDataCryptoTabUncached,
    ["simple-market-data-v20-crypto-with-stables"],
    { revalidate: REVALIDATE_SCREENER_MARKET },
  )();
}

export async function getSimpleMarketDataCryptoTab(): Promise<SimpleMarketData> {
  const snap = await readMarketSnapshot<SimpleMarketData>(MARKET_SNAPSHOT_KEY.cryptoTab);
  if (snap && isUsableCryptoTabMarketData(snap)) return snap;
  return rebuildMarketSnapshotBlobSingleFlight<SimpleMarketData>({
    key: MARKET_SNAPSHOT_KEY.cryptoTab,
    tier: "hot",
    loadUncached: () => getSimpleMarketDataCryptoTabCached(),
    emptyFallback: () => buildEmptyMarketData(),
    isUsable: (d) => isUsableCryptoTabMarketData(d),
  });
}

/** `indices_tab` must carry at least one real index price — a failed quote batch returns all-null rows. */
export function isUsableIndicesTabMarketData(data: SimpleMarketData | null | undefined): data is SimpleMarketData {
  if (!data?.indices) return false;
  return Object.values(data.indices).some(
    (d) => typeof d?.price === "number" && Number.isFinite(d.price) && d.price > 0,
  );
}

export async function getSimpleMarketDataIndicesTab(): Promise<SimpleMarketData> {
  const snap = await readMarketSnapshot<SimpleMarketData>(MARKET_SNAPSHOT_KEY.indicesTab);
  if (isUsableIndicesTabMarketData(snap)) return snap;
  return rebuildMarketSnapshotBlobSingleFlight<SimpleMarketData>({
    key: MARKET_SNAPSHOT_KEY.indicesTab,
    tier: "hot",
    loadUncached: () =>
      withScreenerUsMarketCache(
        "simple-market-data-v17-indices-tab-session",
        () => loadSimpleMarketDataIndicesTabUncached(),
      ),
    emptyFallback: () => buildEmptyMarketData(),
    isUsable: isUsableIndicesTabMarketData,
  });
}

export async function getSimpleMarketDataEtfsTab(): Promise<SimpleMarketData> {
  const [snap, metas] = await Promise.all([
    readMarketSnapshot<SimpleMarketData>(MARKET_SNAPSHOT_KEY.etfsTab),
    getScreenerEtfsTop(),
  ]);
  const universe = screenerEtfTickers(metas);
  // Hub built for an older universe (e.g. the pre-expansion 20 rows) → one single-flight rebuild.
  if (snap && etfsTabCoversUniverse(snap, universe)) return snap;
  return rebuildMarketSnapshotBlobSingleFlight<SimpleMarketData>({
    key: MARKET_SNAPSHOT_KEY.etfsTab,
    tier: "hot",
    loadUncached: () =>
      withScreenerUsMarketCache(
        "simple-market-data-v3-etfs-tab-session",
        () => loadSimpleMarketDataEtfsTabUncached(),
        [universe.join(",")],
      ),
    emptyFallback: () => snap ?? buildEmptyMarketData(),
    isUsable: (d) => etfsTabCoversUniverse(d, universe),
  });
}

export async function getSimpleMarketDataScreenerStocksAllPages(): Promise<SimpleMarketData> {
  return readStocksAllPagesSnapshotPreferStale();
}

/** Use live quote as "current" price when valid so 1M/YTD match the same snapshot as the Price column. */
function barsToStockDerived(bars: EodhdDailyBar[], livePrice: number | null | undefined): SimpleScreenerStockDerived {
  const empty = emptyStockDerived();
  if (!bars.length) return empty;
  const lastClose = (() => {
    const c = bars[bars.length - 1]?.close;
    return typeof c === "number" && Number.isFinite(c) ? c : null;
  })();
  const currentPrice =
    livePrice != null && Number.isFinite(livePrice) && livePrice > 0 ? livePrice : lastClose;
  if (currentPrice == null) return empty;
  const d = deriveMetricsFromDailyBars(bars, currentPrice);
  return {
    changePercent7D: d.changePercent7D,
    changePercent1M: d.changePercent1M,
    changePercentYTD: d.changePercentYTD,
    last5DailyCloses: d.sparkline5d.length === 5 ? d.sparkline5d : d.sparkline5d.slice(-5),
  };
}

async function loadSimpleScreenerDerivedUncached(): Promise<SimpleScreenerDerived> {
  const [{ universe }, marketSlim] = await Promise.all([
    getScreenerCompaniesStaticLayer(),
    getSimpleMarketDataSlim(),
  ]);
  const page2Tickers = pickScreenerPage2Tickers(universe);
  const allTickers = [...TOP10_TICKERS, ...page2Tickers];

  const barsPerTicker = await getCachedScreenerEodBarsForTickers(allTickers);

  const top10 = {} as Record<Top10Ticker, SimpleScreenerStockDerived>;
  TOP10_TICKERS.forEach((t, i) => {
    const raw = barsPerTicker[i];
    const bars = Array.isArray(raw) ? raw : [];
    const live = marketSlim.stocks[t]?.price ?? null;
    top10[t] = barsToStockDerived(bars, live);
  });

  const page2: Record<string, SimpleScreenerStockDerived> = {};
  page2Tickers.forEach((t, i) => {
    const idx = TOP10_TICKERS.length + i;
    const raw = barsPerTicker[idx];
    const bars = Array.isArray(raw) ? raw : [];
    const tk = t.toUpperCase();
    const live =
      marketSlim.extraScreenerStocks[t] ?? marketSlim.extraScreenerStocks[tk] ?? undefined;
    const livePx = live?.price ?? null;
    page2[tk] = barsToStockDerived(bars, livePx);
  });

  return { top10, page2 };
}

export async function getSimpleScreenerDerived(): Promise<SimpleScreenerDerived> {
  const snap = await readMarketSnapshotSlow<SimpleScreenerDerived>(MARKET_SNAPSHOT_KEY.screenerDerived);
  if (snap) return snap;
  return rebuildMarketSnapshotBlobSingleFlight<SimpleScreenerDerived>({
    key: MARKET_SNAPSHOT_KEY.screenerDerived,
    tier: "slow",
    loadUncached: () =>
      withScreenerUsMarketCache("simple-screener-derived-v12-session", () => loadSimpleScreenerDerivedUncached()),
    emptyFallback: () => ({ top10: {} as Record<Top10Ticker, SimpleScreenerStockDerived>, page2: {} }),
    isUsable: (d) => !!d && Object.keys(d.top10 ?? {}).length > 0,
  });
}

export async function getSimpleScreenerDerivedTop10(): Promise<SimpleScreenerDerived> {
  const snap = await readMarketSnapshotSlow<SimpleScreenerDerived>(MARKET_SNAPSHOT_KEY.screenerDerived);
  if (snap) return { top10: snap.top10, page2: {} };
  // Full durable rebuild (not top10-only) so heatmap shares one single-flight.
  const full = await rebuildMarketSnapshotBlobSingleFlight<SimpleScreenerDerived>({
    key: MARKET_SNAPSHOT_KEY.screenerDerived,
    tier: "slow",
    loadUncached: () =>
      withScreenerUsMarketCache("simple-screener-derived-v12-session", () => loadSimpleScreenerDerivedUncached()),
    emptyFallback: () => ({ top10: {} as Record<Top10Ticker, SimpleScreenerStockDerived>, page2: {} }),
    isUsable: (d) => !!d && Object.keys(d.top10 ?? {}).length > 0,
  });
  return { top10: full.top10, page2: {} };
}

async function fetchScreenerEodBarsOnce(tickers: string[]): Promise<(EodhdDailyBar[] | null)[]> {
  if (!tickers.length) return [];
  const window = eodFetchWindowUtc();
  return runWithConcurrencyLimit(tickers, SCREENER_EOD_DERIVED_STOCK_CONCURRENCY, (t) =>
    fetchEodhdEodDailyScreener(t, window.from, window.to),
  );
}

async function fetchScreenerEodBarsForTickers(tickers: string[]): Promise<(EodhdDailyBar[] | null)[]> {
  const barsPerTicker = await fetchScreenerEodBarsOnce(tickers);
  const retryIndices: number[] = [];
  tickers.forEach((_, i) => {
    const raw = barsPerTicker[i];
    if (!Array.isArray(raw) || raw.length === 0) retryIndices.push(i);
  });
  if (!retryIndices.length) return barsPerTicker;

  const retryTickers = retryIndices.map((i) => tickers[i]!);
  const retryBars = await fetchScreenerEodBarsOnce(retryTickers);
  retryIndices.forEach((origIdx, j) => {
    const retryRaw = retryBars[j];
    if (Array.isArray(retryRaw) && retryRaw.length > 0) barsPerTicker[origIdx] = retryRaw;
  });
  return barsPerTicker;
}

/** Per-ticker EOD bars — shared across market quotes and derived metrics in the same US session segment. */
function getCachedScreenerEodBarsForTickers(tickers: string[]): Promise<(EodhdDailyBar[] | null)[]> {
  const tickersKey = [...tickers]
    .map((t) => t.trim().toUpperCase())
    .sort()
    .join(",");
  return withScreenerUsMarketCache(
    "screener-eod-bars-v1",
    () => fetchScreenerEodBarsForTickers(tickers),
    [tickersKey],
  );
}

function tickerNeedsEodDerivedPct(u: { refund1mP: number | null; refundYtdP: number | null; adjustedClose?: number | null } | undefined): boolean {
  if (!u) return true;
  const has1m = u.refund1mP != null && Number.isFinite(u.refund1mP);
  const hasYtd = u.refundYtdP != null && Number.isFinite(u.refundYtdP);
  const hasClose = u.adjustedClose != null && Number.isFinite(u.adjustedClose) && u.adjustedClose > 0;
  return !has1m || !hasYtd || !hasClose;
}

/**
 * EOD-derived 1M/YTD for a ticker slice (pagination / industry drill).
 * Skips daily-bar HTTP when the screener universe row already has both snapshot fields.
 */
async function loadSimpleScreenerStockDerivedForTickersUncached(
  tickers: string[],
  marketLive: SimpleMarketData,
  universeRows?: readonly { ticker: string; refund1mP: number | null; refundYtdP: number | null; adjustedClose?: number | null }[],
): Promise<Record<string, SimpleScreenerStockDerived>> {
  if (!tickers.length) return {};
  const byTicker = universeRows
    ? new Map(universeRows.map((u) => [u.ticker.trim().toUpperCase(), u] as const))
    : null;

  const eodTickers = tickers.filter((t) => tickerNeedsEodDerivedPct(byTicker?.get(t.trim().toUpperCase())));

  const barsByUpper = new Map<string, EodhdDailyBar[]>();
  if (eodTickers.length) {
    const barsPerTicker = await getCachedScreenerEodBarsForTickers(eodTickers);
    eodTickers.forEach((t, i) => {
      const raw = barsPerTicker[i];
      barsByUpper.set(t.trim().toUpperCase(), Array.isArray(raw) ? raw : []);
    });
  }

  const epoch = getScreenerUsMarketCacheEpoch();
  const out: Record<string, SimpleScreenerStockDerived> = {};
  tickers.forEach((t) => {
    const tk = t.toUpperCase();
    const bars = barsByUpper.get(tk) ?? [];
    const live = stockQuoteDatum(marketLive, tk);
    const livePx = epoch.mode === "frozen" ? null : (live?.price ?? null);
    out[tk] = barsToStockDerived(bars, livePx);
  });
  return out;
}

export async function getSimpleScreenerStockDerivedForTickers(
  tickers: string[],
  marketLive: SimpleMarketData,
  universeRows?: readonly { ticker: string; refund1mP: number | null; refundYtdP: number | null }[],
): Promise<Record<string, SimpleScreenerStockDerived>> {
  const normalized = [...new Set(tickers.map((t) => t.trim().toUpperCase()).filter(Boolean))];
  const fromSnapshot = await readMarketSnapshotSlow<SimpleScreenerDerived>(MARKET_SNAPSHOT_KEY.screenerDerived);
  const fromSnapshotPartial = fromSnapshot ? pickScreenerDerivedForTickers(fromSnapshot, normalized) : {};

  const missing = normalized.filter((tk) => !fromSnapshotPartial[tk]);
  if (!missing.length) return fromSnapshotPartial;

  const fetched = await withScreenerUsMarketCache(
    "screener-stock-derived-slice-v1",
    () => loadSimpleScreenerStockDerivedForTickersUncached(missing, marketLive, universeRows),
    [missing.sort().join(",")],
  );
  return { ...fromSnapshotPartial, ...fetched };
}

function barsToCryptoDerived(bars: EodhdDailyBar[]): CryptoDerivedSlice {
  const empty = emptyCryptoDerived();
  if (!bars.length) return empty;
  const c = bars[bars.length - 1]?.close;
  const lastClose = typeof c === "number" && Number.isFinite(c) ? c : null;
  if (lastClose == null || lastClose <= 0) return empty;
  const d = deriveMetricsFromDailyBars(bars, lastClose);
  return {
    changePercent7D: d.changePercent7D,
    changePercent1M: d.changePercent1M,
    changePercentYTD: d.changePercentYTD,
    last5DailyCloses: d.sparkline5d.length === 5 ? d.sparkline5d : d.sparkline5d.slice(-5),
    marketCapUsd: null,
  };
}

async function cryptoDerivedForMeta(meta: CryptoMeta, from: string, to: string): Promise<CryptoDerivedSlice> {
  const cached = await readCryptoDerivedSnapshot(meta.symbol);
  if (cached) return { ...cached, marketCapUsd: null };

  const raw = await fetchEodhdCryptoDailyBarsForMeta(meta, from, to);
  const bars = Array.isArray(raw) ? raw : [];
  const derived = barsToCryptoDerived(bars);
  const snap = {
    changePercent7D: derived.changePercent7D,
    changePercent1M: derived.changePercent1M,
    changePercentYTD: derived.changePercentYTD,
    last5DailyCloses: derived.last5DailyCloses,
  };
  if (isUsableCryptoDerivedSnapshot(snap)) {
    void upsertCryptoDerivedSnapshot(meta.symbol, snap);
  }
  return derived;
}

async function loadSimpleCryptoDerivedUncached(): Promise<SimpleCryptoDerived> {
  const window = eodFetchWindowUtc();
  const derivedList = await runWithConcurrencyLimit(
    CRYPTO_SCREENER_ALL,
    SCREENER_EOD_DERIVED_CRYPTO_CONCURRENCY,
    (c) => cryptoDerivedForMeta(c, window.from, window.to),
  );
  const mcList = await runWithConcurrencyLimit(CRYPTO_SCREENER_ALL, SCREENER_EOD_DERIVED_CRYPTO_CONCURRENCY, (c, i) => {
    const d = derivedList[i];
    const lastClose = d?.last5DailyCloses?.length ? d.last5DailyCloses[d.last5DailyCloses.length - 1]! : null;
    return fetchCryptoMarketCapUsdForMeta(c, typeof lastClose === "number" ? lastClose : null);
  });
  const out: SimpleCryptoDerived = {};
  CRYPTO_SCREENER_ALL.forEach((c, i) => {
    const mcRaw = typeof mcList[i] === "number" && Number.isFinite(mcList[i]!) ? mcList[i]! : null;
    const mc = resolveCryptoMarketCapUsd(c.symbol, mcRaw);
    out[c.symbol] = { ...(derivedList[i] ?? emptyCryptoDerived()), marketCapUsd: mc };
  });
  return out;
}

async function getSimpleCryptoDerivedCached(): Promise<SimpleCryptoDerived> {
  return unstable_cache(loadSimpleCryptoDerivedUncached, ["simple-crypto-derived-v15-universe-100"], {
    revalidate: REVALIDATE_TIER_SCREENER_DERIVED,
  })();
}

export async function getSimpleCryptoDerived(): Promise<SimpleCryptoDerived> {
  const required = CRYPTO_SCREENER_ALL.map((c) => c.symbol);
  const snap = await readMarketSnapshotSlow<SimpleCryptoDerived>(MARKET_SNAPSHOT_KEY.cryptoDerived);
  if (snap && isUsableCryptoDerivedHub(snap, required)) {
    return sanitizeCryptoDerivedMarketCaps(snap);
  }
  return rebuildMarketSnapshotBlobSingleFlight<SimpleCryptoDerived>({
    key: MARKET_SNAPSHOT_KEY.cryptoDerived,
    tier: "slow",
    loadUncached: () => getSimpleCryptoDerivedCached(),
    emptyFallback: () => ({}),
    isUsable: (d) => isUsableCryptoDerivedHub(d, required),
  }).then(sanitizeCryptoDerivedMarketCaps);
}

/** Apply curated mcap fallbacks on read so junk hub values never rank/display. */
function sanitizeCryptoDerivedMarketCaps(hub: SimpleCryptoDerived): SimpleCryptoDerived {
  const out: SimpleCryptoDerived = {};
  for (const [sym, row] of Object.entries(hub)) {
    if (!row) continue;
    out[sym] = {
      ...row,
      marketCapUsd: resolveCryptoMarketCapUsd(sym, row.marketCapUsd ?? null),
    };
  }
  return out;
}

export async function getSimpleCryptoDerivedTop10(): Promise<SimpleCryptoDerived> {
  const snap = await readMarketSnapshotSlow<SimpleCryptoDerived>(MARKET_SNAPSHOT_KEY.cryptoDerived);
  const out: SimpleCryptoDerived = {};
  const needsFetch: CryptoMeta[] = [];

  for (const c of CRYPTO_TOP10) {
    const row = snap?.[c.symbol];
    if (row && isUsableCryptoDerivedSnapshot(row)) {
      out[c.symbol] = row;
    } else {
      needsFetch.push(c);
    }
  }

  if (needsFetch.length > 0) {
    const filled = await getSimpleCryptoDerivedForMetas(needsFetch);
    for (const c of needsFetch) {
      const row = filled[c.symbol];
      if (row) out[c.symbol] = row;
    }
  }

  if (Object.keys(out).length > 0) return out;

  const full = await rebuildMarketSnapshotBlobSingleFlight<SimpleCryptoDerived>({
    key: MARKET_SNAPSHOT_KEY.cryptoDerived,
    tier: "slow",
    loadUncached: () => getSimpleCryptoDerivedCached(),
    emptyFallback: () => ({}),
    isUsable: (d) => isUsableCryptoDerivedHub(d, CRYPTO_TOP10.map((c) => c.symbol)),
  });
  const fallback: SimpleCryptoDerived = {};
  for (const c of CRYPTO_TOP10) {
    const row = full[c.symbol];
    if (row && isUsableCryptoDerivedSnapshot(row)) fallback[c.symbol] = row;
  }
  return Object.keys(fallback).length > 0 ? fallback : out;
}

/** Daily-bar metrics for an arbitrary crypto meta list (e.g. screener page 2). */
export async function getSimpleCryptoDerivedForMetas(metas: readonly CryptoMeta[]): Promise<SimpleCryptoDerived> {
  if (!metas.length) return {};
  const metasKey = [...metas]
    .map((m) => m.symbol.trim().toUpperCase())
    .filter(Boolean)
    .sort()
    .join(",");

  return withScreenerUsMarketCache(
    "simple-crypto-derived-metas-v3-reject-empty",
    async () => {
      const window = eodFetchWindowUtc();
      const list = [...metas];
      const derivedList = await runWithConcurrencyLimit(list, SCREENER_EOD_DERIVED_CRYPTO_CONCURRENCY, (c) =>
        cryptoDerivedForMeta(c, window.from, window.to),
      );
      const mcList = await runWithConcurrencyLimit(list, SCREENER_EOD_DERIVED_CRYPTO_CONCURRENCY, (c, i) => {
        const d = derivedList[i];
        const lastClose = d?.last5DailyCloses?.length ? d.last5DailyCloses[d.last5DailyCloses.length - 1]! : null;
        return fetchCryptoMarketCapUsdForMeta(c, typeof lastClose === "number" ? lastClose : null);
      });
      const out: SimpleCryptoDerived = {};
      metas.forEach((c, i) => {
        const mc = typeof mcList[i] === "number" && Number.isFinite(mcList[i]!) ? mcList[i]! : null;
        out[c.symbol] = { ...(derivedList[i] ?? emptyCryptoDerived()), marketCapUsd: mc };
      });
      return out;
    },
    [metasKey],
  );
}

async function loadSimpleIndicesDerivedUncached(): Promise<SimpleIndicesDerived> {
  const barsList = await getCachedIndexEodBars();
  const out: SimpleIndicesDerived = {};
  SCREENER_INDEX_SYMBOLS.forEach((sym, i) => {
    const raw = barsList[i];
    const bars = Array.isArray(raw) ? raw : [];
    out[sym] = barsToCryptoDerived(bars);
  });
  return out;
}

export async function getSimpleIndicesDerived(): Promise<SimpleIndicesDerived> {
  const snap = await readMarketSnapshotSlow<SimpleIndicesDerived>(MARKET_SNAPSHOT_KEY.indicesDerived);
  if (snap) return snap;
  return rebuildMarketSnapshotBlobSingleFlight<SimpleIndicesDerived>({
    key: MARKET_SNAPSHOT_KEY.indicesDerived,
    tier: "slow",
    loadUncached: () =>
      withScreenerUsMarketCache("simple-indices-derived-v3-session", () => loadSimpleIndicesDerivedUncached()),
    emptyFallback: () => ({}),
    isUsable: (d) => !!d && Object.keys(d).length > 0,
  });
}

async function loadSimpleEtfsDerivedUncached(): Promise<SimpleEtfsDerived> {
  const metas = await getScreenerEtfsTop();
  const tickers = screenerEtfTickers(metas);
  if (!tickers.length) return {};

  const window = eodFetchWindowUtc();
  const barsList = await runWithConcurrencyLimit(tickers, SCREENER_EOD_DERIVED_STOCK_CONCURRENCY, (t) =>
    fetchEodhdEodDailyScreener(toEodhdUsSymbol(t), window.from, window.to),
  );
  const out: SimpleEtfsDerived = {};
  tickers.forEach((tk, i) => {
    const raw = barsList[i];
    // No bars → leave the ticker out (request path then uses bar snapshots / screener returns).
    if (!Array.isArray(raw) || raw.length === 0) return;
    out[tk] = barsToCryptoDerived(raw);
  });
  return out;
}

/**
 * Request path (SSR / API): cron-built `etfs_derived` blob → batched per-symbol EOD bar snapshots for
 * gaps → screener returns in the row builder. Never fetches 100 histories on a UI cold miss; the full
 * provider build runs only in {@link buildMarketSnapshotEtfsDerivedForIngest}.
 */
export async function getSimpleEtfsDerived(): Promise<SimpleEtfsDerived> {
  const universe = screenerEtfTickers(await getScreenerEtfsTop());
  if (!universe.length) return {};
  return withScreenerUsMarketCache(
    "simple-etfs-derived-v4-snapshot-only",
    async () => {
      const symbolByTicker = new Map(universe.map((t) => [t, toEodhdSymbol(toEodhdUsSymbol(t))] as const));
      const { derived } = await resolveEtfsDerivedForRequest<CryptoDerivedSlice, EodhdDailyBar[]>({
        universe,
        readBlob: () => readMarketSnapshotSlow<SimpleEtfsDerived>(MARKET_SNAPSHOT_KEY.etfsDerived),
        readBarSnapshots: async (tickers) => {
          const bySymbol = await readScreenerEodBarsSnapshotsBatch(tickers.map((t) => symbolByTicker.get(t) ?? t));
          const out = new Map<string, EodhdDailyBar[]>();
          for (const t of tickers) {
            const bars = bySymbol.get(symbolByTicker.get(t) ?? t);
            if (bars?.length) out.set(t, bars);
          }
          return out;
        },
        toDerived: (bars) => barsToCryptoDerived(bars),
      });
      return derived;
    },
    [universe.join(",")],
  );
}

/** Cron: full per-symbol EOD build (shared bar snapshots first, provider only on their miss). */
export async function buildMarketSnapshotEtfsDerivedForIngest(): Promise<SimpleEtfsDerived> {
  return loadSimpleEtfsDerivedUncached();
}

// --- Cron ingest (EODHD → Supabase; bypasses snapshot reads above) ---

export async function buildMarketSnapshotStocksAllPagesForIngest(): Promise<SimpleMarketData> {
  return loadSimpleMarketDataScreenerStocksAllPagesUncached();
}

export async function buildMarketSnapshotScreenerDerivedForIngest(): Promise<SimpleScreenerDerived> {
  return loadSimpleScreenerDerivedUncached();
}

export async function buildMarketSnapshotCryptoTabForIngest(): Promise<SimpleMarketData> {
  return loadSimpleMarketDataCryptoTabUncached();
}

export async function buildMarketSnapshotCryptoPage2ForIngest(): Promise<SimpleMarketData> {
  return loadSimpleMarketDataBatch({
    includeTop10Stocks: false,
    page2Tickers: [],
    includeCrypto: true,
    cryptoBatch: "page2",
    includeIndices: false,
  });
}

export async function buildMarketSnapshotCryptoDerivedForIngest(): Promise<SimpleCryptoDerived> {
  return loadSimpleCryptoDerivedUncached();
}

export async function buildMarketSnapshotIndicesTabForIngest(): Promise<SimpleMarketData> {
  return loadSimpleMarketDataIndicesTabUncached();
}

export async function buildMarketSnapshotEtfsTabForIngest(): Promise<SimpleMarketData> {
  return loadSimpleMarketDataEtfsTabUncached();
}

export async function buildMarketSnapshotIndicesDerivedForIngest(): Promise<SimpleIndicesDerived> {
  return loadSimpleIndicesDerivedUncached();
}
