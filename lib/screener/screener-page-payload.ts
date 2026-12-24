import "server-only";

import { getScreenerUsMarketCacheEpoch, withScreenerUsMarketCache } from "@/lib/screener/screener-us-market-cache";
import { marketSnapshotSlowSegment } from "@/lib/market/market-snapshot-store";
import type { ScreenerTableRow } from "@/lib/screener/screener-static";
import { getScreenerEtfsTop } from "@/lib/screener/screener-etfs-universe";
import { getScreenerCurrenciesMajorsRows } from "@/lib/screener/screener-currencies-rows";
import type { EodhdRealtimePayload } from "@/lib/market/eodhd-realtime";
import type { SimpleMarketData, SimpleMarketDatum, SimpleScreenerDerived } from "@/lib/market/simple-market-layer";
import type { TopCompanyUniverseRow } from "@/lib/screener/top500-companies";
import { stockQuoteDatum } from "@/lib/market/market-snapshot-slice";

import {
  buildScreenerCompanyRowFromUniverse,
  screenerAtClosePriceAndChange1D,
  screenerPeDisplayFromUniverse,
} from "@/lib/screener/companies-rows";
import { companyLogoUrlForTicker } from "@/lib/screener/company-logo-url";
import {
  getScreenerCompaniesStaticLayer,
  type ScreenerCompanyIdentity,
} from "@/lib/screener/screener-companies-layers";
import { resolveEquityLogoUrlFromTicker } from "@/lib/screener/resolve-equity-logo-url";
import { CRYPTO_SCREENER_ALL } from "@/lib/market/eodhd-crypto";
import { TOP10_META, TOP10_TICKERS, type Top10Ticker } from "@/lib/screener/top10-config";
import { formatUsdCompact } from "@/lib/market/key-stats-basic-format";
import { REDUCED_STOCKS } from "@/lib/market/reduced-universe";
import {
  getSimpleCryptoDerived,
  getSimpleIndicesDerived,
  getSimpleMarketDataCryptoScreenerPage2,
  getSimpleMarketDataCryptoTab,
  getSimpleMarketDataForScreenerPage2Slice,
  getSimpleEtfsDerived,
  getSimpleMarketDataEtfsTab,
  getSimpleMarketDataIndicesTab,
  getSimpleScreenerStockDerivedForTickers,
  mergeCryptoMarketDataLayers,
} from "@/lib/market/simple-market-layer";
import { getSimpleIndexCards } from "@/lib/screener/simple-index-cards";
import {
  cryptoScreenerRowsFromMetasByMarketCap,
  etfsTableRowsFromSimpleLayers,
  indicesTableRowsFromSimpleLayers,
} from "@/lib/screener/simple-screener-crypto-indices-rows";
import {
  filterAndSortUniverseByCanonicalSector,
  filterAndSortUniverseByIndustry,
} from "@/lib/screener/screener-companies-sector-filter";
import type { ScreenerCanonicalSector } from "@/lib/screener/screener-gics-sectors";
import type { ScreenerIndustryDrill } from "@/lib/screener/screener-industry-url";
import {
  SCREENER_COMPANIES_PAGE_SIZE,
  SCREENER_CRYPTO_MOVER_PAGE_SIZE,
  SCREENER_CRYPTO_PAGE_SIZE,
} from "@/lib/screener/screener-markets-page-size";
import { getCryptoFearGreedIndex } from "@/lib/market/alternative-fear-greed";

export type {
  CryptoFearGreedIndex,
  CryptoTop10Row,
  EtfTableRow,
  IndexCardData,
  IndexTableRow,
  ScreenerMarketTab,
  ScreenerPagePayload,
} from "@/lib/screener/screener-page-payload-types";
export { marketCacheSegmentFromPayload } from "@/lib/screener/screener-page-payload-types";

import type {
  CryptoFearGreedIndex,
  CryptoTop10Row,
  EtfTableRow,
  IndexCardData,
  IndexTableRow,
  ScreenerMarketTab,
  ScreenerPagePayload,
} from "@/lib/screener/screener-page-payload-types";

function simpleDatumToRealtimePayload(d: SimpleMarketDatum | undefined): EodhdRealtimePayload | undefined {
  if (!d || d.price == null) return undefined;
  return {
    close: d.price,
    previousClose: d.previousClose ?? undefined,
    change_p: d.changePercent1D ?? undefined,
  };
}

function pickScreenerPct(snapshot: number | null | undefined, fromBars: number | null | undefined): number | null {
  if (snapshot != null && Number.isFinite(snapshot)) return snapshot;
  if (fromBars != null && Number.isFinite(fromBars)) return fromBars;
  return null;
}

/**
 * Companies table: 1M/YTD prefer EODHD screener snapshot (`refund1mP` / `refundYtdP`); when the API omits them,
 * fall back to {@link getSimpleScreenerDerived} (cached daily EOD bars — same source as sparkline metrics).
 */
export async function buildStockScreenerTablePages(
  data: SimpleMarketData,
  universe: TopCompanyUniverseRow[],
  derived: SimpleScreenerDerived,
): Promise<{ page1: ScreenerTableRow[]; page2: ScreenerTableRow[] }> {
  const byTicker = new Map(universe.map((u) => [u.ticker.toUpperCase(), u] as const));

  const peByTop10Ticker = new Map(
    TOP10_TICKERS.map((t) => {
      const u = byTicker.get(t);
      return [t, u ? screenerPeDisplayFromUniverse(u) : "—"] as const;
    }),
  );

  const page1Candidates = TOP10_TICKERS.map((ticker: Top10Ticker) => {
    const q = data.stocks[ticker];
    const meta = TOP10_META[ticker];
    const u = byTicker.get(ticker);
    const bar = derived.top10[ticker];
    const atClose = screenerAtClosePriceAndChange1D(q?.price, q?.changePercent1D, u, bar);
    const mcapFromUniverse = u?.marketCapUsd;
    const mcapUsd =
      mcapFromUniverse != null && Number.isFinite(mcapFromUniverse) && mcapFromUniverse > 0
        ? mcapFromUniverse
        : REDUCED_STOCKS[ticker].marketCapUsd;
    return {
      mcapUsd,
      row: {
        ticker,
        name: meta.name,
        logoUrl: companyLogoUrlForTicker(ticker, meta.domain),
        price: atClose.price,
        change1D: atClose.change1D,
        change1M: pickScreenerPct(u?.refund1mP, bar?.changePercent1M),
        changeYTD: pickScreenerPct(u?.refundYtdP, bar?.changePercentYTD),
        marketCap: formatUsdCompact(mcapUsd),
        pe: peByTop10Ticker.get(ticker) ?? "—",
        exchange: u?.exchange ?? null,
        trend: [] as ScreenerTableRow["trend"],
      } satisfies Omit<ScreenerTableRow, "id">,
    };
  });

  page1Candidates.sort((a, b) => {
    const d = b.mcapUsd - a.mcapUsd;
    if (d !== 0) return d;
    return a.row.ticker.localeCompare(b.row.ticker);
  });

  const page1: ScreenerTableRow[] = page1Candidates.map((c, i) => ({
    id: i + 1,
    ...c.row,
  }));

  const page2Logos = Object.fromEntries(
    data.screenerStocksPage2Tickers.map((t) => [t.toUpperCase(), resolveEquityLogoUrlFromTicker(t).trim()] as const),
  ) as Record<string, string>;

  const page2: ScreenerTableRow[] = [];
  let rankId = 11;
  for (let i = 0; i < data.screenerStocksPage2Tickers.length; i++) {
    const t = data.screenerStocksPage2Tickers[i]!;
    const tk = t.toUpperCase();
    const u = byTicker.get(tk);
    if (!u) continue;
    const ex = stockQuoteDatum(data, tk);
    page2.push(
      buildScreenerCompanyRowFromUniverse(
        u,
        rankId++,
        simpleDatumToRealtimePayload(ex),
        page2Logos[tk] ?? "",
        derived.page2[tk] ?? null,
        screenerPeDisplayFromUniverse(u),
      ),
    );
  }

  return { page1, page2 };
}

/** Page-2-only rows for a ticker slice (pagination / on-demand). */
export async function buildScreenerPage2RowsForTickers(
  tickers: string[],
  universe: TopCompanyUniverseRow[],
  rankStart: number,
  identityByTicker?: Record<string, ScreenerCompanyIdentity>,
): Promise<ScreenerTableRow[]> {
  if (!tickers.length) return [];
  const data = await getSimpleMarketDataForScreenerPage2Slice(tickers);
  const derivedByUpper = await getSimpleScreenerStockDerivedForTickers(tickers, data, universe);
  const logoForTicker = (tk: string) =>
    identityByTicker?.[tk]?.logoUrl?.trim() || resolveEquityLogoUrlFromTicker(tk).trim();
  const byTicker = new Map(universe.map((u) => [u.ticker.toUpperCase(), u] as const));
  let rankId = rankStart;
  const rows: ScreenerTableRow[] = [];
  for (let i = 0; i < tickers.length; i++) {
    const t = tickers[i]!;
    const tk = t.toUpperCase();
    const u = byTicker.get(tk);
    if (!u) continue;
    const ex = stockQuoteDatum(data, tk);
    rows.push(
      buildScreenerCompanyRowFromUniverse(
        u,
        rankId++,
        simpleDatumToRealtimePayload(ex),
        logoForTicker(tk),
        derivedByUpper[tk] ?? null,
        screenerPeDisplayFromUniverse(u),
      ),
    );
  }
  return rows;
}

export type ScreenerCompaniesApiQueryOpts = {
  sector?: ScreenerCanonicalSector | null;
  industry?: string | null;
  industrySector?: ScreenerCanonicalSector | null;
};

type ScreenerCompaniesListMode =
  | { mode: "all" }
  | { mode: "sector"; sector: ScreenerCanonicalSector }
  | { mode: "industry"; sector: ScreenerCanonicalSector; industry: string };

function resolveScreenerCompaniesListMode(opts?: ScreenerCompaniesApiQueryOpts): ScreenerCompaniesListMode {
  const o = opts ?? {};
  const industry = typeof o.industry === "string" ? o.industry.trim() : "";
  const isec = o.industrySector ?? null;
  if (industry && isec) return { mode: "industry", sector: isec, industry };
  const sector = o.sector ?? null;
  if (sector) return { mode: "sector", sector };
  return { mode: "all" };
}

export type ScreenerCompaniesApiResponseBody = {
  page: number;
  pageSize: number;
  total: number;
  rows: ScreenerTableRow[];
  sector: ScreenerCanonicalSector | null;
  industry: string | null;
  industrySector: ScreenerCanonicalSector | null;
};

/**
 * Paginated screener company rows — loads market slices per page so we do not fan out quotes/EOD for the full universe unless needed.
 * **All / sector / industry** list modes: universe (or filtered) in market-cap order; each page loads only that slice (snapshot-first).
 * TOP10 remains a hot-quote seed elsewhere — it no longer owns display ranks 1–10.
 */
async function buildScreenerCompaniesApiResponseUncached(
  page: number,
  pageSize: number,
  list: ScreenerCompaniesListMode,
): Promise<ScreenerCompaniesApiResponseBody> {
  const staticLayer = await getScreenerCompaniesStaticLayer();

  if (list.mode === "industry") {
    const filtered = filterAndSortUniverseByIndustry(staticLayer.universe, list.sector, list.industry);
    const total = filtered.length;
    const globalStart = (page - 1) * pageSize;
    if (globalStart >= total) {
      return {
        page,
        pageSize,
        total,
        rows: [],
        sector: null,
        industry: list.industry,
        industrySector: list.sector,
      };
    }
    const globalEnd = Math.min(globalStart + pageSize, total);
    const tickers = filtered.slice(globalStart, globalEnd).map((u) => u.ticker);
    const rows = await buildScreenerPage2RowsForTickers(
      tickers,
      staticLayer.universe,
      globalStart + 1,
      staticLayer.identityByTicker,
    );
    return {
      page,
      pageSize,
      total,
      rows,
      sector: null,
      industry: list.industry,
      industrySector: list.sector,
    };
  }

  if (list.mode === "sector") {
    const filtered = filterAndSortUniverseByCanonicalSector(staticLayer.universe, list.sector);
    const total = filtered.length;
    const globalStart = (page - 1) * pageSize;
    if (globalStart >= total) {
      return {
        page,
        pageSize,
        total,
        rows: [],
        sector: list.sector,
        industry: null,
        industrySector: null,
      };
    }
    const globalEnd = Math.min(globalStart + pageSize, total);
    const tickers = filtered.slice(globalStart, globalEnd).map((u) => u.ticker);
    const rows = await buildScreenerPage2RowsForTickers(
      tickers,
      staticLayer.universe,
      globalStart + 1,
      staticLayer.identityByTicker,
    );
    return {
      page,
      pageSize,
      total,
      rows,
      sector: list.sector,
      industry: null,
      industrySector: null,
    };
  }

  // All companies: universe is already market-cap desc (EODHD screener snapshot).
  // Paginate that list globally — no curated TOP10 band owning ranks 1–10.
  // Quotes/derived: snapshot-first per page slice (same as sector/industry) — no full-universe fan-out.
  const universe = staticLayer.universe;
  const total = universe.length;
  const globalStart = (page - 1) * pageSize;
  if (globalStart >= total) {
    return { page, pageSize, total, rows: [], sector: null, industry: null, industrySector: null };
  }
  const globalEnd = Math.min(globalStart + pageSize, total);
  const tickers = universe.slice(globalStart, globalEnd).map((u) => u.ticker);
  const rows = await buildScreenerPage2RowsForTickers(
    tickers,
    universe,
    globalStart + 1,
    staticLayer.identityByTicker,
  );
  return { page, pageSize, total, rows, sector: null, industry: null, industrySector: null };
}

/**
 * Cached per list slice + US session epoch so RSC + `/api/screener/companies` share one build:
 * live 15m during regular hours; frozen after close until next session.
 */
export async function buildScreenerCompaniesApiResponse(
  page: number,
  pageSize: number,
  opts?: ScreenerCompaniesApiQueryOpts,
): Promise<ScreenerCompaniesApiResponseBody> {
  const p = Math.max(1, Math.trunc(page)) || 1;
  const ps = Math.min(50, Math.max(1, Math.trunc(pageSize))) || SCREENER_COMPANIES_PAGE_SIZE;
  const list = resolveScreenerCompaniesListMode(opts);
  const listKey = list.mode === "all" ? "all" : list.mode === "sector" ? `sector:${list.sector}` : `industry:${list.sector}:${list.industry}`;
  return withUsMarketCacheUnlessEmpty(
    "screener-companies-api-response-v11-no-empty",
    () => buildScreenerCompaniesApiResponseUncached(p, ps, list),
    [String(p), String(ps), listKey],
    (body) => list.mode === "all" && body.total === 0,
  );
}

class UncacheableEmptyResult<T> extends Error {
  constructor(readonly value: T) {
    super("[screener] empty result — not caching for this segment");
  }
}

/** Same as {@link withScreenerUsMarketCache}, but an empty result (failed universe) is returned uncached. */
async function withUsMarketCacheUnlessEmpty<T>(
  baseKey: string,
  loader: () => Promise<T>,
  extraKeyParts: string[],
  isEmpty: (value: T) => boolean,
): Promise<T> {
  try {
    return await withScreenerUsMarketCache(
      baseKey,
      async () => {
        const value = await loader();
        if (isEmpty(value)) throw new UncacheableEmptyResult(value);
        return value;
      },
      extraKeyParts,
    );
  } catch (error) {
    if (error instanceof UncacheableEmptyResult) return error.value as T;
    throw error;
  }
}

/** Paginated screener crypto — full liquid universe ranked by snapshot market cap (CMC-style). */
export async function buildCryptoScreenerApiResponse(
  page: number,
  pageSize: number,
): Promise<{ page: number; pageSize: number; total: number; rows: CryptoTop10Row[] }> {
  const universe = CRYPTO_SCREENER_ALL;
  const total = universe.length;
  const globalStart = (page - 1) * pageSize;
  if (globalStart >= total) {
    return { page, pageSize, total, rows: [] };
  }
  const globalEnd = Math.min(globalStart + pageSize, total);

  // Quotes: merge hot tab + page2 snapshots. Caps/metrics: full `crypto_derived` hub (cron).
  // Sort is in-memory only — no per-visitor EODHD.
  const [tabData, page2Data, derived] = await Promise.all([
    getSimpleMarketDataCryptoTab(),
    getSimpleMarketDataCryptoScreenerPage2(),
    getSimpleCryptoDerived(),
  ]);
  // Prefer tab prices — page2 used to stub the full universe with nulls and wipe TOP10 quotes.
  const data = mergeCryptoMarketDataLayers(tabData, page2Data);
  const ranked = cryptoScreenerRowsFromMetasByMarketCap(universe, data, derived);
  return { page, pageSize, total, rows: ranked.slice(globalStart, globalEnd) };
}

export async function buildScreenerPagePayload(
  market: ScreenerMarketTab,
  opts?: {
    stocksSector?: ScreenerCanonicalSector | null;
    stocksIndustry?: ScreenerIndustryDrill | null;
  },
): Promise<ScreenerPagePayload> {
  const stocksSector = opts?.stocksSector ?? null;
  const stocksIndustry = opts?.stocksIndustry ?? null;

  const marketCacheSegment = getScreenerUsMarketCacheEpoch().segment;

  if (market === "crypto") {
    // One ranked build: page-1 table (50) + movers window (≤100) — no client pageSize=100 refetch.
    const [cryptoMovers, fearGreed] = await Promise.all([
      buildCryptoScreenerApiResponse(1, SCREENER_CRYPTO_MOVER_PAGE_SIZE),
      getCryptoFearGreedIndex(),
    ]);
    return {
      market: "crypto",
      cryptoRows: cryptoMovers.rows.slice(0, SCREENER_CRYPTO_PAGE_SIZE),
      cryptoTotalCount: cryptoMovers.total,
      cryptoMoverRows: cryptoMovers.rows,
      fearGreed,
      marketCacheSegment,
    };
  }
  if (market === "indices") {
    const [data, indicesDerived] = await Promise.all([getSimpleMarketDataIndicesTab(), getSimpleIndicesDerived()]);
    return {
      market: "indices",
      indicesRows: indicesTableRowsFromSimpleLayers(data, indicesDerived),
      marketCacheSegment,
    };
  }
  if (market === "etfs") {
    const [metas, data, etfsDerived] = await Promise.all([
      getScreenerEtfsTop(),
      getSimpleMarketDataEtfsTab(),
      getSimpleEtfsDerived(),
    ]);
    return {
      market: "etfs",
      etfsRows: etfsTableRowsFromSimpleLayers(data, etfsDerived, metas),
      marketCacheSegment,
    };
  }
  if (market === "currencies") {
    const currenciesRows = await getScreenerCurrenciesMajorsRows();
    return {
      market: "currencies",
      currenciesRows,
      // FX is EOD — align client LRU with slow snapshot day, not US 15m live slots.
      marketCacheSegment: marketSnapshotSlowSegment(getScreenerUsMarketCacheEpoch()),
    };
  }

  const companiesApiOpts: ScreenerCompaniesApiQueryOpts = stocksIndustry
    ? {
        sector: null,
        industry: stocksIndustry.industry,
        industrySector: stocksIndustry.sector,
      }
    : { sector: stocksSector, industry: null, industrySector: null };

  const [indexCards, companiesFirst] = await Promise.all([
    getSimpleIndexCards(),
    buildScreenerCompaniesApiResponse(1, SCREENER_COMPANIES_PAGE_SIZE, companiesApiOpts),
  ]);

  const stocksIndustryFilter: ScreenerIndustryDrill | null =
    companiesFirst.industry != null && companiesFirst.industrySector != null
      ? { sector: companiesFirst.industrySector, industry: companiesFirst.industry }
      : null;

  return {
    market: "stocks",
    stockRows: companiesFirst.rows,
    stocksTotalCount: companiesFirst.total,
    stocksSectorFilter: companiesFirst.sector,
    stocksIndustryFilter,
    indexCards,
    companiesMarketCacheSegment: marketCacheSegment,
  };
}

export type ScreenerMarketTabFetchOpts = {
  stocksSector?: ScreenerCanonicalSector | null;
  stocksIndustry?: ScreenerIndustryDrill | null;
};

function stocksMarketTabCacheKey(opts?: ScreenerMarketTabFetchOpts): string {
  const o = opts ?? {};
  const industry = typeof o.stocksIndustry?.industry === "string" ? o.stocksIndustry.industry.trim() : "";
  const isec = o.stocksIndustry?.sector ?? "";
  if (industry && isec) return `stocks:industry:${isec}:${industry}`;
  const sector = o.stocksSector ?? "";
  if (sector) return `stocks:sector:${sector}`;
  return "stocks:all";
}

/** Empty tab shell so SSR can stream when the cold market snapshot is slow. */
export function emptyScreenerMarketTabPayload(
  market: ScreenerMarketTab,
  opts?: ScreenerMarketTabFetchOpts,
): ScreenerPagePayload {
  const marketCacheSegment = getScreenerUsMarketCacheEpoch().segment;
  const stocksSector = opts?.stocksSector ?? null;
  const stocksIndustry = opts?.stocksIndustry ?? null;

  switch (market) {
    case "crypto":
      return {
        market: "crypto",
        cryptoRows: [],
        cryptoTotalCount: 0,
        cryptoMoverRows: [],
        fearGreed: null,
        marketCacheSegment,
      };
    case "indices":
      return { market: "indices", indicesRows: [], marketCacheSegment };
    case "etfs":
      return { market: "etfs", etfsRows: [], marketCacheSegment };
    case "currencies":
      return {
        market: "currencies",
        currenciesRows: [],
        marketCacheSegment: marketSnapshotSlowSegment(getScreenerUsMarketCacheEpoch()),
      };
    case "stocks":
    default:
      return {
        market: "stocks",
        stockRows: [],
        stocksTotalCount: 0,
        stocksSectorFilter: stocksSector,
        stocksIndustryFilter: stocksIndustry,
        indexCards: [],
        companiesMarketCacheSegment: marketCacheSegment,
      };
  }
}

/** Cap SSR wait so first /screener paint cannot freeze on a cold snapshot rebuild. */
export const SCREENER_SSR_PAYLOAD_DEADLINE_MS = 8_000;

/** Lazy market-tab payload — shared across users per US session segment (15m live / frozen close). */
export async function buildScreenerMarketTabApiResponse(
  market: ScreenerMarketTab,
  opts?: ScreenerMarketTabFetchOpts,
): Promise<ScreenerPagePayload> {
  // Currencies are EOD FX — do not freeze/refresh with US equity session windows.
  if (market === "currencies") {
    return buildScreenerPagePayload(market, opts);
  }
  // `etfs:top100`: a cached pre-expansion 20-row ETFs payload must never be served again.
  const listKey = market === "stocks" ? stocksMarketTabCacheKey(opts) : market === "etfs" ? "etfs:top100" : market;
  return withUsMarketCacheUnlessEmpty(
    "screener-market-tab-payload-v8-no-empty",
    () => buildScreenerPagePayload(market, opts),
    [market, listKey],
    (payload) => listKey === "stocks:all" && payload.market === "stocks" && payload.stockRows.length === 0,
  );
}

/**
 * Same as {@link buildScreenerMarketTabApiResponse}, but returns an empty shell after
 * {@link SCREENER_SSR_PAYLOAD_DEADLINE_MS} so the client can finish loading.
 */
export async function buildScreenerMarketTabApiResponseForSsr(
  market: ScreenerMarketTab,
  opts?: ScreenerMarketTabFetchOpts,
  deadlineMs: number = SCREENER_SSR_PAYLOAD_DEADLINE_MS,
): Promise<ScreenerPagePayload> {
  try {
    return await Promise.race([
      buildScreenerMarketTabApiResponse(market, opts),
      new Promise<ScreenerPagePayload>((resolve) => {
        setTimeout(() => resolve(emptyScreenerMarketTabPayload(market, opts)), deadlineMs);
      }),
    ]);
  } catch {
    return emptyScreenerMarketTabPayload(market, opts);
  }
}

