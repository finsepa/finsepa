"use client";

import { Suspense, useEffect, useMemo, useState, useSyncExternalStore } from "react";

import type { ChartDisplayState } from "@/components/chart/PriceChart";
import { PriceChart } from "@/components/chart/PriceChart";
import { IndexBreadcrumbs } from "@/components/index/index-breadcrumbs";
import { IndexComponentsTable } from "@/components/index/index-components-table";
import { IndexHeader } from "@/components/index/index-header";
import { ChartControls } from "@/components/stock/chart-controls";
import { MiniTable } from "@/components/stock/mini-table";
import {
  ASSET_BREADCRUMB_CARD_CLASS,
  ASSET_HERO_CARD_CLASS,
  ASSET_PAGE_SHELL_CLASS,
} from "@/components/design-system/card-surface-styles";
import { StockPageSkeleton } from "@/components/stock/stock-page-skeleton";
import { changePctFromPrior, reconcilePriceChangePair } from "@/lib/chart/reconcile-price-change";
import { mergeSessionHeaderWithPerformanceSpot } from "@/lib/chart/merge-session-header-with-performance-spot";
import { STOCK_1D_LIVE_PRICE_POLL_MS } from "@/lib/chart/stock-live-poll-intervals";
import { usSessionYmdFromUnixSeconds } from "@/lib/market/chart-timestamp-format";
import {
  INDEX_CHART_RANGES,
  indexDisablesUsSessionFilters,
  type IndexChartRange,
  type IndexPageInitialData,
} from "@/lib/market/index-page-shared";
import { clearPendingAssetShellIfMatch } from "@/lib/navigation/pending-asset-shell";
import { isUsEquityLiveRegularSession } from "@/lib/market/us-equity-live-session";
import {
  getUsEquityMarketSession,
  usEquityTodayRegularSessionComplete,
} from "@/lib/market/us-equity-market-session";
import { usesYahooLiveIndexSpot } from "@/lib/market/yahoo-live-indices";
import type { StockChartSeries } from "@/lib/market/stock-chart-types";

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

function IndexPageContentInner({
  routeSymbol,
  initialData,
}: {
  routeSymbol: string;
  initialData?: IndexPageInitialData | null;
}) {
  const symKey = routeSymbol.trim().toUpperCase();
  const serverMatch =
    initialData != null && initialData.routeSymbol.trim().toUpperCase() === symKey ? initialData : null;
  const usSessionIndex = !indexDisablesUsSessionFilters(symKey);
  const yahooIndexLive = usSessionIndex && usesYahooLiveIndexSpot(symKey);

  useEffect(() => {
    if (serverMatch) clearPendingAssetShellIfMatch("index", symKey);
  }, [serverMatch, symKey]);

  const [range, setRange] = useState<IndexChartRange>(() => "1D");
  const [chartSeries, setChartSeries] = useState<StockChartSeries>("price");
  const [sessionHeaderUi, setSessionHeaderUi] = useState<ChartDisplayState>(EMPTY_CHART_DISPLAY);
  const [regularSessionClock, setRegularSessionClock] = useState(0);
  const [headerLiveSpotClient, setHeaderLiveSpotClient] = useState<number | null>(null);
  const [headerPriorCloseClient, setHeaderPriorCloseClient] = useState<number | null>(null);
  const [headerLiveQuote, setHeaderLiveQuote] = useState<{
    quotedAtSec: number | null;
    source: string | null;
    stale: boolean;
  } | null>(null);

  useEffect(() => {
    const tick = () => setRegularSessionClock((n) => n + 1);
    const id = window.setInterval(tick, 30_000);
    return () => window.clearInterval(id);
  }, []);

  // Soft-nav between indices can reuse this client tree — reset to 1D + clear live tip.
  useEffect(() => {
    setRange("1D");
    setSessionHeaderUi(EMPTY_CHART_DISPLAY);
    setHeaderLiveSpotClient(null);
    setHeaderPriorCloseClient(null);
    setHeaderLiveQuote(null);
  }, [symKey]);

  const liveRegularSessionActive = useMemo(() => {
    return getUsEquityMarketSession(new Date()) === "regular";
  }, [regularSessionClock]);

  // RTH-only live tip for US indices (no pre/AH — cash index has no extended tape).
  useEffect(() => {
    if (!yahooIndexLive) return;
    let cancelled = false;
    const tick = async () => {
      if (typeof document !== "undefined" && document.hidden) return;
      if (getUsEquityMarketSession(new Date()) !== "regular") {
        if (!cancelled) {
          setHeaderLiveSpotClient(null);
          setHeaderLiveQuote(null);
        }
        return;
      }
      try {
        const res = await fetch(`/api/stocks/${encodeURIComponent(symKey)}/live-price`, {
          credentials: "include",
          cache: "no-store",
        });
        if (!res.ok || cancelled) return;
        const json = (await res.json()) as {
          price?: unknown;
          previousClose?: unknown;
          quotedAtSec?: unknown;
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
        if (
          isUsEquityLiveRegularSession(new Date(), liveRegularSessionActive) &&
          typeof p === "number" &&
          Number.isFinite(p) &&
          p > 0 &&
          !cancelled
        ) {
          setHeaderLiveSpotClient(p);
          setHeaderLiveQuote({ quotedAtSec, source, stale });
        }
        if (typeof prev === "number" && Number.isFinite(prev) && prev > 0 && !cancelled) {
          setHeaderPriorCloseClient(prev);
        }
      } catch {
        /* ignore */
      }
    };
    void tick();
    const id = window.setInterval(() => void tick(), STOCK_1D_LIVE_PRICE_POLL_MS);
    const onVisibility = () => {
      if (!document.hidden) void tick();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      cancelled = true;
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [symKey, yahooIndexLive, liveRegularSessionActive]);

  const displayName = serverMatch?.displayName ?? symKey;
  const displayCode = serverMatch?.displayCode ?? symKey;
  const performance = serverMatch?.performance ?? null;
  const components = serverMatch?.components ?? [];
  const showComponents = serverMatch?.showComponents ?? false;

  const recentDailyCloses = serverMatch?.recentDailyCloses;
  const seedChartLastSec = serverMatch?.chart.points.at(-1)?.time ?? null;

  const headerPriorCloseForMerge =
    headerPriorCloseClient ??
    recentDailyCloses?.filter((b) => {
      const todayYmd = usSessionYmdFromUnixSeconds(Math.floor(Date.now() / 1000));
      return b.date < todayYmd;
    }).at(-1)?.close ??
    null;

  const tipOk =
    !headerLiveQuote?.stale &&
    (headerLiveQuote?.source === "ws" ||
      headerLiveQuote?.source === "massive" ||
      headerLiveQuote?.source === "yahoo" ||
      headerLiveQuote?.source === "tiingo");

  const chartLiveSpotUsd = useMemo(() => {
    if (range !== "1D" || !yahooIndexLive) return null;
    if (getUsEquityMarketSession(new Date()) !== "regular") return null;
    return tipOk ? headerLiveSpotClient : null;
  }, [range, yahooIndexLive, tipOk, headerLiveSpotClient, regularSessionClock]);

  const chartLiveQuotedAtSec = useMemo(() => {
    if (range !== "1D" || !yahooIndexLive) return null;
    if (getUsEquityMarketSession(new Date()) !== "regular") return null;
    return tipOk ? headerLiveQuote?.quotedAtSec ?? null : null;
  }, [range, yahooIndexLive, tipOk, headerLiveQuote?.quotedAtSec, regularSessionClock]);

  const liveRegularHeader = isUsEquityLiveRegularSession(new Date(), liveRegularSessionActive);

  const headerUi = useMemo(() => {
    const now = new Date();
    let priorClose: number | null = headerPriorCloseForMerge;
    let todaySpot: number | null = null;
    if (getUsEquityMarketSession(now) === "regular" && recentDailyCloses?.length) {
      const todayYmd = usSessionYmdFromUnixSeconds(Math.floor(now.getTime() / 1000));
      priorClose =
        headerPriorCloseForMerge ??
        recentDailyCloses.filter((b) => b.date < todayYmd).at(-1)?.close ??
        null;
      const chartIsToday = seedChartLastSec != null && usSessionYmdFromUnixSeconds(seedChartLastSec) === todayYmd;
      if (!chartIsToday) todaySpot = recentDailyCloses.find((b) => b.date === todayYmd)?.close ?? null;
    }
    const merged = mergeSessionHeaderWithPerformanceSpot(
      sessionHeaderUi,
      performance,
      chartSeries,
      todaySpot,
      now,
      priorClose,
    );

    if (
      liveRegularHeader &&
      chartLiveSpotUsd != null &&
      !merged.isHovering &&
      !merged.selectionActive
    ) {
      const abs =
        priorClose != null && priorClose > 0 ? chartLiveSpotUsd - priorClose : merged.displayChangeAbs;
      const pct =
        abs != null && priorClose != null && priorClose > 0
          ? changePctFromPrior(abs, priorClose)
          : merged.displayChangePct;
      const reconciled = reconcilePriceChangePair(chartLiveSpotUsd, abs, pct);
      return {
        ...merged,
        displayPrice: chartLiveSpotUsd,
        displayChangeAbs: reconciled.abs,
        displayChangePct: reconciled.pct,
        priceTimestampLabel: merged.priceTimestampLabel,
      };
    }

    return todaySpot != null && !merged.isHovering && !merged.selectionActive
      ? { ...merged, priceTimestampLabel: null }
      : merged;
  }, [
    sessionHeaderUi,
    performance,
    chartSeries,
    recentDailyCloses,
    seedChartLastSec,
    headerPriorCloseForMerge,
    liveRegularHeader,
    chartLiveSpotUsd,
    regularSessionClock,
  ]);

  const sessionBadgeHydrated = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );

  // Indices: no Pre-market / After-hours — only Market open (RTH) or At close / Overnight.
  const headerMovementRangeBadge = useMemo(() => {
    if (sessionHeaderUi.selectionActive || sessionHeaderUi.isHovering) return null;
    if (range !== "1D") return range;
    if (!usSessionIndex) return null;
    if (!sessionBadgeHydrated) return null;
    const wall = getUsEquityMarketSession(new Date());
    if (wall === "regular") return "Market open";
    return usEquityTodayRegularSessionComplete(new Date()) ? "At close" : "Overnight";
  }, [
    usSessionIndex,
    sessionHeaderUi.isHovering,
    sessionHeaderUi.selectionActive,
    range,
    regularSessionClock,
    sessionBadgeHydrated,
  ]);

  const initialChartMemo = useMemo(
    () => (serverMatch ? { range: serverMatch.chart.range, points: serverMatch.chart.points } : null),
    [serverMatch],
  );

  const periodLabel = range === "YTD" ? "YTD" : range;

  return (
    <div className="min-w-0 pb-10">
      <div className={ASSET_PAGE_SHELL_CLASS}>
        <div className={ASSET_HERO_CARD_CLASS}>
        <div className={ASSET_BREADCRUMB_CARD_CLASS}>
          <IndexBreadcrumbs symbol={symKey} displayName={displayName} embedded />
        </div>
        <IndexHeader
          symbol={symKey}
          displayName={displayName}
          displayCode={displayCode}
          periodLabel={periodLabel}
          periodLabelOverride={headerUi.periodLabelOverride}
          chartRangeLabel={headerUi.selectionActive ? range : undefined}
          movementRangeBadge={headerMovementRangeBadge}
          price={headerUi.displayPrice}
          changePct={headerUi.displayChangePct}
          changeAbs={headerUi.displayChangeAbs}
          selectionChangeAbs={headerUi.selectionChangeAbs}
          selectionChangePct={headerUi.selectionChangePct}
          chartLoading={headerUi.loading}
          chartEmpty={headerUi.empty}
          priceTimestampLabel={headerUi.priceTimestampLabel}
          scrubPeriodLabel={headerUi.scrubPeriodLabel}
          chartHovering={headerUi.isHovering}
          headerLoading={!serverMatch}
        />

        <ChartControls
          activeRange={range}
          onRangeChange={(r) => {
            if ((INDEX_CHART_RANGES as readonly string[]).includes(r)) {
              setRange(r as IndexChartRange);
            }
          }}
          availableRanges={INDEX_CHART_RANGES}
          hideMarketCapSeries
          chartSeries={chartSeries}
          onChartSeriesChange={setChartSeries}
        >
          <PriceChart
            kind="stock"
            symbol={symKey}
            range={range}
            series={chartSeries}
            liveSpotUsd={chartLiveSpotUsd}
            liveQuotedAtSec={chartLiveQuotedAtSec}
            previousCloseBaseline={
              range === "1D" && headerPriorCloseForMerge != null && headerPriorCloseForMerge > 0
                ? headerPriorCloseForMerge
                : null
            }
            initialChart={
              range === "1Y"
                ? null
                : initialChartMemo?.range === range
                  ? initialChartMemo
                  : null
            }
            onDisplayChange={setSessionHeaderUi}
          />
        </ChartControls>
        </div>

        <MiniTable
          ticker={displayCode}
          cryptoPrimary={{ displayName, logoUrl: "" }}
          initialPerformance={performance}
        />

        {showComponents ? (
          <IndexComponentsTable
            rows={components}
            title={symKey === "IWM.US" ? "Top holdings" : "Components"}
          />
        ) : null}
      </div>
    </div>
  );
}

export function IndexPageContent({
  routeSymbol,
  initialData,
}: {
  routeSymbol: string;
  initialData?: IndexPageInitialData | null;
}) {
  return (
    <Suspense fallback={<StockPageSkeleton />}>
      <IndexPageContentInner routeSymbol={routeSymbol} initialData={initialData} />
    </Suspense>
  );
}
