import "server-only";

import { unstable_cache } from "next/cache";
import { after } from "next/server";

import { REVALIDATE_HOT } from "@/lib/data/cache-policy";
import {
  ASSET_REBUILD_LEASE_TTL_SEC,
  ASSET_REBUILD_WAITER_MAX_MS,
  ASSET_REBUILD_WAITER_POLL_MS,
  failAssetRebuildLease,
  newAssetRebuildLeaseOwner,
  releaseAssetRebuildLease,
  sleepMs,
  tryAcquireAssetRebuildLease,
} from "@/lib/market/asset-rebuild-lease";
import { runColdMissSingleFlight } from "@/lib/market/asset-rebuild-single-flight";
import { loadPortfolioSymbolEodBars } from "@/lib/portfolio/data/load-portfolio-eod-bars";
import { loadIndexComponentsLimited } from "@/lib/market/index-page-meta";
import {
  indexDisablesUsSessionFilters,
  indexDisplayCode,
  indexSupportsComponents,
  isIndexChartRange,
  isIndexPageSymbol,
  resolveIndexPageTitle,
  type IndexChartRange,
  type IndexComponentRow,
  type IndexPageInitialData,
} from "@/lib/market/index-page-shared";
import {
  getRouteAssetPageCacheSegment,
  readRouteAssetPageSnapshot,
  routeAssetPageSnapshotKey,
  upsertRouteAssetPageSnapshot,
} from "@/lib/market/route-asset-page-snapshot-store";
import { computeStockPerformanceFromSortedDailyBars } from "@/lib/market/stock-performance";
import type { StockPerformance } from "@/lib/market/stock-performance-types";
import { loadStockStyleChartPointsForProviderSymbol } from "@/lib/market/stock-chart-data";
import { loadUsCashIndexLive1D, usesUsCashIndexLive1D } from "@/lib/market/index-live-1d";
import {
  overlayPerformanceWithLivePrice,
  priorCloseBeforeSession,
} from "@/lib/market/index-live-1d-shared";
import { usSessionYmdFromUnixSeconds } from "@/lib/market/chart-timestamp-format";
import { getUsEquityMarketSession } from "@/lib/market/us-equity-market-session";
import type { StockChartPoint, StockChartRange } from "@/lib/market/stock-chart-types";
import { emptyAnnualReturns } from "@/lib/market/stock-annual-returns";
import { isSingleAssetMode } from "@/lib/features/single-asset";

export {
  INDEX_CHART_RANGES,
  isIndexChartRange,
  type IndexChartRange,
  type IndexPageInitialData,
} from "@/lib/market/index-page-shared";

/** Open on 1D like stocks — stock-style loaders, no live WS. */
const DEFAULT_RANGE: IndexChartRange = "1D";

function ymdUtc(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function emptyPerformance(ticker: string): StockPerformance {
  return {
    ticker,
    price: null,
    d1: null,
    d5: null,
    d7: null,
    m1: null,
    m6: null,
    ytd: null,
    y1: null,
    y5: null,
    y10: null,
    all: null,
    annualReturns: emptyAnnualReturns(),
  };
}

function emptyPayload(routeSymbol: string): IndexPageInitialData {
  const sym = routeSymbol.trim().toUpperCase();
  return {
    routeSymbol: sym,
    displayName: resolveIndexPageTitle(sym),
    displayCode: indexDisplayCode(sym),
    chart: { range: DEFAULT_RANGE, points: [] },
    performance: emptyPerformance(sym),
    components: [],
    showComponents: indexSupportsComponents(sym),
    news: [],
  };
}

/**
 * Index charts → same stock range strategies + HOT cache as equities.
 * Live US cash 1D during RTH bypasses this (see `getIndexChartPoints`). Non-US symbols skip US RTH filters.
 */
const getIndexChartPointsCached = unstable_cache(
  async (
    providerSymbol: string,
    range: StockChartRange,
    noUsRth: "0" | "1",
    // eslint-disable-next-line @typescript-eslint/no-unused-vars -- cache-key segment only
    _sessionKey: string,
  ): Promise<StockChartPoint[]> => {
    return loadStockStyleChartPointsForProviderSymbol(providerSymbol, range, {
      disableUsSessionFilters: noUsRth === "1",
    });
  },
  ["index-stock-pipeline-v2-multi-session"],
  { revalidate: REVALIDATE_HOT },
);

/** US 1D cache entries must not cross a session boundary (pre → RTH → post) or ET day. */
function indexChartSessionKey(range: StockChartRange, noUsRth: "0" | "1", now: Date): string {
  if (range !== "1D" || noUsRth === "1") return "";
  const ymd = usSessionYmdFromUnixSeconds(Math.floor(now.getTime() / 1000));
  return `${ymd}|${getUsEquityMarketSession(now)}`;
}

export async function getIndexChartPoints(
  symbol: string,
  range: StockChartRange,
  now: Date = new Date(),
): Promise<StockChartPoint[]> {
  const sym = symbol.trim().toUpperCase();
  if (!sym || !isIndexChartRange(range)) return [];
  if (range === "1D") {
    const live = await loadUsCashIndexLive1D(sym, now);
    if (live) return live.points;
  }
  const noUsRth = indexDisablesUsSessionFilters(sym) ? "1" : "0";
  return getIndexChartPointsCached(sym, range, noUsRth, indexChartSessionKey(range, noUsRth, now));
}

/**
 * RTH overlay for live US cash indices: 1D chart + header price/d1 from the same Yahoo prints,
 * applied on read so a stale (pre-open / prior-segment) snapshot never paints the prior day.
 */
async function overlayIndexPageLive1D(data: IndexPageInitialData, now: Date): Promise<IndexPageInitialData> {
  const sym = data.routeSymbol;
  if (!usesUsCashIndexLive1D(sym) || getUsEquityMarketSession(now) !== "regular") return data;
  const live = await loadUsCashIndexLive1D(sym, now);
  if (!live) {
    const points = await getIndexChartPoints(sym, DEFAULT_RANGE, now);
    return { ...data, chart: { range: DEFAULT_RANGE, points } };
  }
  const priorClose = priorCloseBeforeSession(data.recentDailyCloses, live.sessionYmd);
  return {
    ...data,
    chart: { range: DEFAULT_RANGE, points: live.points },
    performance: overlayPerformanceWithLivePrice(data.performance, live.lastValue, priorClose),
    live: {
      source: live.source,
      price: live.lastValue,
      asOfSec: live.lastPrintSec,
      sessionYmd: live.sessionYmd,
      priorClose,
      ...(live.delayed ? { delayed: true as const } : {}),
    },
  };
}

export async function loadIndexPageInitialDataUncached(routeSymbol: string): Promise<IndexPageInitialData> {
  const sym = routeSymbol.trim().toUpperCase();
  if (!sym || !isIndexPageSymbol(sym)) return emptyPayload(sym);
  if (isSingleAssetMode()) return emptyPayload(sym);

  const now = new Date();
  const to = ymdUtc(now);
  const fromDate = new Date(now);
  fromDate.setUTCFullYear(fromDate.getUTCFullYear() - 6);
  const from = ymdUtc(fromDate);

  const showComponents = indexSupportsComponents(sym);

  const [bars, components, chartPoints] = await Promise.all([
    loadPortfolioSymbolEodBars(sym, from, to),
    showComponents ? loadIndexComponentsLimited(sym, 50) : Promise.resolve([] as IndexComponentRow[]),
    getIndexChartPoints(sym, DEFAULT_RANGE, now),
  ]);

  const sorted = bars.length ? [...bars].sort((a, b) => a.date.localeCompare(b.date)) : [];
  const performance = computeStockPerformanceFromSortedDailyBars(sorted, sym, now);

  return {
    routeSymbol: sym,
    displayName: resolveIndexPageTitle(sym),
    displayCode: indexDisplayCode(sym),
    chart: { range: DEFAULT_RANGE, points: chartPoints },
    performance,
    recentDailyCloses: sorted.slice(-3).map((b) => ({ date: b.date, close: b.close })),
    components,
    showComponents,
    news: [],
  };
}

/** Stale hit: rebuild once per segment after the response (lease = one leader across instances). */
function scheduleIndexSnapshotRefresh(sym: string, segment: string): void {
  const snapKey = routeAssetPageSnapshotKey("index", sym);
  if (!snapKey) return;
  after(async () => {
    const ownerId = newAssetRebuildLeaseOwner();
    if ((await tryAcquireAssetRebuildLease(snapKey, segment, ownerId, ASSET_REBUILD_LEASE_TTL_SEC)) !== true) return;
    try {
      const fresh = await loadIndexPageInitialDataUncached(sym);
      await upsertRouteAssetPageSnapshot("index", sym, segment, fresh);
      await releaseAssetRebuildLease(snapKey, segment, ownerId);
    } catch {
      await failAssetRebuildLease(snapKey, segment, ownerId);
    }
  });
}

/**
 * Durable `asset_index_{SYM}` + single-flight cold miss. Warm hit serves the snapshot; a prior-segment hit
 * also schedules a background rebuild for the current 15m segment.
 * Chart range APIs use stock-style HOT cache via `getIndexChartPoints`.
 */
export async function loadIndexPageInitialData(routeSymbol: string): Promise<IndexPageInitialData> {
  const sym = routeSymbol.trim().toUpperCase();
  if (!sym) return emptyPayload("");
  if (isSingleAssetMode()) return emptyPayload(sym);
  const page = await loadIndexPageInitialDataFromSnapshot(sym);
  if (page.routeSymbol !== sym) return page;
  return overlayIndexPageLive1D(page, new Date());
}

async function loadIndexPageInitialDataFromSnapshot(sym: string): Promise<IndexPageInitialData> {

  const segment = getRouteAssetPageCacheSegment("index");
  const cachedHit = await readRouteAssetPageSnapshot<IndexPageInitialData>("index", sym, segment, {
    allowStale: true,
  });

  if (cachedHit?.payload?.routeSymbol?.trim().toUpperCase() === sym) {
    if (!cachedHit.exactSegment) scheduleIndexSnapshotRefresh(sym, segment);
    return cachedHit.payload;
  }

  const snapKey = routeAssetPageSnapshotKey("index", sym);
  if (!snapKey) return emptyPayload(sym);

  type Hit = { payload: IndexPageInitialData; exactSegment: boolean };

  const page = await runColdMissSingleFlight<IndexPageInitialData, Hit>({
    tryAcquire: (ownerId) =>
      tryAcquireAssetRebuildLease(snapKey, segment, ownerId, ASSET_REBUILD_LEASE_TTL_SEC),
    release: (ownerId) => releaseAssetRebuildLease(snapKey, segment, ownerId),
    markFailed: (ownerId) => failAssetRebuildLease(snapKey, segment, ownerId),
    newOwnerId: newAssetRebuildLeaseOwner,
    loadUncached: () => loadIndexPageInitialDataUncached(sym),
    persistSnapshot: async (fresh) => {
      const res = await upsertRouteAssetPageSnapshot("index", sym, segment, fresh);
      return res.ok ? { ok: true } : { ok: false, reason: res.reason };
    },
    readSnapshot: () =>
      readRouteAssetPageSnapshot<IndexPageInitialData>("index", sym, segment, { allowStale: true }),
    isUsableHit: (hit) => hit?.payload?.routeSymbol?.trim().toUpperCase() === sym,
    pageFromSnapshot: async (hit) => hit.payload,
    fallbackPage: () => emptyPayload(sym),
    sleep: sleepMs,
    now: () => Date.now(),
    waiterMaxMs: ASSET_REBUILD_WAITER_MAX_MS,
    pollMs: ASSET_REBUILD_WAITER_POLL_MS,
  });

  return page ?? emptyPayload(sym);
}
