"use client";

import {
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  useTransition,
  type ReactNode,
} from "react";
import type { CompanyPick } from "@/components/charting/company-picker";
import dynamic from "next/dynamic";
import { usePathname, useRouter, type ReadonlyURLSearchParams } from "next/navigation";
import { AssetPageTopLoader } from "@/components/layout/asset-page-top-loader";
import { SearchParamsBridge } from "@/components/navigation/search-params-bridge";
import type { ChartDisplayState } from "@/components/chart/PriceChart";
import { PriceChart } from "@/components/chart/PriceChart";
import { AssetChartSkeleton } from "@/components/ui/chart-skeleton";
import type { StockDetailHeaderMeta } from "@/lib/market/stock-header-meta";
import type { ChartingMetricId } from "@/lib/market/stock-charting-metrics";
import type { StockDetailTabId } from "@/lib/stock/stock-detail-tab";
import { prefetchStockEarningsTabPayload } from "@/lib/market/stock-earnings-tab-client";
import { prefetchStockInsiderTransactions } from "@/lib/market/stock-insiders-tab-client";
import { prefetchStockTargetPricePayload } from "@/lib/market/stock-target-price-client";
import { parseStockDetailTabQuery } from "@/lib/stock/stock-detail-tab";
import { coerceStockDetailTabForEtf, isStockDetailEtf, normalizeStockDetailTab } from "@/lib/stock/stock-etf";
import { clearPendingAssetShellIfMatch } from "@/lib/navigation/pending-asset-shell";
import { AssetPortfolioHoldingsTab } from "@/components/portfolio/asset-portfolio-holdings-tab";
import { EtfHoldingsTable } from "@/components/stock/etf-holdings-table";
import { EtfKeyStats } from "@/components/stock/etf-key-stats";
import { StockDetailTabNav } from "./stock-detail-tab-nav";
import { useRegisterStockDetailTabHost } from "./stock-detail-tab-host-context";
import { MultichartsTabSkeleton } from "@/components/stock/stock-multicharts-tab-skeleton";
import { StockFinancialsTabSkeleton } from "@/components/stock/stock-financials-tab-skeleton";
import { StockEarningsTabLoading } from "@/components/stock/stock-earnings-tab-loading";
import { StockPeersTabSkeleton } from "@/components/stock/stock-peers-tab-skeleton";
import { StockInsidersTab } from "./stock-insiders-tab";
import { StockProfileTab } from "./stock-profile-tab";
import { StockSuperinvestorsTab } from "./stock-superinvestors-tab";
import { StockBreadcrumbs } from "./stock-breadcrumbs";
import { StockHeader } from "./stock-header";
import { ChartTypeToggle, type ChartType } from "@/components/chart/chart-type-toggle";
import { StockCandleChart } from "@/components/chart/stock-candle-chart";
import { prefetchChartJsonOnIntent } from "@/lib/chart/client-chart-json-cache";
import { ChartControls } from "./chart-controls";
import { MiniTable } from "./mini-table";
import { StockComparePicker } from "./stock-compare-picker";
import { StockCompareReturnChart } from "./stock-compare-return-chart";
import { StockOverviewMetricActionsProvider } from "./stock-overview-below-fold";
import { StockOverviewBelowFoldSkeleton } from "./stock-overview-below-fold-skeleton";
import { KeyStatsMetricChartModal } from "./key-stats-metric-chart-modal";
import { StockDrawdownChartModal } from "./stock-drawdown-chart-modal";
import { topbarSquircleIconClass } from "@/components/design-system/topbar-control-classes";
import { ChartScreenshotDownloadModal } from "@/components/chart/chart-screenshot-download-modal";
import type { ChartScreenshotSnapshot } from "@/lib/chart/chart-screenshot-types";
import { Download } from "@/lib/icons";
import type { StockChartPoint } from "@/lib/market/stock-chart-types";
import {
  revalidateChartingFundamentalsSeriesCached,
  seedChartingFundamentalsSeriesCache,
} from "@/lib/charting/charting-fundamentals-client-cache";
import type { StockPageInitialData } from "@/lib/market/stock-page-initial-data";
import type { StockPerformance } from "@/lib/market/stock-performance-types";
import type { StockExtendedHoursHeader } from "@/lib/market/stock-extended-hours-header-types";
import { isUsListedStockHeaderMeta } from "@/lib/market/stock-header-meta";
import type { StockChartRange, StockChartSeries } from "@/lib/market/stock-chart-types";
import { mergeClosedMarketOverviewHeader, mergeSessionHeaderWithPerformanceSpot } from "@/lib/chart/merge-session-header-with-performance-spot";
import { changePctFromPrior, reconcilePriceChangePair } from "@/lib/chart/reconcile-price-change";
import { useMobileSheet } from "@/lib/layout/use-mobile-sheet";
import { cn } from "@/lib/utils";
import {
  ASSET_BREADCRUMB_CARD_CLASS,
  ASSET_HERO_CARD_CLASS,
  ASSET_HERO_OFFSCREEN_DESKTOP_CLASS,
  ASSET_PAGE_SHELL_CLASS,
  OVERVIEW_PAGE_SECTIONS_STACK_CLASS,
} from "@/components/design-system/card-surface-styles";
import { priorSessionDayChangeFromPerformance } from "@/lib/market/prior-session-day-change";
import {
  getUsEquityMarketSession,
  isUsEquityExtendedHoursHeaderEligible,
  lastUsRegularSessionCloseUnix,
  usEquityTodayRegularSessionComplete,
} from "@/lib/market/us-equity-market-session";
import {
  isUsEquityHeaderAtCloseMode,
  isUsEquityLiveRegularSession,
} from "@/lib/market/us-equity-live-session";
import {
  STOCK_1D_LIVE_PRICE_POLL_MS,
  STOCK_1D_LIVE_WS_PRICE_POLL_MS,
} from "@/lib/chart/stock-live-poll-intervals";
import {
  usesStock1DLiveFormingSessionChart,
  usesStock1DLiveTiingoRthChart,
  usesStock1DLiveWsMinutePipeline,
  usesStock1DLiveWsPostMarketChart,
} from "@/lib/market/stock-1d-live-minute-chart-tickers";
import {
  ingestEquityLiveQuote,
  useLiveEquityQuote,
} from "@/lib/market/use-equity-live-quotes";
import {
  isStock1DMultiSessionShowingCompletedDay,
  usesStock1DMultiSessionChart,
} from "@/lib/market/stock-1d-multi-session";
import {
  stockPageSsrHasLiveSpotSeed,
  stockPageSsrHasPerformanceSeed,
} from "@/lib/market/stock-page-ssr-live-seed";
import {
  formatAssetChartTimestamp,
  formatStockHeaderAtClosePeriodLabel,
  formatStockHeaderSessionPeriodLabel,
  STOCK_DISPLAY_TZ,
} from "@/lib/market/chart-timestamp-format";
import { WATCHLIST_MUTATED_EVENT } from "@/lib/watchlist/constants";

/** Client-only: avoids SSR/client HTML drift for this tab (charts + evolving layout). */
const StockMultichartsTab = dynamic(
  () => import("./stock-multicharts-tab").then((m) => m.StockMultichartsTab),
  { ssr: false, loading: () => <MultichartsTabSkeleton /> },
);

const StockFinancialsTab = dynamic(
  () => import("./stock-financials-tab").then((m) => m.StockFinancialsTab),
  {
    ssr: false,
    loading: () => <StockFinancialsTabSkeleton />,
  },
);

const StockEarningsTab = dynamic(
  () => import("./stock-earnings-tab").then((m) => m.StockEarningsTab),
  { loading: () => <StockEarningsTabLoading /> },
);

const StockTargetPriceTab = dynamic(
  () => import("./stock-target-price-tab").then((m) => m.StockTargetPriceTab),
  {
    loading: () => (
      <div className="w-full min-w-0 space-y-3">
        <div className="h-40 w-full animate-pulse rounded-2xl bg-surface-muted" />
        <div className="h-32 w-full animate-pulse rounded-2xl bg-surface-muted" />
      </div>
    ),
  },
);

const StockRatingTab = dynamic(
  () => import("./rating/stock-rating-tab").then((m) => m.StockRatingTab),
  { ssr: false, loading: () => <div className="h-[600px] w-full animate-pulse rounded-2xl bg-surface-muted" /> },
);

const StockPeersTab = dynamic(
  () => import("./stock-peers-tab").then((m) => m.StockPeersTab),
  {
    ssr: false,
    loading: () => <StockPeersTabSkeleton />,
  },
);

const EMPTY_CHART_DISPLAY: ChartDisplayState = {
  loading: true,
  empty: true,
  displayPrice: null,
  displayChangePct: null,
  displayChangeAbs: null,
  selectionChangeAbs: null,
  selectionChangePct: null,
  isHovering: false,
  selectionActive: false,
  periodLabelOverride: null,
  priceTimestampLabel: null,
  scrubPeriodLabel: null,
  sessionPhaseLabel: null,
};

function chartDisplayStateEqual(a: ChartDisplayState, b: ChartDisplayState): boolean {
  return (
    a.loading === b.loading &&
    a.empty === b.empty &&
    a.displayPrice === b.displayPrice &&
    a.displayChangePct === b.displayChangePct &&
    a.displayChangeAbs === b.displayChangeAbs &&
    a.selectionChangeAbs === b.selectionChangeAbs &&
    a.selectionChangePct === b.selectionChangePct &&
    a.isHovering === b.isHovering &&
    a.selectionActive === b.selectionActive &&
    a.periodLabelOverride === b.periodLabelOverride &&
    a.priceTimestampLabel === b.priceTimestampLabel &&
    a.scrubPeriodLabel === b.scrubPeriodLabel &&
    a.sessionPhaseLabel === b.sessionPhaseLabel
  );
}

function stockHeaderMetaIsIncomplete(meta: StockDetailHeaderMeta | null): boolean {
  if (!meta) return true;
  return !meta.exchange?.trim() && !meta.sector?.trim() && !meta.industry?.trim();
}

function buildInitialSessionHeaderUi(
  data: StockPageInitialData | null | undefined,
  routeTicker: string,
): ChartDisplayState {
  if (data?.ticker !== routeTicker.trim().toUpperCase()) return EMPTY_CHART_DISPLAY;
  const clockLive = getUsEquityMarketSession(new Date()) === "regular";
  const liveRegularSessionActive = clockLive || (data.liveRegularSessionActive ?? false);
  const headerLiveSpotUsd = isUsEquityLiveRegularSession(new Date(), liveRegularSessionActive)
    ? data.headerLiveSpotUsd
    : null;
  const headerPriorCloseUsd = isUsEquityLiveRegularSession(new Date(), liveRegularSessionActive)
    ? data.headerPriorCloseUsd
    : null;
  return mergeSessionHeaderWithPerformanceSpot(
    EMPTY_CHART_DISPLAY,
    data.performance,
    "price",
    headerLiveSpotUsd,
    new Date(),
    headerPriorCloseUsd,
  );
}

/** Offscreen mount so lightweight-charts + `onDisplayChange` stay active without affecting layout. */
const OFFSCREEN_PRICE_CHART =
  "pointer-events-none fixed left-0 top-0 -z-10 h-[320px] w-[min(1200px,calc(100vw-2rem))] -translate-x-[120vw] opacity-0 sm:w-[min(1200px,calc(100vw-4.5rem))]";

function initialTabsMounted(tab: StockDetailTabId): Record<StockDetailTabId, boolean> {
  return {
    overview: tab === "overview",
    rating: tab === "rating",
    financials: tab === "financials",
    earnings: tab === "earnings",
    multicharts: tab === "multicharts",
    "target-price": tab === "target-price",
    insiders: tab === "insiders",
    superinvestors: tab === "superinvestors",
    charting: tab === "charting",
    peers: tab === "peers",
    holdings: tab === "holdings",
    "etf-holdings": tab === "etf-holdings",
    profile: tab === "profile",
  };
}

function parseStockHeaderMetaPayload(json: {
  fullName?: unknown;
  logoUrl?: unknown;
  exchange?: unknown;
  countryIso?: unknown;
  sector?: unknown;
  industry?: unknown;
  earningsDateDisplay?: unknown;
  watchlistCount?: unknown;
  screenerRank?: unknown;
}): StockDetailHeaderMeta {
  return {
    fullName: typeof json.fullName === "string" ? json.fullName : null,
    logoUrl: typeof json.logoUrl === "string" ? json.logoUrl : null,
    exchange: typeof json.exchange === "string" ? json.exchange : null,
    countryIso: typeof json.countryIso === "string" ? json.countryIso : null,
    sector: typeof json.sector === "string" ? json.sector : null,
    industry: typeof json.industry === "string" ? json.industry : null,
    earningsDateDisplay: typeof json.earningsDateDisplay === "string" ? json.earningsDateDisplay : null,
    watchlistCount: typeof json.watchlistCount === "number" ? json.watchlistCount : null,
    screenerRank: typeof json.screenerRank === "number" && Number.isFinite(json.screenerRank) ? json.screenerRank : null,
  };
}

export function StockPageContent({
  routeTicker,
  initialPageData,
  initialActiveTab = "overview",
  initialChartingMetric: _initialChartingMetric = null,
  overviewBelowFold = null,
  earningsPanel = null,
}: {
  routeTicker?: string;
  initialPageData?: StockPageInitialData | null;
  /** From server `searchParams.tab` — `useSearchParams()` is often empty during SSR; this keeps the first paint aligned. */
  initialActiveTab?: StockDetailTabId;
  /** From server `searchParams.metric` — avoids hydration drift on Charting deep links. */
  initialChartingMetric?: string | null;
  /** Server-streamed KI / key stats / news (nested Suspense). */
  overviewBelowFold?: ReactNode;
  /** Deep-link earnings: streamed preview via nested Suspense (null on overview / client tab switch). */
  earningsPanel?: ReactNode;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const prevTickerRef = useRef<string | null>(null);
  /** Serialized query from `SearchParamsBridge` — null until the bridge mounts. */
  const [clientQuery, setClientQuery] = useState<string | null>(null);

  const [range, setRange] = useState<StockChartRange>(
    () => initialPageData?.chart?.range ?? "1D",
  );
  const [chartSeries, setChartSeries] = useState<StockChartSeries>("price");
  const [chartType, setChartType] = useState<ChartType>("line");
  const [comparePicks, setComparePicks] = useState<CompanyPick[]>([]);
  const chartSeriesBeforeCompareRef = useRef<StockChartSeries>("price");
  const comparePicksRef = useRef<CompanyPick[]>([]);
  comparePicksRef.current = comparePicks;
  const ticker = (routeTicker?.trim() ? routeTicker.trim() : "AAPL").toUpperCase();
  const pageDataReady = initialPageData?.ticker === ticker;

  useEffect(() => {
    if (pageDataReady) clearPendingAssetShellIfMatch("stock", ticker);
  }, [pageDataReady, ticker]);

  /** URL tab from the client router — applied after mount so the first paint matches SSR (`initialActiveTab`). */
  const [searchSyncedTab, setSearchSyncedTab] = useState<StockDetailTabId | null>(null);
  const [tabsMounted, setTabsMounted] = useState<Record<StockDetailTabId, boolean>>(() =>
    initialTabsMounted(initialActiveTab),
  );

  const ratingFocusDate = useMemo(() => {
    if (clientQuery === null) return null;
    const raw = new URLSearchParams(clientQuery).get("ratingDate");
    return raw && /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : null;
  }, [clientQuery]);

  const onSearchParamsChange = useCallback((params: ReadonlyURLSearchParams) => {
    setClientQuery(params.toString());
  }, []);

  useEffect(() => {
    if (clientQuery === null) return;
    const params = new URLSearchParams(clientQuery);
    const raw = parseStockDetailTabQuery(params.get("tab")) ?? initialActiveTab;
    queueMicrotask(() => {
      setSearchSyncedTab(raw);
      setTabsMounted((m) => ({ ...m, [raw]: true }));
    });
  }, [clientQuery, initialActiveTab]);

  const serverHeader =
    initialPageData?.ticker === ticker ? initialPageData.headerMeta : null;
  const [headerMeta, setHeaderMeta] = useState<StockDetailHeaderMeta | null>(serverHeader);
  const [headerMetaLoading, setHeaderMetaLoading] = useState(!serverHeader);

  const serverIsEtf = initialPageData?.ticker === ticker ? initialPageData.isEtf : false;
  const isEtf = useMemo(
    () => serverIsEtf || isStockDetailEtf(ticker, headerMeta),
    [serverIsEtf, ticker, headerMeta],
  );

  const urlTab: StockDetailTabId = useMemo(() => {
    const raw = searchSyncedTab ?? initialActiveTab;
    return normalizeStockDetailTab(raw, isEtf);
  }, [searchSyncedTab, initialActiveTab, isEtf]);

  const [displayTab, setDisplayTab] = useState<StockDetailTabId>(() =>
    normalizeStockDetailTab(initialActiveTab, serverIsEtf),
  );
  const [, startTabTransition] = useTransition();

  useEffect(() => {
    setDisplayTab(urlTab);
    setTabsMounted((m) => ({ ...m, [urlTab]: true }));
  }, [urlTab]);

  const refetchHeaderMeta = useCallback(async (opts?: { silent?: boolean }) => {
    if (!opts?.silent) setHeaderMetaLoading(true);
    try {
      const res = await fetch(`/api/stocks/${encodeURIComponent(ticker)}/header-meta`, { cache: "no-store" });
      if (!res.ok) {
        setHeaderMeta(null);
        return;
      }
      const json = (await res.json()) as Parameters<typeof parseStockHeaderMetaPayload>[0];
      setHeaderMeta(parseStockHeaderMetaPayload(json));
    } catch {
      setHeaderMeta(null);
    } finally {
      setHeaderMetaLoading(false);
    }
  }, [ticker]);

  useEffect(() => {
    // Keep header meta stable after navigation (SSR provides it).
    // Only refetch when the watchlist mutates for this ticker.
    if (initialPageData?.ticker === ticker && initialPageData.headerMeta) {
      setHeaderMeta(initialPageData.headerMeta);
      setHeaderMetaLoading(false);
      return;
    }
    setHeaderMeta(serverHeader);
    setHeaderMetaLoading(!serverHeader);
  }, [ticker, initialPageData?.ticker, initialPageData?.headerMeta, serverHeader]);

  useEffect(() => {
    if (!stockHeaderMetaIsIncomplete(serverHeader)) return;
    void refetchHeaderMeta({ silent: Boolean(serverHeader) });
  }, [ticker, serverHeader, refetchHeaderMeta]);

  useEffect(() => {
    const onMut = (e: Event) => {
      const t = (e as CustomEvent<{ ticker?: string }>).detail?.ticker?.trim().toUpperCase();
      if (t && t === ticker) void refetchHeaderMeta();
    };
    window.addEventListener(WATCHLIST_MUTATED_EVENT, onMut);
    return () => window.removeEventListener(WATCHLIST_MUTATED_EVENT, onMut);
  }, [ticker, refetchHeaderMeta]);

  useEffect(() => {
    if (prevTickerRef.current === null) {
      prevTickerRef.current = ticker;
      return;
    }
    if (prevTickerRef.current !== ticker) {
      prevTickerRef.current = ticker;
      router.replace(pathname, { scroll: false });
    }
  }, [ticker, pathname, router]);

  useEffect(() => {
    if (comparePicksRef.current.length > 0) {
      setChartSeries(chartSeriesBeforeCompareRef.current);
    }
    setComparePicks([]);
    setRange("1D");
  }, [ticker]);

  const onAddComparePick = useCallback(
    (pick: CompanyPick) => {
      const sym = pick.symbol.trim().toUpperCase();
      if (sym === ticker) return;
      setComparePicks((cur) => {
        if (cur.some((c) => c.symbol.trim().toUpperCase() === sym)) return cur;
        if (cur.length === 0) chartSeriesBeforeCompareRef.current = chartSeries;
        return [...cur, { symbol: sym, name: pick.name?.trim() || sym }];
      });
      setChartSeries("return");
    },
    [chartSeries, ticker],
  );

  const onRemoveComparePick = useCallback((symbol: string) => {
    const sym = symbol.trim().toUpperCase();
    setComparePicks((cur) => {
      const next = cur.filter((c) => c.symbol.trim().toUpperCase() !== sym);
      if (next.length === 0) {
        queueMicrotask(() => setChartSeries(chartSeriesBeforeCompareRef.current));
      }
      return next;
    });
  }, []);

  useEffect(() => {
    if (!isEtf || clientQuery === null) return;
    const params = new URLSearchParams(clientQuery);
    const tabParam = params.get("tab");
    if (!tabParam) return;
    const parsed = parseStockDetailTabQuery(tabParam);
    if (!parsed) return;
    const coerced = coerceStockDetailTabForEtf(parsed);
    if (coerced === parsed) return;
    if (coerced === "overview") {
      params.delete("tab");
      params.delete("metric");
    } else {
      params.set("tab", coerced);
      params.delete("metric");
    }
    const q = params.toString();
    router.replace(q ? `${pathname}?${q}` : pathname, { scroll: false });
  }, [isEtf, clientQuery, pathname, router]);

  const setTabInUrl = useCallback(
    (tab: StockDetailTabId) => {
      const next = isEtf ? coerceStockDetailTabForEtf(tab) : tab;
      const params = new URLSearchParams(
        typeof window !== "undefined" ? window.location.search.replace(/^\?/, "") : (clientQuery ?? ""),
      );
      if (next === "overview") {
        params.delete("tab");
        params.delete("metric");
      } else {
        params.set("tab", next);
        params.delete("metric");
      }
      const q = params.toString();
      router.replace(q ? `${pathname}?${q}` : pathname, { scroll: false });
    },
    [pathname, router, clientQuery, isEtf],
  );

  const handleTabChange = useCallback(
    (tab: StockDetailTabId) => {
      const next = isEtf ? coerceStockDetailTabForEtf(tab) : tab;
      if (next === displayTab) return;
      // Warm data before mounting heavy tabs so the skeleton is usually skipped.
      if (next === "earnings") prefetchStockEarningsTabPayload(ticker, true);
      if (next === "insiders") prefetchStockInsiderTransactions(ticker);
      if (next === "target-price") prefetchStockTargetPricePayload(ticker);
      setDisplayTab(next);
      setTabsMounted((m) => ({ ...m, [next]: true }));
      startTabTransition(() => setTabInUrl(next));
    },
    [displayTab, isEtf, setTabInUrl, ticker],
  );

  const handleTabIntent = useCallback(
    (tab: StockDetailTabId) => {
      if (tab === "earnings") prefetchStockEarningsTabPayload(ticker, true);
      if (tab === "insiders") prefetchStockInsiderTransactions(ticker);
      if (tab === "target-price") prefetchStockTargetPricePayload(ticker);
    },
    [ticker],
  );

  useRegisterStockDetailTabHost(displayTab, handleTabChange, isEtf);

  useEffect(() => {
    if (displayTab === "earnings" || isEtf) return;
    // Idle warm: Earnings preview only (no SEC/IR), plus cheap cached Target Price.
    const run = () => {
      prefetchStockEarningsTabPayload(ticker, true);
      prefetchStockTargetPricePayload(ticker);
    };
    if (typeof requestIdleCallback === "function") {
      const id = requestIdleCallback(run, { timeout: 4000 });
      return () => cancelIdleCallback(id);
    }
    const id = window.setTimeout(run, 2000);
    return () => window.clearTimeout(id);
  }, [ticker, displayTab, isEtf]);

  const [revenueProfitModalMetric, setRevenueProfitModalMetric] = useState<ChartingMetricId | null>(null);
  const openRevenueProfitMetricModal = useCallback((metricId: ChartingMetricId) => {
    setRevenueProfitModalMetric(metricId);
  }, []);
  const [drawdownChartOpen, setDrawdownChartOpen] = useState(false);
  const openDrawdownChart = useCallback(() => {
    setDrawdownChartOpen(true);
  }, []);

  const fundamentalsModalAnnual = useMemo(
    () => (initialPageData?.ticker === ticker ? initialPageData.fundamentalsSeriesAnnual : undefined),
    [initialPageData, ticker],
  );
  const fundamentalsModalQuarterly = useMemo(
    () => (initialPageData?.ticker === ticker ? initialPageData.fundamentalsSeriesQuarterly : undefined),
    [initialPageData, ticker],
  );
  const fundamentalsModalTtm = useMemo(
    () => (initialPageData?.ticker === ticker ? initialPageData.fundamentalsTtmPoint : null),
    [initialPageData, ticker],
  );

  /** Same fundamentals-series cache as Charting — Key Stats modals (Yield, Revenue, …) read without a loading flash. */
  useEffect(() => {
    const hasAnnualSeed = (fundamentalsModalAnnual?.length ?? 0) > 0;
    const hasQuarterlySeed = (fundamentalsModalQuarterly?.length ?? 0) > 0;
    if (hasAnnualSeed) {
      seedChartingFundamentalsSeriesCache(ticker, "annual", fundamentalsModalAnnual!, fundamentalsModalTtm);
    }
    if (hasQuarterlySeed) {
      seedChartingFundamentalsSeriesCache(ticker, "quarterly", fundamentalsModalQuarterly!);
    }
    // SSR already fetched these — avoid immediate revalidate (2 API round-trips + SEC backfill per visit).
    if (!hasAnnualSeed) void revalidateChartingFundamentalsSeriesCached(ticker, "annual");
    if (!hasQuarterlySeed) void revalidateChartingFundamentalsSeriesCached(ticker, "quarterly");
  }, [ticker, fundamentalsModalAnnual, fundamentalsModalQuarterly, fundamentalsModalTtm]);

  /** Hidden 1D price chart — drives header on non-overview tabs (today / live spot). */
  const [sessionHeaderUi, setSessionHeaderUi] = useState<ChartDisplayState>(() =>
    buildInitialSessionHeaderUi(initialPageData, ticker),
  );
  const onSessionHeaderDisplay = useCallback((s: ChartDisplayState) => {
    setSessionHeaderUi((prev) => {
      const next: ChartDisplayState = { ...s };
      if (s.loading && prev.displayPrice != null && !s.selectionActive) {
        next.loading = false;
        next.displayPrice = s.displayPrice ?? prev.displayPrice;
        next.displayChangeAbs = s.displayChangeAbs ?? prev.displayChangeAbs;
        next.displayChangePct = s.displayChangePct ?? prev.displayChangePct;
      }
      if (next.priceTimestampLabel == null && prev.priceTimestampLabel != null) {
        next.priceTimestampLabel = prev.priceTimestampLabel;
      }
      return chartDisplayStateEqual(prev, next) ? prev : next;
    });
  }, []);

  /** Visible overview chart — drives header metric + range on Overview (price / market cap / return). */
  const [overviewHeaderUi, setOverviewHeaderUi] = useState<ChartDisplayState | null>(null);
  const onOverviewHeaderDisplay = useCallback((s: ChartDisplayState) => {
    setOverviewHeaderUi((prev) => {
      const next: ChartDisplayState = { ...s };
      if (s.loading && prev?.displayPrice != null && !s.selectionActive) {
        next.loading = false;
        next.displayPrice = s.displayPrice ?? prev.displayPrice;
        next.displayChangeAbs = s.displayChangeAbs ?? prev.displayChangeAbs;
        next.displayChangePct = s.displayChangePct ?? prev.displayChangePct;
      }
      if (next.priceTimestampLabel == null && prev?.priceTimestampLabel != null) {
        next.priceTimestampLabel = prev.priceTimestampLabel;
      }
      if (prev && chartDisplayStateEqual(prev, next)) return prev;
      return next;
    });
  }, []);

  useEffect(() => {
    setSessionHeaderUi(buildInitialSessionHeaderUi(initialPageData, ticker));
    setOverviewHeaderUi(null);
  }, [ticker, initialPageData]);

  useEffect(() => {
    // Keep price header when toggling Price / Market Cap / Return — only range changes reset it.
    setOverviewHeaderUi(null);
  }, [range]);

  const performanceFromServer = useMemo(
    (): StockPerformance | null =>
      initialPageData?.ticker === ticker ? (initialPageData.performance ?? null) : null,
    [initialPageData, ticker],
  );

  const [performanceClient, setPerformanceClient] = useState<StockPerformance | null>(null);

  const [regularSessionClock, setRegularSessionClock] = useState(0);
  useEffect(() => {
    const tick = () => setRegularSessionClock((n) => n + 1);
    if (getUsEquityMarketSession(new Date()) !== "regular") return;
    tick();
    const id = window.setInterval(tick, 1_000);
    return () => window.clearInterval(id);
  }, [ticker]);

  /** Phase 7: intraday-aligned spot; client poll refines SSR `headerLiveSpotUsd` for signed-in users. */
  const [headerLiveSpotClient, setHeaderLiveSpotClient] = useState<number | null>(null);
  const [headerPriorCloseClient, setHeaderPriorCloseClient] = useState<number | null>(null);
  const [headerQuoteAtSec, setHeaderQuoteAtSec] = useState(() => Math.floor(Date.now() / 1000));
  /** Crypto-style quote metadata — tip/sparkline pins when `source` is live tape (not stale). */
  const [headerLiveQuote, setHeaderLiveQuote] = useState<{
    quotedAtSec: number | null;
    source: string | null;
    stale: boolean;
  } | null>(null);

  // Register focused ticker with the shared equity tip batch so watchlist/screener reuse it.
  const sharedEquityTip = useLiveEquityQuote(ticker, true);

  useEffect(() => {
    setHeaderLiveSpotClient(null);
    setHeaderPriorCloseClient(null);
    setHeaderQuoteAtSec(Math.floor(Date.now() / 1000));
    setHeaderLiveQuote(null);
  }, [ticker]);

  const liveRegularSessionActive = useMemo(() => {
    // Trust the regular-hours clock on the client — SSR may have cached a false holiday flag
    // from missing EODHD 1m intraday during the live session.
    return getUsEquityMarketSession(new Date()) === "regular";
  }, [regularSessionClock]);

  // Apply a fresher shared-store tip when the batch beats the local poll (monotonic).
  useEffect(() => {
    if (!sharedEquityTip || sharedEquityTip.stale) return;
    if (!isUsEquityLiveRegularSession(new Date(), liveRegularSessionActive)) return;
    const sharedTs = sharedEquityTip.quotedAtSec;
    const localTs = headerLiveQuote?.quotedAtSec ?? null;
    if (sharedTs == null) return;
    if (localTs != null && sharedTs <= localTs) return;
    if (!(sharedEquityTip.price > 0)) return;
    setHeaderLiveSpotClient(sharedEquityTip.price);
    setHeaderLiveQuote({
      quotedAtSec: sharedTs,
      source: sharedEquityTip.source,
      stale: sharedEquityTip.stale,
    });
    setHeaderQuoteAtSec(sharedTs);
    if (sharedEquityTip.previousClose != null && sharedEquityTip.previousClose > 0) {
      setHeaderPriorCloseClient(sharedEquityTip.previousClose);
    }
  }, [sharedEquityTip, liveRegularSessionActive, headerLiveQuote?.quotedAtSec]);

  const chartLiveSessionMinute = useMemo(() => {
    if (range !== "1D") return false;
    // JPM/TSLA: multi-session 12a–8p chart owns 1D (not the RTH WS minute pin).
    if (usesStock1DMultiSessionChart(ticker)) return false;
    const now = new Date();
    if (usesStock1DLiveWsMinutePipeline(ticker, now)) return true;
    if (usesStock1DLiveTiingoRthChart(ticker, now)) return true;
    if (usesStock1DLiveWsPostMarketChart(ticker, now)) return true;
    if (initialPageData?.chart?.liveSessionMinute != null) {
      return initialPageData.chart.liveSessionMinute;
    }
    return usesStock1DLiveFormingSessionChart(ticker, now);
  }, [range, ticker, initialPageData?.chart?.liveSessionMinute, regularSessionClock]);

  const atCloseHeaderMode = useMemo(
    () => isUsEquityHeaderAtCloseMode(new Date(), liveRegularSessionActive),
    [liveRegularSessionActive, regularSessionClock],
  );

  const showExtendedHoursHeader = useMemo(
    () =>
      comparePicks.length === 0 &&
      isUsListedStockHeaderMeta(headerMeta) &&
      isUsEquityExtendedHoursHeaderEligible(new Date(), liveRegularSessionActive),
    [comparePicks.length, headerMeta, liveRegularSessionActive, regularSessionClock],
  );

  const [extendedHoursQuote, setExtendedHoursQuote] = useState<StockExtendedHoursHeader | null>(null);
  /**
   * First EH fetch settled for this ticker (or EH not eligible). Until then, skeleton the
   * whole header price — otherwise we paint RTH close + "closed" then flip to AH tip.
   */
  const [extendedHoursReady, setExtendedHoursReady] = useState(() => !showExtendedHoursHeader);
  const extendedHoursBootstrappedTickerRef = useRef<string | null>(null);

  useEffect(() => {
    setExtendedHoursQuote(null);
    setExtendedHoursReady(false);
    extendedHoursBootstrappedTickerRef.current = null;
  }, [ticker]);

  useEffect(() => {
    const session = getUsEquityMarketSession(new Date());
    if (session === "closed") return;
    if (session === "regular" && !liveRegularSessionActive) return;
    let cancelled = false;
    const tick = async () => {
      if (typeof document !== "undefined" && document.hidden) return;
      try {
        const res = await fetch(`/api/stocks/${encodeURIComponent(ticker)}/live-price`, {
          credentials: "include",
          cache: "no-store",
        });
        if (!res.ok || cancelled) return;
        const json = (await res.json()) as {
          price?: unknown;
          previousClose?: unknown;
          quotedAtSec?: unknown;
          quotedAtInferred?: unknown;
          source?: unknown;
          stale?: unknown;
        };
        const p = json.price;
        const prev = json.previousClose;
        const quotedAtSec =
          typeof json.quotedAtSec === "number" && Number.isFinite(json.quotedAtSec)
            ? json.quotedAtSec
            : null;
        const source = typeof json.source === "string" ? json.source : null;
        const stale = json.stale === true;
        if (process.env.NODE_ENV === "development") {
          console.log("[header-live-spot]", ticker, {
            price: p,
            quotedAtSec,
            source,
            stale,
            ok: res.ok,
          });
        }
        if (
          isUsEquityLiveRegularSession(new Date(), liveRegularSessionActive) &&
          typeof p === "number" &&
          Number.isFinite(p) &&
          p > 0 &&
          !cancelled
        ) {
          // Shared store: monotonic merge so watchlist / screener see the same accepted tip.
          const accepted = source
            ? ingestEquityLiveQuote({
                symbol: ticker,
                assetClass: "equity",
                channel: "regular_live",
                price: p,
                previousClose:
                  typeof prev === "number" && Number.isFinite(prev) && prev > 0 ? prev : null,
                source,
                stale,
                quotedAtSec,
                quotedAtInferred: json.quotedAtInferred === true,
                currency: "USD",
              })
            : null;
          const applyPrice = accepted ? accepted.price : p;
          const applyQuotedAt = accepted ? accepted.quotedAtSec : quotedAtSec;
          const applySource = accepted ? accepted.source : source;
          const applyStale = accepted ? accepted.stale : stale;
          setHeaderLiveSpotClient(applyPrice);
          setHeaderLiveQuote({
            quotedAtSec: applyQuotedAt,
            source: applySource,
            stale: applyStale,
          });
          if (applyQuotedAt != null) setHeaderQuoteAtSec(applyQuotedAt);
        }
        if (typeof prev === "number" && Number.isFinite(prev) && prev > 0 && !cancelled) {
          setHeaderPriorCloseClient(prev);
        }
      } catch {
        /* ignore */
      }
    };
    const ssrSpotSeed =
      stockPageSsrHasLiveSpotSeed(initialPageData, ticker) &&
      getUsEquityMarketSession(new Date()) === "regular";
    // Crypto-style 5s for WS allowlist + tip=tiingo RTH; 15s for EODHD-backed quotes.
    const pollMs = usesStock1DLiveFormingSessionChart(ticker, new Date())
      ? STOCK_1D_LIVE_WS_PRICE_POLL_MS
      : STOCK_1D_LIVE_PRICE_POLL_MS;

    let id: number;
    if (ssrSpotSeed) {
      // SSR already seeded spot — wait for first poll interval.
      id = window.setInterval(tick, pollMs);
    } else {
      void tick();
      id = window.setInterval(tick, pollMs);
    }
    const onVisibility = () => {
      if (!document.hidden) void tick();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      cancelled = true;
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [ticker, liveRegularSessionActive, initialPageData]);

  // Prime minute-bar worker watch when SSR did not seed live spot.
  // Chart: PriceChart already loads 1D when snapshot points are empty — do not duplicate that EODHD path.
  useEffect(() => {
    if (!liveRegularSessionActive) return;

    const hasSpot = stockPageSsrHasLiveSpotSeed(initialPageData, ticker);
    if (hasSpot) return;

    const enc = encodeURIComponent(ticker);
    void fetch(`/api/stocks/${enc}/live-price`, {
      credentials: "include",
      cache: "no-store",
    }).catch(() => {});
  }, [ticker, liveRegularSessionActive, initialPageData]);

  useEffect(() => {
    setPerformanceClient(null);
    if (stockPageSsrHasPerformanceSeed(initialPageData, ticker)) {
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(`/api/stocks/${encodeURIComponent(ticker)}/performance`, {
          credentials: "include",
          cache: "no-store",
        });
        if (!res.ok || cancelled) return;
        const json = (await res.json()) as StockPerformance;
        if (!cancelled) setPerformanceClient(json);
      } catch {
        /* ignore */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [ticker, initialPageData]);

  const performanceForHeaderFallback = performanceFromServer ?? performanceClient;

  const headerLiveSpotForMerge = isUsEquityLiveRegularSession(new Date(), liveRegularSessionActive)
    ? (headerLiveSpotClient ??
        (initialPageData?.ticker === ticker ? (initialPageData.headerLiveSpotUsd ?? null) : null))
    : null;

  const headerPriorCloseForMerge =
    headerPriorCloseClient ??
    (initialPageData?.ticker === ticker ? (initialPageData.headerPriorCloseUsd ?? null) : null);

  /**
   * 1D dashed baseline = close of the session before the one on screen.
   * Pre (Dec 1) → Nov 30 At close ($413.73), not Nov 29 ($400 = that day's open basis).
   * Overnight completed-day chart → prior of that finished day (Nov 29 when showing Nov 30).
   */
  const chartPreviousCloseBaseline = useMemo(() => {
    const now = new Date();
    const day = priorSessionDayChangeFromPerformance(performanceForHeaderFallback, headerPriorCloseForMerge);

    if (usesStock1DMultiSessionChart(ticker)) {
      if (isStock1DMultiSessionShowingCompletedDay(now)) {
        const prior = day ? day.closePrice - day.changeAbs : null;
        return prior != null && Number.isFinite(prior) && prior > 0 ? prior : null;
      }
      // Forming pre / RTH / AH: last regular close ("At close").
      if (day?.closePrice && day.closePrice > 0) return day.closePrice;
      return headerPriorCloseForMerge != null && headerPriorCloseForMerge > 0 ? headerPriorCloseForMerge : null;
    }

    if (isUsEquityLiveRegularSession(now, liveRegularSessionActive)) {
      return headerPriorCloseForMerge != null && headerPriorCloseForMerge > 0 ? headerPriorCloseForMerge : null;
    }
    const prior = day ? day.closePrice - day.changeAbs : null;
    return prior != null && Number.isFinite(prior) && prior > 0 ? prior : null;
  }, [ticker, liveRegularSessionActive, headerPriorCloseForMerge, performanceForHeaderFallback]);

  /**
   * 1D sparkline / line tip — crypto-style: only when live-price is a live tape
   * (`ws` / `massive` / `yahoo` / `tiingo`). Post-market / completed multi-session still pins from
   * the extended-hours header quote so tip badge matches AH/pre price.
   */
  const headerTipOkForChart =
    !headerLiveQuote?.stale &&
    (headerLiveQuote?.source === "ws" ||
      headerLiveQuote?.source === "massive" ||
      headerLiveQuote?.source === "yahoo" ||
      headerLiveQuote?.source === "tiingo");

  const chartLiveSpotUsd = useMemo(() => {
    if (range !== "1D") return null;
    const now = new Date();
    // Product: 1D is regular-session only — never pin EH/overnight onto the chart.
    if (getUsEquityMarketSession(now) !== "regular") return null;
    if (usesStock1DMultiSessionChart(ticker)) {
      return headerTipOkForChart ? headerLiveSpotForMerge : null;
    }
    if (!chartLiveSessionMinute) return null;
    // WS allowlist, tip=tiingo RTH forming, or any forming-session gate — same accepted tip.
    if (
      usesStock1DLiveWsMinutePipeline(ticker, now) ||
      usesStock1DLiveTiingoRthChart(ticker, now) ||
      usesStock1DLiveFormingSessionChart(ticker, now)
    ) {
      return headerTipOkForChart ? headerLiveSpotForMerge : null;
    }
    return null;
  }, [
    chartLiveSessionMinute,
    range,
    ticker,
    headerTipOkForChart,
    headerLiveSpotForMerge,
    regularSessionClock,
  ]);

  /** Quote data time for the live tip pin — never fall back to wall clock (matches crypto). */
  const chartLiveQuotedAtSec = useMemo(() => {
    if (range !== "1D") return null;
    const now = new Date();
    if (getUsEquityMarketSession(now) !== "regular") return null;
    if (!chartLiveSessionMinute && !usesStock1DMultiSessionChart(ticker)) return null;
    if (
      usesStock1DMultiSessionChart(ticker) ||
      usesStock1DLiveWsMinutePipeline(ticker, now) ||
      usesStock1DLiveTiingoRthChart(ticker, now) ||
      usesStock1DLiveFormingSessionChart(ticker, now)
    ) {
      return headerTipOkForChart ? (headerLiveQuote?.quotedAtSec ?? null) : null;
    }
    return null;
  }, [
    chartLiveSessionMinute,
    range,
    ticker,
    headerTipOkForChart,
    headerLiveQuote?.quotedAtSec,
    regularSessionClock,
  ]);

  // RTH-only 1D: never extend the series with a post-market EH tail pin.
  const chartLivePostMarketTailTimeUnix = null as number | null;

  /** Overview Market Cap / Return never pin live share-price onto scaled series (MSFT-style prior session). */
  const overviewLiveSessionMinute = chartSeries === "price" ? chartLiveSessionMinute : false;
  const showCandles = chartType === "candles" && chartSeries === "price" && comparePicks.length === 0;
  const overviewLiveSpotUsd = chartSeries === "price" ? chartLiveSpotUsd : null;
  const overviewLiveQuotedAtSec = chartSeries === "price" ? chartLiveQuotedAtSec : null;
  const overviewLivePostMarketTailTimeUnix =
    chartSeries === "price" ? chartLivePostMarketTailTimeUnix : null;
  /**
   * Candles: RTH tip only. Extended-hours prints belong in the secondary header —
   * never pin them onto the regular-session 1D candle series.
   */
  const candleLiveSpotUsd = useMemo(() => {
    if (!showCandles) return null;
    if (getUsEquityMarketSession(new Date()) !== "regular") return null;
    return headerLiveSpotForMerge;
  }, [showCandles, headerLiveSpotForMerge, regularSessionClock]);
  const candleLiveQuotedAtSec = useMemo(() => {
    if (!showCandles) return null;
    if (getUsEquityMarketSession(new Date()) !== "regular") return null;
    return headerLiveQuote?.quotedAtSec ?? null;
  }, [showCandles, headerLiveQuote?.quotedAtSec, regularSessionClock]);

  const sessionSpotHeaderUi = useMemo(
    () =>
      mergeSessionHeaderWithPerformanceSpot(
        sessionHeaderUi,
        performanceForHeaderFallback,
        "price",
        headerLiveSpotForMerge,
        new Date(),
        headerPriorCloseForMerge,
      ),
    [headerLiveSpotForMerge, headerPriorCloseForMerge, performanceForHeaderFallback, sessionHeaderUi],
  );

  const initialSessionChartMemo = useMemo(
    () =>
      initialPageData?.ticker === ticker && initialPageData.chart.range === "1D"
        ? initialPageData.chart
        : null,
    [initialPageData, ticker],
  );

  const initialChartMemo = useMemo(
    () => (initialPageData?.ticker === ticker ? initialPageData.chart : null),
    [initialPageData, ticker],
  );

  const overviewDrivesHeader = comparePicks.length === 0;

  const overviewHeaderUiMerged = useMemo(() => {
    if (!overviewHeaderUi) return null;
    if (overviewHeaderUi.isHovering) return overviewHeaderUi;

    const closed = atCloseHeaderMode;

    if (closed) {
      if (range === "1D") {
        const priorSession = priorSessionDayChangeFromPerformance(
          performanceForHeaderFallback,
          headerPriorCloseForMerge,
        );
        if (priorSession) {
          return {
            ...overviewHeaderUi,
            loading: false,
            empty: false,
            displayPrice: priorSession.closePrice,
            displayChangeAbs: priorSession.changeAbs,
            displayChangePct: priorSession.changePct,
            selectionChangeAbs: null,
            selectionChangePct: null,
            isHovering: false,
          };
        }
      }
      return mergeClosedMarketOverviewHeader(
        overviewHeaderUi,
        performanceForHeaderFallback,
        "price",
      );
    }

    if (range === "1D") {
      return mergeSessionHeaderWithPerformanceSpot(
        overviewHeaderUi,
        performanceForHeaderFallback,
        "price",
        headerLiveSpotForMerge,
        new Date(),
        headerPriorCloseForMerge,
        false,
      );
    }
    return overviewHeaderUi;
  }, [
    headerLiveSpotForMerge,
    headerPriorCloseForMerge,
    overviewHeaderUi,
    performanceForHeaderFallback,
    range,
    atCloseHeaderMode,
    regularSessionClock,
  ]);

  const overviewHeaderFallback = useMemo(() => {
    const base = { ...EMPTY_CHART_DISPLAY, loading: true, empty: false };
    if (atCloseHeaderMode) {
      if (range === "1D") {
        const priorSession = priorSessionDayChangeFromPerformance(
          performanceForHeaderFallback,
          headerPriorCloseForMerge,
        );
        if (priorSession) {
          return {
            ...base,
            loading: false,
            empty: false,
            displayPrice: priorSession.closePrice,
            displayChangeAbs: priorSession.changeAbs,
            displayChangePct: priorSession.changePct,
          };
        }
      }
      return mergeClosedMarketOverviewHeader(base, performanceForHeaderFallback, "price");
    }
    if (range === "1D") {
      return mergeSessionHeaderWithPerformanceSpot(
        base,
        performanceForHeaderFallback,
        "price",
        headerLiveSpotForMerge,
        new Date(),
        headerPriorCloseForMerge,
        false,
      );
    }
    return base;
  }, [
    atCloseHeaderMode,
    headerLiveSpotForMerge,
    headerPriorCloseForMerge,
    performanceForHeaderFallback,
    range,
    regularSessionClock,
  ]);

  const chartUi = useMemo((): ChartDisplayState => {
    const raw = overviewDrivesHeader
      ? (overviewHeaderUiMerged ?? overviewHeaderFallback)
      : sessionSpotHeaderUi;

    const settled =
      raw.displayPrice != null && raw.loading ? { ...raw, loading: false } : raw;

    const liveRegularHeader = isUsEquityLiveRegularSession(new Date(), liveRegularSessionActive);
    if (
      liveRegularHeader &&
      headerLiveSpotForMerge != null &&
      Number.isFinite(headerLiveSpotForMerge) &&
      !settled.isHovering
    ) {
      return {
        ...settled,
        displayPrice: headerLiveSpotForMerge,
        priceTimestampLabel: formatAssetChartTimestamp(headerQuoteAtSec, {
          kind: "stock",
          timeZone: STOCK_DISPLAY_TZ,
        }),
      };
    }

    if (settled.priceTimestampLabel != null) return settled;

    const pts = overviewDrivesHeader
      ? initialChartMemo?.range === range
        ? initialChartMemo.points
        : null
      : initialSessionChartMemo?.points;

    if (!pts?.length || settled.displayPrice == null) return settled;
    const last = pts[pts.length - 1];
    if (!last || !Number.isFinite(last.time)) return settled;
    return {
      ...settled,
      priceTimestampLabel: formatAssetChartTimestamp(last.time, {
        kind: "stock",
        timeZone: last.timeZone,
      }),
    };
  }, [
    overviewDrivesHeader,
    overviewHeaderUiMerged,
    overviewHeaderFallback,
    sessionSpotHeaderUi,
    initialChartMemo,
    initialSessionChartMemo,
    range,
    liveRegularSessionActive,
    headerLiveSpotForMerge,
    headerQuoteAtSec,
    regularSessionClock,
  ]);

  const sessionCloseForExtendedHours =
    performanceForHeaderFallback?.price ?? chartUi.displayPrice ?? null;
  const sessionCloseForExtendedHoursRef = useRef(sessionCloseForExtendedHours);
  sessionCloseForExtendedHoursRef.current = sessionCloseForExtendedHours;

  useEffect(() => {
    if (!showExtendedHoursHeader) {
      setExtendedHoursQuote(null);
      setExtendedHoursReady(true);
      extendedHoursBootstrappedTickerRef.current = null;
      return;
    }

    let cancelled = false;
    const needsSkeleton = extendedHoursBootstrappedTickerRef.current !== ticker;
    if (needsSkeleton) setExtendedHoursReady(false);

    const load = async (opts?: { markReady?: boolean }) => {
      const shouldMarkReady = opts?.markReady !== false;
      if (typeof document !== "undefined" && document.hidden) {
        // Don't leave the header skeleton stuck if the first paint is in a background tab.
        if (shouldMarkReady && !cancelled) {
          extendedHoursBootstrappedTickerRef.current = ticker;
          setExtendedHoursReady(true);
        }
        return;
      }
      const params = new URLSearchParams();
      if (headerMeta?.exchange?.trim()) params.set("exchange", headerMeta.exchange.trim());
      if (headerMeta?.countryIso?.trim()) params.set("country", headerMeta.countryIso.trim());
      const close = sessionCloseForExtendedHoursRef.current;
      if (close != null && Number.isFinite(close) && close > 0) {
        params.set("close", String(close));
      }
      const qs = params.toString();

      try {
        const res = await fetch(
          `/api/stocks/${encodeURIComponent(ticker)}/extended-hours${qs ? `?${qs}` : ""}`,
          { credentials: "include", cache: "no-store" },
        );
        if (!res.ok || cancelled) return;
        const json = (await res.json()) as { quote?: StockExtendedHoursHeader | null };
        const quote = json.quote ?? null;
        if (!cancelled) setExtendedHoursQuote(quote);
        // Keep Phase 2.3 channels isolated: official close + active extended session.
        if (quote && !cancelled) {
          ingestEquityLiveQuote({
            symbol: ticker,
            assetClass: isEtf ? "etf" : "equity",
            channel: "official_close",
            price: quote.closePrice,
            previousClose:
              quote.closeChangeAbs != null ? quote.closePrice - quote.closeChangeAbs : null,
            source: "tiingo",
            quotedAtSec: Math.floor(Date.now() / 1000),
          });
          const hasPrint =
            quote.hasLiveExtendedPrint === true ||
            (quote.hasLiveExtendedPrint == null &&
              Math.abs(quote.extendedPrice - quote.closePrice) >= 0.0001);
          if (hasPrint) {
            const channel =
              quote.session === "pre"
                ? "pre_market"
                : quote.session === "overnight"
                  ? "overnight"
                  : "after_hours";
            ingestEquityLiveQuote({
              symbol: ticker,
              assetClass: isEtf ? "etf" : "equity",
              channel,
              price: quote.extendedPrice,
              previousClose: quote.closePrice,
              source: "tiingo",
              quotedAtSec: quote.extendedTimeUnix,
            });
          }
        }
      } catch {
        if (!cancelled) setExtendedHoursQuote(null);
      } finally {
        if (!cancelled && shouldMarkReady) {
          extendedHoursBootstrappedTickerRef.current = ticker;
          setExtendedHoursReady(true);
        }
      }
    };

    void load();
    const id = window.setInterval(() => void load({ markReady: false }), STOCK_1D_LIVE_PRICE_POLL_MS);
    const onVisibility = () => {
      if (!document.hidden) void load({ markReady: false });
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      cancelled = true;
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [
    ticker,
    isEtf,
    showExtendedHoursHeader,
    headerMeta?.exchange,
    headerMeta?.countryIso,
  ]);

  const extendedHoursHeaderLeft = useMemo(() => {
    if (!showExtendedHoursHeader) return null;

    const priorClose =
      headerPriorCloseClient ??
      (initialPageData?.ticker === ticker ? (initialPageData.headerPriorCloseUsd ?? null) : null);
    const priorSessionDay = priorSessionDayChangeFromPerformance(
      performanceForHeaderFallback,
      priorClose,
    );

    if (extendedHoursQuote) {
      // Prefer server EH day P/L — client prior can be Tiingo's rolled-forward
      // previousClose (= cash close) which falsely yields 0.00.
      return {
        price: extendedHoursQuote.closePrice,
        changeAbs: extendedHoursQuote.closeChangeAbs ?? priorSessionDay?.changeAbs ?? null,
        changePct: extendedHoursQuote.closeChangePct ?? priorSessionDay?.changePct ?? null,
      };
    }

    if (!priorSessionDay) return null;
    return {
      price: priorSessionDay.closePrice,
      changeAbs: priorSessionDay.changeAbs,
      changePct: priorSessionDay.changePct,
    };
  }, [
    showExtendedHoursHeader,
    extendedHoursQuote,
    performanceForHeaderFallback,
    headerPriorCloseClient,
    initialPageData,
    ticker,
  ]);

  const [overviewDownloadOpen, setOverviewDownloadOpen] = useState(false);
  const [overviewDownloadSnapshot, setOverviewDownloadSnapshot] =
    useState<ChartScreenshotSnapshot | null>(null);
  const [overviewDownloadFetching, setOverviewDownloadFetching] = useState(false);

  const handleOpenOverviewDownload = useCallback(async () => {
    if (comparePicks.length > 0 || overviewDownloadFetching) return;
    setOverviewDownloadFetching(true);
    try {
      const path = `/api/stocks/${encodeURIComponent(ticker)}/chart?range=${encodeURIComponent(range)}&series=${encodeURIComponent(chartSeries)}`;
      const res = await fetch(path, { credentials: "include" });
      if (!res.ok) return;
      const json = (await res.json()) as { points?: StockChartPoint[] };
      const points = Array.isArray(json.points) ? json.points : [];
      if (points.length === 0) return;
      setOverviewDownloadSnapshot({
        variant: "stockOverview",
        ticker,
        companyName: headerMeta?.fullName ?? null,
        logoUrl: headerMeta?.logoUrl ?? null,
        periodMode: "annual",
        timeRange: "all",
        chartType: "bars",
        selectedMetrics: [],
        fullPoints: [],
        stockOverview: { range, series: chartSeries, points },
      });
      setOverviewDownloadOpen(true);
    } catch {
      /* ignore */
    } finally {
      setOverviewDownloadFetching(false);
    }
  }, [
    comparePicks.length,
    overviewDownloadFetching,
    ticker,
    range,
    chartSeries,
    headerMeta?.fullName,
    headerMeta?.logoUrl,
  ]);

  const overviewDownloadDisabled =
    comparePicks.length > 0 ||
    chartUi.loading ||
    chartUi.empty ||
    overviewDownloadFetching;

  const headerPeriodLabel = useMemo(() => {
    if (isUsEquityLiveRegularSession(new Date(), liveRegularSessionActive)) {
      const label = formatStockHeaderSessionPeriodLabel(
        Math.floor(Date.now() / 1000),
        STOCK_DISPLAY_TZ,
      );
      return label || "Today";
    }

    if (extendedHoursQuote?.closeTimestampLabel) {
      return extendedHoursQuote.closeTimestampLabel;
    }

    const closeUnix = lastUsRegularSessionCloseUnix(new Date(), STOCK_DISPLAY_TZ);
    return formatStockHeaderAtClosePeriodLabel(closeUnix, STOCK_DISPLAY_TZ);
  }, [extendedHoursQuote?.closeTimestampLabel, liveRegularSessionActive, regularSessionClock]);

  const isMobileViewport = useMobileSheet();
  const mobileChartScrubActive =
    isMobileViewport && overviewDrivesHeader && chartUi.isHovering && !chartUi.selectionActive;

  // Wall-clock session labels differ SSR vs client (TZ / clock) — wait until hydrated.
  const sessionBadgeHydrated = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );

  const headerMovementRangeBadge = useMemo(() => {
    if (!overviewDrivesHeader) return null;
    if (chartUi.selectionActive || chartUi.isHovering) return null;
    if (range !== "1D") return range;
    if (!sessionBadgeHydrated) return null;
    // During EH hours the left column is At-close P/L — don't label it Pre-market / AH.
    // The live pre/AH print (when present) has its own timestamp on the right column.
    if (showExtendedHoursHeader) return null;
    const wall = getUsEquityMarketSession(new Date());
    if (wall === "pre") return "Pre-market";
    if (wall === "regular") return "Market open";
    if (wall === "post") return "After-hours";
    return usEquityTodayRegularSessionComplete(new Date()) ? "At close" : "Overnight";
  }, [
    overviewDrivesHeader,
    chartUi.isHovering,
    chartUi.selectionActive,
    range,
    regularSessionClock,
    sessionBadgeHydrated,
    showExtendedHoursHeader,
  ]);

  const liveRegularHeader = isUsEquityLiveRegularSession(new Date(), liveRegularSessionActive);

  const liveHeaderChange = useMemo(() => {
    if (!liveRegularHeader || mobileChartScrubActive) return null;
    const spot = headerLiveSpotForMerge;
    if (spot == null || !Number.isFinite(spot) || spot <= 0) return null;
    const prior = headerPriorCloseForMerge;
    if (prior == null || !Number.isFinite(prior) || prior <= 0) return null;
    const abs = spot - prior;
    const pct = changePctFromPrior(abs, prior);
    return reconcilePriceChangePair(spot, abs, pct);
  }, [
    liveRegularHeader,
    mobileChartScrubActive,
    headerLiveSpotForMerge,
    headerPriorCloseForMerge,
    regularSessionClock,
  ]);

  /**
   * RTH: never fall back to chart/EOD price when live spot is missing — that paints prior
   * close as "live" on warm-snapshot SSR (ETF first-paint flash). Skeleton until tip arrives.
   */
  const awaitingRegularLiveSpot =
    liveRegularHeader &&
    !mobileChartScrubActive &&
    (headerLiveSpotForMerge == null || !Number.isFinite(headerLiveSpotForMerge));

  const headerDisplayPrice = mobileChartScrubActive
    ? chartUi.displayPrice
    : liveRegularHeader
      ? (awaitingRegularLiveSpot ? null : headerLiveSpotForMerge)
      : (extendedHoursHeaderLeft?.price ?? chartUi.displayPrice);
  const headerDisplayChangeAbs = mobileChartScrubActive
    ? chartUi.displayChangeAbs
    : liveHeaderChange?.abs != null
      ? liveHeaderChange.abs
      : liveRegularHeader || (overviewDrivesHeader && range !== "1D" && extendedHoursHeaderLeft)
        ? chartUi.displayChangeAbs
        : (extendedHoursHeaderLeft?.changeAbs ?? chartUi.displayChangeAbs);
  const headerDisplayChangePct = mobileChartScrubActive
    ? chartUi.displayChangePct
    : liveHeaderChange?.pct != null
      ? liveHeaderChange.pct
      : liveRegularHeader || (overviewDrivesHeader && range !== "1D" && extendedHoursHeaderLeft)
        ? chartUi.displayChangePct
        : (extendedHoursHeaderLeft?.changePct ?? chartUi.displayChangePct);

  /** Hidden 1D chart keeps session/live spot for the header on every tab (including Holdings). */
  const stockChartDrivesHeader = true;

  return (
    <div className="relative min-w-0">
      <div className={cn(ASSET_PAGE_SHELL_CLASS, "max-md:pt-0")}>
      <KeyStatsMetricChartModal
        key={revenueProfitModalMetric ?? "closed"}
        ticker={ticker}
        metricId={revenueProfitModalMetric}
        onClose={() => setRevenueProfitModalMetric(null)}
        initialAnnualPoints={fundamentalsModalAnnual}
        initialQuarterlyPoints={fundamentalsModalQuarterly}
        initialTtmPoint={fundamentalsModalTtm}
        headerMeta={headerMeta}
      />
      <StockDrawdownChartModal
        open={drawdownChartOpen}
        onClose={() => setDrawdownChartOpen(false)}
        ticker={ticker}
        headerMeta={headerMeta}
      />
      <ChartScreenshotDownloadModal
        open={overviewDownloadOpen}
        onClose={() => setOverviewDownloadOpen(false)}
        snapshot={overviewDownloadSnapshot}
      />
      <SearchParamsBridge onChange={onSearchParamsChange} />
      <Suspense fallback={null}>
        <AssetPageTopLoader />
      </Suspense>
      <div className={ASSET_HERO_CARD_CLASS}>
      <div className={ASSET_BREADCRUMB_CARD_CLASS}>
        <StockBreadcrumbs ticker={ticker} headerMeta={headerMeta} isEtf={isEtf} embedded />
      </div>
      <StockHeader
        ticker={ticker}
        periodLabel={headerPeriodLabel}
        periodLabelOverride={chartUi.periodLabelOverride}
        chartRangeLabel={overviewDrivesHeader ? range : "1D"}
        movementRangeBadge={headerMovementRangeBadge}
        price={headerDisplayPrice}
        changePct={headerDisplayChangePct}
        changeAbs={headerDisplayChangeAbs}
        selectionChangeAbs={chartUi.selectionChangeAbs}
        selectionChangePct={chartUi.selectionChangePct}
        chartLoading={
          chartUi.loading ||
          awaitingRegularLiveSpot ||
          (comparePicks.length === 0 &&
            isUsEquityExtendedHoursHeaderEligible(new Date(), liveRegularSessionActive) &&
            (headerMetaLoading || (showExtendedHoursHeader && !extendedHoursReady)))
        }
        chartEmpty={chartUi.empty}
        // EH left column is At close — don't let the 1D tip clock (e.g. 5:20 AM) override it.
        priceTimestampLabel={
          showExtendedHoursHeader && extendedHoursReady ? null : chartUi.priceTimestampLabel
        }
        scrubPeriodLabel={chartUi.scrubPeriodLabel}
        chartHovering={chartUi.isHovering && !chartUi.selectionActive}
        headerMeta={headerMeta}
        headerMetaLoading={headerMetaLoading}
        headerChartMetric="price"
        showExtendedHours={showExtendedHoursHeader && extendedHoursReady}
        extendedHours={extendedHoursQuote}
        extendedHoursLoading={showExtendedHoursHeader && !extendedHoursReady}
        livePriceFlash={
          liveRegularHeader &&
          !mobileChartScrubActive &&
          !chartUi.selectionActive &&
          comparePicks.length === 0
        }
      />

      <div className="max-md:hidden">
        <StockDetailTabNav
          activeTab={displayTab}
          onTabChange={handleTabChange}
          onTabIntent={handleTabIntent}
          isEtf={isEtf}
          sticky={false}
          embedded
        />
      </div>

      <div
        className={cn(displayTab !== "overview" && ASSET_HERO_OFFSCREEN_DESKTOP_CLASS)}
        aria-hidden={displayTab !== "overview" ? true : undefined}
      >
      {stockChartDrivesHeader ? (
        <div className={OFFSCREEN_PRICE_CHART} aria-hidden>
          <PriceChart
            key={`${ticker}-price-header-1d`}
            kind="stock"
            symbol={ticker}
            range="1D"
            series="price"
            height={320}
            initialChart={initialSessionChartMemo}
            liveSessionMinute={chartLiveSessionMinute}
            liveSpotUsd={chartLiveSpotUsd}
            liveQuotedAtSec={chartLiveQuotedAtSec}
            livePostMarketTailTimeUnix={chartLivePostMarketTailTimeUnix}
            onDisplayChange={onSessionHeaderDisplay}
          />
        </div>
      ) : null}

      {/* Overview Market Cap / Return: keep header on Price for the selected range. */}
      {overviewDrivesHeader && chartSeries !== "price" ? (
        <div className={OFFSCREEN_PRICE_CHART} aria-hidden>
          <PriceChart
            key={`${ticker}-price-header-overview-${range}`}
            kind="stock"
            symbol={ticker}
            range={range}
            series="price"
            height={320}
            initialChart={range === "1D" && initialChartMemo?.range === "1D" ? initialChartMemo : null}
            liveSessionMinute={chartLiveSessionMinute}
            liveSpotUsd={chartLiveSpotUsd}
            liveQuotedAtSec={chartLiveQuotedAtSec}
            livePostMarketTailTimeUnix={chartLivePostMarketTailTimeUnix}
            onDisplayChange={onOverviewHeaderDisplay}
          />
        </div>
      ) : null}

      <div className="space-y-5">
          <ChartControls
            activeRange={range}
            onRangeChange={setRange}
            onRangeIntent={(next) => {
              if (next === range) return;
              const path =
                chartType === "candles"
                  ? `/api/stocks/${encodeURIComponent(ticker)}/candles?range=${encodeURIComponent(next)}&v=3`
                  : `/api/stocks/${encodeURIComponent(ticker)}/chart?range=${encodeURIComponent(next)}&series=${encodeURIComponent(chartSeries)}`;
              prefetchChartJsonOnIntent(path, next === "1D" || next === "5D" ? 30_000 : 60_000);
            }}
            chartSeries={chartSeries}
            onChartSeriesChange={setChartSeries}
            seriesSelectDisabled={comparePicks.length > 0}
            chartTypeSlot={
              chartSeries === "price" && comparePicks.length === 0 ? (
                <ChartTypeToggle value={chartType} onChange={setChartType} />
              ) : null
            }
            compareSlot={
              <StockComparePicker baseTicker={ticker} values={comparePicks} onAdd={onAddComparePick} onRemove={onRemoveComparePick} />
            }
            downloadSlot={
              comparePicks.length > 0 ? null : (
                <button
                  type="button"
                  onClick={() => void handleOpenOverviewDownload()}
                  disabled={overviewDownloadDisabled}
                  className={cn(topbarSquircleIconClass, "disabled:cursor-not-allowed disabled:opacity-40")}
                  aria-label="Download chart"
                >
                  <Download className="h-5 w-5" strokeWidth={1.75} aria-hidden />
                </button>
              )
            }
          >
            {comparePicks.length > 0 ? (
              <StockCompareReturnChart
                key={`compare-${ticker}-${comparePicks.map((p) => p.symbol.trim().toUpperCase()).join("-")}-${range}`}
                primaryTicker={ticker}
                comparePicks={comparePicks}
                range={range}
              />
            ) : (
              <div className="relative min-h-[422px] w-full">
                {!pageDataReady ? (
                  <div className="absolute inset-0 z-10">
                    <AssetChartSkeleton heightPx={422} className="h-full" />
                  </div>
                ) : null}
                <div className={cn(showCandles && "invisible")} aria-hidden={showCandles || undefined}>
                  <PriceChart
                    key={`stock-overview-${ticker}-${chartSeries}-${range}`}
                    kind="stock"
                    symbol={ticker}
                    range={range}
                    series={chartSeries}
                    initialChart={initialChartMemo?.range === range ? initialChartMemo : null}
                    liveSessionMinute={overviewLiveSessionMinute}
                    liveSpotUsd={overviewLiveSpotUsd}
                    liveQuotedAtSec={overviewLiveQuotedAtSec}
                    livePostMarketTailTimeUnix={overviewLivePostMarketTailTimeUnix}
                    previousCloseBaseline={chartSeries === "price" ? chartPreviousCloseBaseline : null}
                    onDisplayChange={
                      chartSeries === "price" ? onOverviewHeaderDisplay : undefined
                    }
                  />
                </div>
                {showCandles ? (
                  <div className="absolute inset-x-0 top-0">
                    <StockCandleChart
                      ticker={ticker}
                      range={range}
                      height={422}
                      liveSpotUsd={candleLiveSpotUsd}
                      liveQuotedAtSec={candleLiveQuotedAtSec}
                    />
                  </div>
                ) : null}
              </div>
            )}
          </ChartControls>
      </div>
      </div>
      </div>

      {tabsMounted.overview ? (
        <div
          role="tabpanel"
          id="stock-tab-overview"
          aria-hidden={displayTab !== "overview"}
          className={displayTab === "overview" ? cn(OVERVIEW_PAGE_SECTIONS_STACK_CLASS, "max-md:-mt-2") : "hidden"}
        >
          {isEtf || comparePicks.length > 0 ? (
            <MiniTable
              ticker={ticker}
              headerMeta={headerMeta}
              headerMetaLoading={headerMetaLoading}
              initialPerformance={initialPageData?.ticker === ticker ? initialPageData.performance : null}
              comparePicks={comparePicks}
              onRemoveCompare={onRemoveComparePick}
            />
          ) : null}
          {isEtf ? <EtfKeyStats ticker={ticker} /> : null}
          {isEtf ? <EtfHoldingsTable ticker={ticker} isActive={displayTab === "overview"} /> : null}
          <StockOverviewMetricActionsProvider
            value={{
              onOpenMetricChart: openRevenueProfitMetricModal,
              onOpenDrawdownChart: openDrawdownChart,
            }}
          >
            {overviewBelowFold ??
              (isEtf ? null : <StockOverviewBelowFoldSkeleton isEtf={false} />)}
          </StockOverviewMetricActionsProvider>
        </div>
      ) : null}

      {tabsMounted.rating && !isEtf ? (
        <div
          role="tabpanel"
          id="stock-tab-rating"
          aria-hidden={displayTab !== "rating"}
          className={displayTab === "rating" ? "block !mt-5" : "hidden"}
        >
          <StockRatingTab ticker={ticker} isActive={displayTab === "rating"} focusDate={ratingFocusDate} />
        </div>
      ) : null}

      {tabsMounted.financials ? (
        <div
          role="tabpanel"
          id="stock-tab-financials"
          aria-hidden={displayTab !== "financials"}
          className={displayTab === "financials" ? "block !mt-5" : "hidden"}
        >
          <StockFinancialsTab
            ticker={ticker}
            initialAnnualPoints={initialPageData?.ticker === ticker ? initialPageData.fundamentalsSeriesAnnual : undefined}
            initialQuarterlyPoints={
              initialPageData?.ticker === ticker ? initialPageData.fundamentalsSeriesQuarterly : undefined
            }
            initialTtmPoint={initialPageData?.ticker === ticker ? initialPageData.fundamentalsTtmPoint : undefined}
            assetDisplayName={headerMeta?.fullName}
            assetLogoUrl={headerMeta?.logoUrl}
          />
        </div>
      ) : null}

      {tabsMounted.earnings ? (
        <div
          role="tabpanel"
          id="stock-tab-earnings"
          aria-hidden={displayTab !== "earnings"}
          className={displayTab === "earnings" ? "block !mt-5" : "hidden"}
        >
          {earningsPanel ?? (
            <StockEarningsTab
              ticker={ticker}
              initialPayload={
                initialPageData?.ticker === ticker
                  ? (initialPageData.earningsTabPayload ?? null)
                  : null
              }
            />
          )}
        </div>
      ) : null}

      {tabsMounted.multicharts ? (
        <div
          role="tabpanel"
          id="stock-tab-multicharts"
          aria-hidden={displayTab !== "multicharts"}
          className={displayTab === "multicharts" ? "block !mt-5" : "hidden"}
        >
          <StockMultichartsTab
            ticker={ticker}
            initialAnnualPoints={initialPageData?.ticker === ticker ? initialPageData.fundamentalsSeriesAnnual : undefined}
            initialQuarterlyPoints={
              initialPageData?.ticker === ticker ? initialPageData.fundamentalsSeriesQuarterly : undefined
            }
            initialTtmPoint={initialPageData?.ticker === ticker ? initialPageData.fundamentalsTtmPoint : undefined}
            onOpenMetricChart={openRevenueProfitMetricModal}
          />
        </div>
      ) : null}

      {tabsMounted["target-price"] ? (
        <div
          role="tabpanel"
          id="stock-tab-target-price"
          aria-hidden={displayTab !== "target-price"}
          className={displayTab === "target-price" ? "block !mt-5" : "hidden"}
        >
          <div className="w-full min-w-0">
            <StockTargetPriceTab
              ticker={ticker}
              initialPerformance={initialPageData?.ticker === ticker ? initialPageData.performance : null}
            />
          </div>
        </div>
      ) : null}

      {tabsMounted.insiders ? (
        <div
          role="tabpanel"
          id="stock-tab-insiders"
          aria-hidden={displayTab !== "insiders"}
          className={displayTab === "insiders" ? "block !mt-5" : "hidden"}
        >
          <StockInsidersTab ticker={ticker} />
        </div>
      ) : null}

      {tabsMounted.superinvestors ? (
        <div
          role="tabpanel"
          id="stock-tab-superinvestors"
          aria-hidden={displayTab !== "superinvestors"}
          className={displayTab === "superinvestors" ? "block !mt-5" : "hidden"}
        >
          <StockSuperinvestorsTab ticker={ticker} />
        </div>
      ) : null}

      {tabsMounted.peers ? (
        <div
          role="tabpanel"
          id="stock-tab-peers"
          aria-hidden={displayTab !== "peers"}
          className={displayTab === "peers" ? "block !mt-5" : "hidden"}
        >
          <StockPeersTab
            ticker={ticker}
            initialPageData={initialPageData?.ticker === ticker ? initialPageData : undefined}
            isActive={displayTab === "peers"}
          />
        </div>
      ) : null}

      {tabsMounted.holdings ? (
        <div
          role="tabpanel"
          id="stock-tab-holdings"
          aria-hidden={displayTab !== "holdings"}
          className={displayTab === "holdings" ? "block !mt-5" : "hidden"}
        >
          <AssetPortfolioHoldingsTab
            assetKind="stock"
            routeKey={ticker}
            assetDisplayName={headerMeta?.fullName ?? ticker}
          />
        </div>
      ) : null}

      {tabsMounted.profile ? (
        <div
          role="tabpanel"
          id="stock-tab-profile"
          aria-hidden={displayTab !== "profile"}
          className={displayTab === "profile" ? "block !mt-5" : "hidden"}
        >
          <StockProfileTab
            ticker={ticker}
            initialProfile={initialPageData?.ticker === ticker ? initialPageData.profile : undefined}
          />
        </div>
      ) : null}
      </div>
    </div>
  );
}
