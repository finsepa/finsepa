"use client";

import {
  chartMarkerDiscFillColor,
  resolveFsColor,
  resolveFsColorWithAlpha,
} from "@/lib/theme/resolve-fs-color";
import { useChartThemePaintKey } from "@/lib/theme/use-logo-dev-theme";
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import {
  overviewChartAxisRowPx,
  buildOverviewCrosshairLabelByBarTime,
  chartPointDisplayUnix,
  CHART_PLOT_DOTS_PATTERN_CLASS,
  overviewAxisLabelsEqual,
  resolveOverviewBottomAxisMode,
  syncOverviewPeriodAxisLabels,
  periodAxisLabelLayoutStyle,
  periodAxisLabelMaxWidthClass,
  periodAxisLabelTransformClass,
  resolvePeriodAxisLabelAnchor,
  type OverviewPeriodAxisSyncOptions,
  type OverviewAxisLabel,
  type OverviewBottomAxisMode,
  type PeriodAxisLabelAnchor,
} from "@/components/chart/overview-bottom-axis";
import {
  LineSeries,
  AreaSeries,
  BaselineSeries,
  ColorType,
  CrosshairMode,
  LastPriceAnimationMode,
  LineStyle,
  LineType,
  PriceScaleMode,
  createChart,
  createSeriesMarkers,
  type AutoscaleInfo,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
  type MouseEventParams,
  type SeriesMarker,
  type Time,
  type UTCTimestamp,
} from "lightweight-charts";

import { ChartSkeleton } from "@/components/ui/chart-skeleton";
import { pinCryptoRangeTipToLive } from "@/lib/chart/crypto-range-live-tip";
import {
  applyChartPointsIfCurrent,
  chartPointsMatchSessionYmd,
  shouldAcceptLiveSpotForChartTail,
} from "@/lib/chart/chart-request-identity";
import { fetchChartJsonCached } from "@/lib/chart/client-chart-json-cache";
import { computeChartHeaderMetrics } from "@/components/chart/chart-display-metrics";
import {
  chartDataTimeExtent,
  horzTimeToUnixSeconds,
  nearestPointByTime,
  pointAtChartX,
} from "@/components/chart/chart-selection-utils";
import { shouldApplyChartResize } from "@/lib/chart/chart-resize-recovery";
import {
  chartSeriesPlotInsetPct,
  fitContentWithMobilePlotGutter,
  mobileOverviewChartScaleOptions,
  mobileTimeScaleOptions,
  shouldHideMobileYAxisLabels,
} from "@/lib/chart/mobile-plot-horizontal-gutter";
import {
  fundamentalsBarEnterProgress,
  prefersReducedFundamentalsBarMotion,
  runFundamentalsBarEnterAnimation,
} from "@/lib/chart/fundamentals-bar-enter-animation";
import {
  readStock1DSessionBarsFromStorage,
  writeStock1DSessionBarsToStorage,
} from "@/lib/chart/stock-1d-session-bars-storage";
import {
  isStock1DLiveMinuteChartTicker,
  usesStock1DLiveFormingSessionChart,
  usesStock1DLiveTiingoRthChart,
  usesStock1DLiveWsMinutePipeline,
  usesStock1DLiveWsPostMarketChart,
} from "@/lib/market/stock-1d-live-minute-chart-tickers";
import { cryptoChartApiRangeParam } from "@/lib/market/crypto-chart-range";
import { isCryptoLive1DSymbol, usesCryptoLogPriceScale } from "@/lib/market/crypto-live-1d-tickers";
import { pinCryptoLive1DChartTip } from "@/lib/chart/crypto-live-1d-chart-tip";
import { clearPriceGridlines, priceGridlinesFor } from "@/lib/chart/price-gridlines-primitive";
import {
  CHART_BASELINE_DASH_COLOR,
  CHART_BASELINE_DASH_PX,
  clearDashedPriceLine,
  dashedPriceLineFor,
} from "@/lib/chart/dashed-price-line-primitive";
import {
  hollowInBarCircleMarkers,
  scheduleScaledInBarMarkers,
} from "@/lib/chart/hollow-in-bar-circle-markers";
import {
  appendLiveSessionNowTail,
  applyStock1DLiveSessionTimeScale,
  applyStock1DMultiSessionTimeScale,
  fitOverviewChartTimeScale,
  filterStock1DLiveSessionPointsByTimeWindow,
  liveSessionSpanWhitespaceData,
  liveSpotToMinuteBar,
  mergeStockChartPointsByTime,
  multiSessionSpanWhitespaceData,
  pinLiveSessionChartPointsToSpot,
  pinLiveWsMinuteChartTail,
  pinLiveWsPostMarketChartTail,
  padStock1DLiveSessionBaselineData,
  prepareStock1DLiveSessionChartPoints,
  resolveSessionOpenAnchorValue,
  resolveStock1DLiveSessionYmd,
  resolveStock1DMultiSessionYmd,
  shouldUseStock1DLiveSessionChart,
  splitStock1DMultiSessionPhases,
  stockChartPointsHaveSessionPhases,
  type Stock1DMultiSessionPhase,
  stock1DLiveSessionLineDataWithGapBreaks,
  stock1DUsesLiveSessionClock,
  stock1DLiveSessionPlotLeftPx,
  stock1DMultiSessionPlotLeftPx,
  STOCK_1D_LIVE_CHART_POLL_MS,
  STOCK_1D_LIVE_SESSION_CLOCK_TICK_MS,
  STOCK_1D_LIVE_PRICE_POLL_MS,
  STOCK_1D_LIVE_SESSION_TZ,
} from "@/lib/chart/stock-1d-live-session-chart";
import {
  isStock1DMultiSessionShowingCompletedDay,
  mergeLiveSpotIntoMultiSessionPoints,
  resolveStock1DSessionPhaseForHover,
  stock1DSessionPhaseHoverLabel,
  usesStock1DMultiSessionChart,
} from "@/lib/market/stock-1d-multi-session";
import { attachMobilePriceChartHaptics } from "@/lib/chart/mobile-chart-haptic";
import {
  chartBarTimeForYmd,
  formatAssetChartTimestamp,
  usSessionWallClockUnix,
  usSessionYmdFromUnixSeconds,
} from "@/lib/market/chart-timestamp-format";
import { getUsEquityMarketSession } from "@/lib/market/us-equity-market-session";
import { baselineRelativeGradientEnabled } from "@/lib/chart/baseline-relative-gradient";
import {
  accentAreaGradientColors,
  baselineUpDownFillColors,
  holdingsAreaUnderlayColors,
  holdingsQuarterBandFill,
} from "@/lib/chart/accent-area-fill";
import {
  computeQuarterBandPixelLayouts,
  findQuarterBandLayoutAtX,
  quarterBandActivityTooltipLine,
  quarterBandLayoutsEqual,
  type QuarterBandPixelLayout,
} from "@/lib/superinvestors/superinvestor-chart-quarter-bands";
import { formatEarlierActivityLines } from "@/lib/superinvestors/superinvestor-transaction-utils";
import {
  readSuperinvestorHoldingChartCache,
  superinvestorHoldingChartCacheKey,
  writeSuperinvestorHoldingChartCache,
} from "@/lib/superinvestors/superinvestor-holding-chart-client-cache";
import {
  CHART_PLOT_BACKGROUND_CLASS,
  CHART_PLOT_BACKGROUND_FAINT_CLASS,
  chartPlotBackdropColor,
} from "@/lib/chart/fundamentals-chart-surface";
import { tooltipSurfaceClassName } from "@/components/design-system/tooltip-surface-styles";
import { cn } from "@/lib/utils";
import { formatSignedPercent2dp } from "@/lib/market/key-stats-basic-format";
import {
  cryptoUsdPriceFormat,
  formatCryptoUsd,
  formatCryptoUsdAxis,
} from "@/lib/market/format-crypto-usd";
import type {
  Stock1DSessionPhase,
  StockChartRange,
  StockChartPoint,
  StockChartSeries,
} from "@/lib/market/stock-chart-types";

function formatStockPriceAxis(p: number): string {
  return p.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function formatMarketCapAxis(n: number): string {
  const abs = Math.abs(n);
  const sign = n < 0 ? "-" : "";
  if (abs >= 1e12) return `${sign}$${(abs / 1e12).toFixed(2)}T`;
  if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(2)}K`;
  return `${sign}$${abs.toFixed(0)}`;
}

/** Total-return index (100 = range start); show as % from start. */
function formatReturnAxis(n: number): string {
  if (!Number.isFinite(n)) return "0%";
  const rel = n - 100;
  const sign = rel > 0 ? "+" : rel < 0 ? "−" : "";
  return `${sign}${Math.abs(rel).toFixed(2)}%`;
}

/** FX quotes: 4 decimals for majors (1.1089), 3 for JPY-style pairs (150.123). No currency sign. */
function fxPriceDecimals(reference: number): number {
  return Math.abs(reference) >= 50 ? 3 : 4;
}

function formatFxValue(value: number, reference: number = value): string {
  const decimals = fxPriceDecimals(reference);
  return value.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

function fxPriceFormat(reference: number) {
  const precision = fxPriceDecimals(reference);
  return { type: "price" as const, precision, minMove: 1 / 10 ** precision };
}

function formatOverviewChartAxisValue(
  value: number,
  kind: "stock" | "crypto",
  chartSeries: StockChartSeries,
  fx = false,
): string {
  if (fx && chartSeries === "price") return formatFxValue(value);
  if (kind === "stock" && chartSeries === "marketCap") return formatMarketCapAxis(value);
  if (kind === "stock" && chartSeries === "return") return formatReturnAxis(value);
  if (kind === "crypto" && chartSeries === "price") return formatCryptoUsd(value);
  return `$${formatStockPriceAxis(value)}`;
}

type RangeChartPriceBadge = {
  left: number;
  top: number;
  label: string;
  /** start = first print; center = range high; baseline = prior close on the open dash. */
  anchor: "start" | "center" | "baseline";
};

/** Client reuse window per range — live-ish ranges go stale faster. */
function chartRangeCacheTtlMs(range: StockChartRange): number {
  if (range === "1D") return 15_000;
  if (range === "5D") return 30_000;
  return 60_000;
}

/** How long an older response may still paint instantly while it refreshes in the background. */
function chartRangeCacheStaleMs(range: StockChartRange): number {
  // Forming 1D never uses stale-while-revalidate (see fetch `allowStale: false`).
  if (range === "1D") return 15_000;
  if (range === "5D") return 5 * 60_000;
  return 15 * 60_000;
}

function chartApiPath(kind: "stock" | "crypto", symbol: string, range: StockChartRange, series: string): string {
  const base = kind === "stock" ? "stocks" : "crypto";
  const rangeParam = kind === "crypto" ? cryptoChartApiRangeParam(range) : range;
  return `/api/${base}/${encodeURIComponent(symbol)}/chart?range=${encodeURIComponent(rangeParam)}&series=${encodeURIComponent(series)}`;
}

type Stock1DChartJson = { points?: StockChartPoint[]; liveSessionMinute?: boolean };

/** Shorter than the 1D poll interval so each poll cycle still gets a fresh response. */
const SHARED_1D_CHART_TTL_MS = 20_000;
const shared1DChartResponses = new Map<
  string,
  { at: number; promise: Promise<Stock1DChartJson | null>; consumers: number }
>();

/**
 * The stock page mounts the visible 1D chart and an offscreen header 1D chart for the same URL;
 * share one in-flight/recent response so both don't each hit the provider-backed route.
 * Do not Abort shared fetches — consumers filter by request generation when applying.
 * Failed/null responses are not retained — a transient 401/5xx must not poison dual mounts.
 */
function fetchShared1DChartJson(path: string): Promise<Stock1DChartJson | null> {
  const now = Date.now();
  const hit = shared1DChartResponses.get(path);
  if (hit && now - hit.at < SHARED_1D_CHART_TTL_MS) {
    hit.consumers += 1;
    return hit.promise.finally(() => {
      hit.consumers = Math.max(0, hit.consumers - 1);
    });
  }
  const entry = {
    at: now,
    consumers: 1,
    promise: Promise.resolve(null as Stock1DChartJson | null),
  };
  entry.promise = fetch(path, { credentials: "include", cache: "no-store" })
    .then(async (res) => (res.ok ? ((await res.json()) as Stock1DChartJson) : null))
    .catch(() => null)
    .then((json) => {
      const points = json && Array.isArray(json.points) ? json.points : null;
      if (!points?.length) {
        // Drop failed/empty entries so the next consumer starts a real request.
        if (shared1DChartResponses.get(path) === entry) {
          shared1DChartResponses.delete(path);
        }
        return json;
      }
      return json;
    })
    .finally(() => {
      entry.consumers = Math.max(0, entry.consumers - 1);
    });
  shared1DChartResponses.set(path, entry);
  return entry.promise;
}

function resolveInitialLiveSessionMinute(
  prop: boolean | undefined,
  initialChart: { liveSessionMinute?: boolean } | null | undefined,
  kind: "stock" | "crypto",
  symbol: string,
): boolean {
  if (prop != null) return prop;
  if (initialChart?.liveSessionMinute != null) return initialChart.liveSessionMinute;
  if (kind === "stock" && usesStock1DLiveFormingSessionChart(symbol, new Date())) {
    return true;
  }
  return false;
}

const RANGE_PRICE_BADGE_CLASS =
  "inline-block rounded-[6px] bg-stroke px-1.5 py-0.5 text-[11px] font-medium leading-4 tabular-nums text-fg";

function findRangeHighPoint(pts: readonly StockChartPoint[]): StockChartPoint | null {
  if (!pts.length) return null;
  let best = pts[0]!;
  for (let i = 1; i < pts.length; i++) {
    const p = pts[i]!;
    if (!isFiniteNumber(p.value)) continue;
    if (p.value > best.value || (p.value === best.value && p.time >= best.time)) {
      best = p;
    }
  }
  return isFiniteNumber(best.value) ? best : null;
}

function layoutRangePriceBadge(
  chart: IChartApi,
  series: MainPriceSeries,
  point: StockChartPoint,
  anchor: RangeChartPriceBadge["anchor"],
  plotWidth: number,
  liveSessionPlot?: { sessionYmd: string; timeZone: string; multiSession?: boolean } | null,
): Pick<RangeChartPriceBadge, "left" | "top"> | null {
  let x: number | null = chart.timeScale().timeToCoordinate(point.time as UTCTimestamp);
  if (liveSessionPlot && isFiniteNumber(point.time)) {
    const mapped = liveSessionPlot.multiSession
      ? stock1DMultiSessionPlotLeftPx(
          chart,
          point.time,
          liveSessionPlot.sessionYmd,
          liveSessionPlot.timeZone,
        )
      : stock1DLiveSessionPlotLeftPx(
          chart,
          point.time,
          liveSessionPlot.sessionYmd,
          liveSessionPlot.timeZone,
        );
    if (mapped != null) x = mapped;
  }
  const y = series.priceToCoordinate(point.value);
  if (y == null || x == null || !Number.isFinite(y) || !Number.isFinite(x)) return null;
  const paneH = chart.paneSize(0).height;
  if (y < 4 || y > paneH) return null;
  const left =
    anchor === "center"
      ? Math.max(44, Math.min(plotWidth - 44, x))
      : Math.max(0, x); // start + baseline sit on the left edge
  return { left: Math.round(left), top: Math.round(y) };
}

function resolveOverviewCrosshairLeftPx(
  chart: IChartApi,
  barTime: number,
  fallbackX: number,
  stock1DLiveSession: boolean,
  liveSessionMeta: { ymd: string; timeZone: string } | null,
  multiSession = false,
): number {
  if (stock1DLiveSession && liveSessionMeta && isFiniteNumber(barTime)) {
    const mapped = multiSession
      ? stock1DMultiSessionPlotLeftPx(chart, barTime, liveSessionMeta.ymd, liveSessionMeta.timeZone)
      : stock1DLiveSessionPlotLeftPx(chart, barTime, liveSessionMeta.ymd, liveSessionMeta.timeZone);
    if (mapped != null) return mapped;
  }
  const xCoord = chart.timeScale().timeToCoordinate(barTime as UTCTimestamp);
  return xCoord != null && Number.isFinite(xCoord) ? xCoord : fallbackX;
}

function rangeChartPriceBadgeEqual(
  a: RangeChartPriceBadge | null,
  b: RangeChartPriceBadge | null,
): boolean {
  if (a === b) return true;
  if (a == null || b == null) return false;
  return a.left === b.left && a.top === b.top && a.label === b.label && a.anchor === b.anchor;
}

function commitRangePriceBadge(
  setBadge: React.Dispatch<React.SetStateAction<RangeChartPriceBadge | null>>,
  next: RangeChartPriceBadge | null,
) {
  setBadge((prev) => (rangeChartPriceBadgeEqual(prev, next) ? prev : next));
}

export type ChartDisplayState = {
  loading: boolean;
  empty: boolean;
  displayPrice: number | null;
  displayChangePct: number | null;
  displayChangeAbs: number | null;
  /** Set when `selectionActive`: P/L over the dragged window only. */
  selectionChangeAbs: number | null;
  selectionChangePct: number | null;
  isHovering: boolean;
  selectionActive: boolean;
  periodLabelOverride: string | null;
  /** Formatted "Month D, YYYY at h:mm AM/PM TZ, USD"; null when no display time. */
  priceTimestampLabel: string | null;
  /** Mobile chart scrub: bottom-axis date string for the header period badge. */
  scrubPeriodLabel: string | null;
  /** Pre-market / Market open / After-hours for the hovered (or tip) bar. */
  sessionPhaseLabel: string | null;
};

export type HoldingsTradeMarker = { date: string; side: "buy" | "sell" };
export type HoldingsTradeTooltipItem = { date: string; lines: string[] };

/** Superinvestor holdings chart: quarterly buy/sell column (replaces circle markers). */
export type HoldingsQuarterTradeBand = {
  id: string;
  quarterLabel: string;
  /** Calendar quarter start (e.g. Q1 2026 → 2026-01-01). */
  quarterStartYmd: string;
  /** Calendar quarter end (e.g. Q1 2026 → 2026-03-31). */
  quarterEndYmd: string;
  reportDate: string;
  side: "buy" | "sell";
  actionLabel: string;
  pctLabel: string | null;
};

type Props = {
  kind: "stock" | "crypto";
  symbol: string;
  range: StockChartRange;
  /** Stock overview: price vs market cap (market cap uses price × latest shares outstanding per point). */
  series?: StockChartSeries;
  height?: number;
  onDisplayChange?: (state: ChartDisplayState) => void;
  /** Server-provided series for the default overview range — avoids a duplicate chart fetch on first paint. */
  initialChart?: {
    range: StockChartRange;
    points: StockChartPoint[];
    liveSessionMinute?: boolean;
  } | null;
  /** 1D during US regular session — EODHD intraday + live OHLCV (~60s chart refresh). */
  liveSessionMinute?: boolean;
  /** Latest spot — during 1D regular session, extends the line to the current wall-clock time. */
  liveSpotUsd?: number | null;
  /**
   * Data timestamp (UNIX sec) of `liveSpotUsd` from the header live-price poll.
   * Crypto 24H + stock live-WS allowlist: pin only the chart tip to match the header.
   */
  liveQuotedAtSec?: number | null;
  /** Crypto: header live price, drawn as the up/down right-axis badge on every range. */
  livePriceBadgeUsd?: number | null;
  /**
   * `fx`: currency pair on the stock pipeline — 24h market (no US-session 1D layout) and
   * pip-precision values without a `$` sign.
   */
  valueStyle?: "usd" | "fx";
  /** Frozen AH quote timestamp (20:00 ET cap) — post-market allowlist chart tail only. */
  livePostMarketTailTimeUnix?: number | null;
  /**
   * Asset Holdings tab: blue area chart, no range-drag P/L selection, optional avg-cost line + trade dots.
   * Does not call `onDisplayChange` (keeps stock/crypto header on overview metrics).
   */
  holdingsStyle?: boolean;
  /**
   * Plot backdrop for holdings charts. `surface` matches expanded table chrome (superinvestors);
   * `panel` matches main app canvas (default).
   */
  holdingsPlotBackdrop?: "panel" | "surface";
  /** Trade dates (yyyy-MM-dd) shown as green (buy) / red (sell) dots, snapped to bars in range. */
  tradeMarkers?: readonly HoldingsTradeMarker[];
  /** Superinvestor only: quarterly activity columns (width ≈ one quarter); hides circle markers when set. */
  holdingsQuarterBands?: readonly HoldingsQuarterTradeBand[];
  /** Purchases/sells before the chart range (left “&lt; Earlier” column). */
  holdingsEarlierSummary?: { purchaseCount: number; sellCount: number } | null;
  /** Optional: lines shown when hovering on a day with trade markers. Keyed by `date` (yyyy-MM-dd). */
  tradeTooltipItems?: readonly HoldingsTradeTooltipItem[];
  /** Avg cost — dashed horizontal price line when holdingsStyle. */
  costBasisPrice?: number | null;
  /**
   * 1D only: prior session close — colors the line, places the dashed baseline and drives hover % (Google/Yahoo
   * style) so the chart agrees with the header's 1D change. Falls back to the first point when absent.
   */
  previousCloseBaseline?: number | null;
  /**
   * `daily` — superinvestor holding charts only: server + client cache refresh at most once per UTC day.
   */
  chartDataCadence?: "default" | "daily";
  /** JPEG export preview — fixed layout, no interaction. */
  screenshotPreviewMode?: boolean;
  screenshotChartBlockHeightPx?: number;
  screenshotDisplayOptions?: {
    showVerticalLegend?: boolean;
    showHorizontalLegend?: boolean;
    /** Range open / high price badges on the line. */
    showRangeBadges?: boolean;
  };
};

function isFiniteNumber(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

const EMPTY_TRADE_MARKERS: readonly HoldingsTradeMarker[] = [];
const EMPTY_HOLDINGS_QUARTER_BANDS: readonly HoldingsQuarterTradeBand[] = [];


/**
 * Stock 1D live session: colored last-price axis badge + dashed horizontal line from the tip
 * to the right scale (TradingView-style connector).
 */
function applyLiveSessionSeriesBadgeOptions(
  series: ISeriesApi<"Baseline"> | ISeriesApi<"Area">,
  hideYAxisLabels: boolean,
) {
  series.applyOptions({
    lastValueVisible: !hideYAxisLabels,
    priceLineVisible: !hideYAxisLabels,
    priceLineWidth: 1,
    priceLineStyle: LineStyle.Dashed,
    lineType: LineType.Simple,
  });
}

/** Holdings expand chart: panel underlay masks quarter bars; soft buy/sell fills on top. */
const HOLDINGS_QUARTER_BAND_HEIGHT_RATIO = 0.14;
const HOLDINGS_EARLIER_BAND_WIDTH_PX = 58;
const HOLDINGS_EARLIER_BAND_HEIGHT = "42%";
const BASELINE_LINE = CHART_BASELINE_DASH_COLOR;
const BASELINE_DASH_PX = CHART_BASELINE_DASH_PX;

/** Plain right-axis price labels (no horizontal rules). Panel fill so pills match chart backdrop. */
const Y_AXIS_LABEL_COUNT = 6;
/** About half an axis label's height — keeps the top/bottom numbers centred on their gridlines. */
const Y_AXIS_EDGE_INSET_PX = 10;

const HIDE_NATIVE_Y_AXIS_TICK_LABELS = (priceValue: readonly number[]) => priceValue.map(() => "");

function yAxisLabelOnlyOptions(labelBg: string) {
  return {
    color: "transparent",
    lineWidth: 1 as const,
    lineStyle: LineStyle.Solid,
    axisLabelVisible: true,
    axisLabelColor: labelBg,
    axisLabelTextColor: resolveFsColor("--fs-fg-muted"),
    lineVisible: false,
    title: "",
  };
}

/** Gridlines at the y-axis label prices — fainter than the x-axis border line. */
function yAxisGridlineColor(): string {
  return resolveFsColorWithAlpha("--fs-stroke", 0.6);
}

type MainPriceSeries = ISeriesApi<"Baseline"> | ISeriesApi<"Area"> | ISeriesApi<"Line">;

/** Tip marker + last-price dashed line share up/down color vs session baseline. */
function syncLiveSessionTipChrome(series: MainPriceSeries, value: number) {
  const opts = series.options() as {
    baseValue?: { price?: number };
    crosshairMarkerBorderColor?: string;
    priceLineColor?: string;
  };
  const base = opts.baseValue?.price;
  if (typeof base !== "number" || !Number.isFinite(base)) return;
  const color = resolveFsColor(value >= base ? "--fs-up" : "--fs-down");
  if (opts.crosshairMarkerBorderColor === color && opts.priceLineColor === color) return;
  series.applyOptions({
    crosshairMarkerBorderColor: color,
    priceLineColor: color,
  });
}

function removeScaleBoundsPriceLines(
  series: MainPriceSeries | null,
  topRef: RefObject<IPriceLine | null>,
  bottomRef: RefObject<IPriceLine | null>,
) {
  if (!series) {
    topRef.current = null;
    bottomRef.current = null;
    return;
  }
  if (topRef.current) {
    try {
      series.removePriceLine(topRef.current);
    } catch {
      /* ignore */
    }
    topRef.current = null;
  }
  if (bottomRef.current) {
    try {
      series.removePriceLine(bottomRef.current);
    } catch {
      /* ignore */
    }
    bottomRef.current = null;
  }
}

type LivePriceBadgeLine = { series: MainPriceSeries; line: IPriceLine };

function removeLivePriceBadgeLine(ref: RefObject<LivePriceBadgeLine | null>) {
  const cur = ref.current;
  if (!cur) return;
  try {
    cur.series.removePriceLine(cur.line);
  } catch {
    /* series already removed */
  }
  ref.current = null;
}

/** Right-axis tag at the live price, green/red vs the baseline like the line itself. */
function syncLivePriceBadgeLine(
  ref: RefObject<LivePriceBadgeLine | null>,
  series: MainPriceSeries | null,
  price: number | null,
) {
  if (!series || price == null || !Number.isFinite(price) || price <= 0) {
    removeLivePriceBadgeLine(ref);
    return;
  }
  if (ref.current && ref.current.series !== series) removeLivePriceBadgeLine(ref);
  const base = (series.options() as { baseValue?: { price?: number } }).baseValue?.price;
  const color =
    base != null && Number.isFinite(base) && price < base
      ? resolveFsColor("--fs-down")
      : resolveFsColor("--fs-up");
  const opts = {
    price,
    color,
    lineWidth: 1 as const,
    lineStyle: LineStyle.Solid,
    lineVisible: false,
    axisLabelVisible: true,
    axisLabelColor: color,
    title: "",
  };
  if (ref.current) {
    ref.current.line.applyOptions(opts);
  } else {
    ref.current = { series, line: series.createPriceLine(opts) };
  }
}

function removeSessionHighLowPriceLines(
  series: MainPriceSeries | null,
  highRef: RefObject<IPriceLine | null>,
  lowRef: RefObject<IPriceLine | null>,
) {
  if (!series) {
    highRef.current = null;
    lowRef.current = null;
    return;
  }
  for (const ref of [highRef, lowRef]) {
    if (ref.current) {
      try {
        series.removePriceLine(ref.current);
      } catch {
        /* ignore */
      }
      ref.current = null;
    }
  }
}

function removeYAxisTickLabels(series: MainPriceSeries | null, ticksRef: RefObject<IPriceLine[]>) {
  if (!series) {
    ticksRef.current = [];
    return;
  }
  clearPriceGridlines(series);
  for (const line of ticksRef.current) {
    try {
      series.removePriceLine(line);
    } catch {
      /* ignore */
    }
  }
  ticksRef.current = [];
}

/** Pixel gap: drop tick numbers that would shove the last-value badge off its dashed line. */
const Y_AXIS_LAST_VALUE_BADGE_CLEARANCE_PX = 16;

function seriesLastValueForAxisClearance(series: MainPriceSeries): number | null {
  const data = series.data();
  for (let i = data.length - 1; i >= 0; i--) {
    const row = data[i] as { value?: number };
    if (typeof row.value === "number" && Number.isFinite(row.value)) return row.value;
  }
  return null;
}

/** Evenly spaced right-axis numbers without extra grid lines. */
function syncYAxisTickLabels(
  chart: IChartApi,
  series: MainPriceSeries,
  ticksRef: RefObject<IPriceLine[]>,
  tickCount: number = Y_AXIS_LABEL_COUNT,
  axisBackdrop: "panel" | "surface" = "panel",
  /** BTC chrome test — keep axis numbers, drop the solid horizontal grid. */
  hideHorzGridlines = false,
) {
  const h = chart.paneSize(0).height;
  if (!Number.isFinite(h) || h <= 0 || tickCount < 2) {
    removeYAxisTickLabels(series, ticksRef);
    return;
  }

  // Inset the outer numbers so lightweight-charts doesn't nudge their labels off the gridlines.
  const inset = h > Y_AXIS_EDGE_INSET_PX * 4 ? Y_AXIS_EDGE_INSET_PX : 0;
  const topPrice = series.coordinateToPrice(inset);
  const bottomPrice = series.coordinateToPrice(h - inset);
  if (topPrice == null || bottomPrice == null) {
    removeYAxisTickLabels(series, ticksRef);
    return;
  }

  let top = topPrice as number;
  let bottom = bottomPrice as number;
  if (!Number.isFinite(top) || !Number.isFinite(bottom)) {
    removeYAxisTickLabels(series, ticksRef);
    return;
  }
  if (top < bottom) {
    const swap = top;
    top = bottom;
    bottom = swap;
  }

  const span = top - bottom;
  if (span <= 0) {
    removeYAxisTickLabels(series, ticksRef);
    return;
  }

  // On a logarithmic scale, evenly-spaced-in-price ticks bunch near the top of the pane.
  // Space them geometrically so the labels stay evenly distributed in pixels.
  const isLog =
    chart.priceScale("right").options().mode === PriceScaleMode.Logarithmic && bottom > 0;

  const prices: number[] = [];
  if (isLog) {
    const ratio = top / bottom;
    for (let i = 0; i < tickCount; i++) {
      prices.push(bottom * Math.pow(ratio, i / (tickCount - 1)));
    }
  } else {
    for (let i = 0; i < tickCount; i++) {
      prices.push(bottom + (span * i) / (tickCount - 1));
    }
  }

  // Keep gridlines on the full ladder; omit tick *numbers* near the tip so LWC doesn't
  // shove the green last-value badge off the dashed price line (line at top of badge).
  const tipPrice = seriesLastValueForAxisClearance(series);
  const tipY =
    tipPrice != null ? series.priceToCoordinate(tipPrice) : null;
  const labelPrices =
    tipY != null && Number.isFinite(Number(tipY))
      ? prices.filter((price) => {
          const y = series.priceToCoordinate(price);
          if (y == null || !Number.isFinite(Number(y))) return true;
          return Math.abs(Number(y) - Number(tipY)) >= Y_AXIS_LAST_VALUE_BADGE_CLEARANCE_PX;
        })
      : prices;

  while (ticksRef.current.length > labelPrices.length) {
    const line = ticksRef.current.pop();
    if (line) {
      try {
        series.removePriceLine(line);
      } catch {
        /* ignore */
      }
    }
  }

  const labelBg = axisBackdrop === "surface" ? resolveFsColor("--fs-surface") : chartPlotBackdropColor(chart);
  for (let i = 0; i < labelPrices.length; i++) {
    const price = labelPrices[i]!;
    const existing = ticksRef.current[i];
    const opts = yAxisLabelOnlyOptions(labelBg);
    if (existing) {
      existing.applyOptions({ price, ...opts });
    } else {
      ticksRef.current.push(series.createPriceLine({ price, ...opts }));
    }
  }
  if (hideHorzGridlines) {
    clearPriceGridlines(series);
  } else {
    priceGridlinesFor(series).setPrices(prices, yAxisGridlineColor());
  }
}

/**
 * In-bar series markers scale with `barSpacing` (LWCharts uses clamp(barSpacing, 12, 30) for shape height).
 */

function isTouchLikeChartDevice(): boolean {
  if (typeof window === "undefined") return false;
  return (
    window.matchMedia("(pointer: coarse)").matches || window.matchMedia("(max-width: 767px)").matches
  );
}

type OverviewHoverUi = {
  point: { x: number; y: number };
  price: number;
  timeUnix: number;
  sessionPhaseLabel: string | null;
  axisLabel: {
    leftPx: number;
    label: string;
  };
};

function overviewHoverUiEqual(a: OverviewHoverUi | null, b: OverviewHoverUi | null): boolean {
  if (a === b) return true;
  if (a == null || b == null) return false;
  return (
    a.point.x === b.point.x &&
    a.point.y === b.point.y &&
    a.price === b.price &&
    a.timeUnix === b.timeUnix &&
    (a.sessionPhaseLabel ?? null) === (b.sessionPhaseLabel ?? null) &&
    a.axisLabel.leftPx === b.axisLabel.leftPx &&
    a.axisLabel.label === b.axisLabel.label
  );
}

function overviewBaselineOptions(
  open: number,
  variant: "bright" | "dim",
  lightweight = false,
  relativeGradient = false,
  /** Crypto asset charts: hide the colored last-price axis tag (header shows live price). */
  hideLastValueTag = false,
  /**
   * Tip vs prior-close: marker / last-price badge hue only.
   * Line stays multicolor (green above baseline, red below); area fills stay clear.
   */
  sessionAboveOpen = true,
) {
  const fills = baselineUpDownFillColors(variant);
  const sessionColor = resolveFsColor(sessionAboveOpen ? "--fs-up" : "--fs-down");
  const base = {
    baseValue: { type: "price" as const, price: open },
    relativeGradient,
    lineWidth: 2 as const,
    // Straight segments — Curved over-smooths dense 1D / live ticks.
    lineType: LineType.Simple,
    priceLineVisible: false,
    // Crypto: adaptive minMove — LWC default 0.01 blows out PEPE-scale Y-axes into ±0.06.
    ...(hideLastValueTag
      ? { priceFormat: cryptoUsdPriceFormat(open > 0 ? open : 1, formatCryptoUsdAxis) }
      : {}),
    // Crypto shows the header's live price as an axis badge instead (`livePriceBadgeUsd`).
    lastPriceAnimation:
      lightweight || hideLastValueTag
        ? LastPriceAnimationMode.Disabled
        : LastPriceAnimationMode.OnDataUpdate,
  };
  if (variant === "bright") {
    return {
      ...base,
      lastValueVisible: !lightweight && !hideLastValueTag,
      ...fills,
      crosshairMarkerVisible: !lightweight,
      crosshairMarkerRadius: 5,
      crosshairMarkerBorderColor: sessionColor,
      crosshairMarkerBackgroundColor: chartMarkerDiscFillColor(),
      crosshairMarkerBorderWidth: 2,
    };
  }
  return {
    ...base,
    lastValueVisible: false,
    ...fills,
    lastPriceAnimation: LastPriceAnimationMode.Disabled,
    // Multi-session: keep the hover disc on overnight/pre when scrubbing the dim segment.
    crosshairMarkerVisible: !lightweight,
    crosshairMarkerRadius: 5,
    crosshairMarkerBorderColor: sessionColor,
    crosshairMarkerBackgroundColor: chartMarkerDiscFillColor(),
    crosshairMarkerBorderWidth: 2,
  };
}

function ymdToBarTime(ymd: string, data: readonly { time: UTCTimestamp }[]): UTCTimestamp | null {
  const t = chartBarTimeForYmd(ymd, data);
  return t == null ? null : (t as UTCTimestamp);
}

/** Left-to-right reveal clip — matches Metrics / Multichart line enter animation. */
function applyHoldingsLineRevealClip(el: HTMLElement | null, progress: number): void {
  if (!el) return;
  if (progress >= 1) {
    el.style.clipPath = "";
    return;
  }
  const rightInset = (1 - progress) * 100;
  el.style.clipPath = `inset(0 ${rightInset}% 0 0)`;
}

function tradeMarkersForChart(
  tradeMarkers: readonly HoldingsTradeMarker[],
  data: readonly { time: UTCTimestamp }[],
): SeriesMarker<UTCTimestamp>[] {
  const out: SeriesMarker<UTCTimestamp>[] = [];
  // One hollow disc per calendar day + side. Insiders can file hundreds of sells on
  // overlapping days — stacking every filing as an LWC marker makes crosshair hover lag.
  const seen = new Set<string>();
  const sorted = [...tradeMarkers].sort((a, b) => a.date.localeCompare(b.date));
  for (const tm of sorted) {
    const key = `${tm.date}|${tm.side}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const time = ymdToBarTime(tm.date, data);
    if (time == null) continue;
    const stroke = tm.side === "buy" ? resolveFsColor("--fs-up") : resolveFsColor("--fs-down");
    out.push(...hollowInBarCircleMarkers(time, stroke, 2));
  }
  return out;
}

function costBasisPriceLineTitle(price: number): string {
  const s = price.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `My cost / sh: $${s}`;
}

function ymdFromUnixSeconds(sec: number): string | null {
  if (!Number.isFinite(sec)) return null;
  try {
    return new Date(sec * 1000).toISOString().slice(0, 10);
  } catch {
    return null;
  }
}

/** `ymd` is yyyy-MM-dd (UTC calendar day of the bar). */
function formatTradeTooltipDateHeader(ymd: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return ymd;
  const [y, mo, d] = ymd.split("-").map((x) => Number.parseInt(x, 10));
  return new Date(Date.UTC(y, mo - 1, d)).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

type HoldingsBandsOverlayProps = {
  layouts: readonly QuarterBandPixelLayout[];
  earlierSummary: { purchaseCount: number; sellCount: number } | null;
  earlierLines: readonly string[];
  plotInsetTop: string;
  plotInsetBottom: string;
  plotBackdrop: "panel" | "surface";
};

/** Isolated from PriceChart hover state so crosshair moves do not re-render quarter fills. */
const HoldingsQuarterBandsOverlay = memo(function HoldingsQuarterBandsOverlay({
  layouts,
  earlierSummary,
  earlierLines,
  plotInsetTop,
  plotInsetBottom,
  plotBackdrop,
}: HoldingsBandsOverlayProps) {
  if (layouts.length === 0 && !earlierSummary) return null;

  const insetStyle = { top: plotInsetTop, bottom: plotInsetBottom };

  return (
    <>
      <div
        className="pointer-events-none absolute right-0 left-0 z-[5] overflow-hidden [contain:strict]"
        style={insetStyle}
        aria-hidden
      >
        {earlierSummary ? (
          <div
            className="absolute top-0 left-0 rounded-sm border-t-[3px] border-fg-subtle bg-[rgba(113,113,122,0.14)] dark:bg-[rgba(113,113,122,0.22)]"
            style={{ width: HOLDINGS_EARLIER_BAND_WIDTH_PX, height: HOLDINGS_EARLIER_BAND_HEIGHT }}
          />
        ) : null}
        {layouts.map(({ key, left, width, topPx, band }) => {
          const isBuy = band.side === "buy";
          return (
            <div
              key={`${key}-fill`}
              className="absolute [contain:paint]"
              style={{ left, width, top: topPx, bottom: 0 }}
            >
              <div
                className={cn("h-full border-t-[3px]", isBuy ? "border-up" : "border-down")}
                style={{
                  background: holdingsQuarterBandFill(isBuy ? "buy" : "sell", plotBackdrop),
                }}
              />
            </div>
          );
        })}
      </div>
      <div
        className="pointer-events-none absolute right-0 left-0 z-[11] overflow-visible"
        style={insetStyle}
        aria-hidden
      >
        {earlierSummary ? (
          <div
            className="absolute top-0 left-0 flex flex-col items-center gap-0.5 px-1 pt-2 text-center leading-tight"
            style={{ width: HOLDINGS_EARLIER_BAND_WIDTH_PX }}
          >
            <span className="text-[9px] font-semibold text-fg-muted sm:text-[10px]">&lt; Earlier</span>
            {earlierLines.map((line) => (
              <span key={line} className="text-[9px] font-medium text-fg-muted sm:text-[10px]">
                {line}
              </span>
            ))}
          </div>
        ) : null}
        {layouts.map(({ key, left, width, topPx, heightPx, band }) => {
          const isBuy = band.side === "buy";
          return (
            <div
              key={`${key}-label`}
              className="absolute flex justify-center px-0.5 pt-2"
              style={{ left, width, top: topPx, height: heightPx }}
            >
              <div
                className={cn(
                  "flex flex-col items-center gap-0 px-0.5 text-center leading-tight [text-shadow:var(--fs-chart-value-label-shadow)]",
                  isBuy ? "text-up" : "text-down",
                )}
              >
                <span className="text-[9px] font-semibold sm:text-[10px]">{band.actionLabel}</span>
                {band.pctLabel ? (
                  <span className="text-[9px] font-medium tabular-nums sm:text-[10px]">{band.pctLabel}</span>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
    </>
  );
});

const TOOLTIP_MAX_W = 280;
const TOOLTIP_GAP_PX = 6;
const TOOLTIP_EDGE_PAD = 8;

/** Keeps tooltips inside the chart box, flips below the crosshair when there is not enough room above (avoids clipping + large offset). */
function layoutPointTooltip(
  hover: { x: number; y: number },
  containerWidth: number,
  chartHeight: number,
  estimatedHeight: number,
): { left: number; top: number; transform: string } {
  const left = Math.min(
    Math.max(TOOLTIP_EDGE_PAD, hover.x + TOOLTIP_GAP_PX),
    Math.max(TOOLTIP_EDGE_PAD, containerWidth - TOOLTIP_MAX_W - TOOLTIP_EDGE_PAD),
  );
  const minTop = TOOLTIP_EDGE_PAD;
  const bottomLimit = chartHeight - TOOLTIP_EDGE_PAD;
  const placeAbove = hover.y >= estimatedHeight + TOOLTIP_GAP_PX + minTop;

  if (placeAbove) {
    return { left, top: hover.y - TOOLTIP_GAP_PX, transform: "translateY(-100%)" };
  }
  const top = Math.max(minTop, Math.min(hover.y + TOOLTIP_GAP_PX, bottomLimit - estimatedHeight));
  return { left, top, transform: "none" };
}

export function PriceChart({
  kind,
  symbol,
  range,
  series = "price",
  height = 422,
  onDisplayChange,
  initialChart,
  liveSessionMinute: liveSessionMinuteProp,
  liveSpotUsd = null,
  liveQuotedAtSec = null,
  livePriceBadgeUsd = null,
  valueStyle = "usd",
  livePostMarketTailTimeUnix = null,
  holdingsStyle = false,
  holdingsPlotBackdrop = "panel",
  tradeMarkers = EMPTY_TRADE_MARKERS,
  holdingsQuarterBands = EMPTY_HOLDINGS_QUARTER_BANDS,
  holdingsEarlierSummary = null,
  tradeTooltipItems = [],
  costBasisPrice = null,
  previousCloseBaseline = null,
  chartDataCadence = "default",
  screenshotPreviewMode = false,
  screenshotChartBlockHeightPx,
  screenshotDisplayOptions,
}: Props) {
  const chartThemePaintKey = useChartThemePaintKey();
  const holdingsStyleRef = useRef(holdingsStyle);
  const holdingsPlotBackdropRef = useRef(holdingsPlotBackdrop);
  const chartMetricSeriesRef = useRef(series);
  const kindRef = useRef(kind);
  const fx = valueStyle === "fx";
  const fxRef = useRef(fx);
  fxRef.current = fx;
  const rangeRef = useRef(range);
  const loadingRef = useRef(true);
  const screenshotPreviewModeRef = useRef(screenshotPreviewMode);
  const screenshotShowVerticalLegendRef = useRef(screenshotDisplayOptions?.showVerticalLegend ?? true);
  const screenshotShowHorizontalLegendRef = useRef(screenshotDisplayOptions?.showHorizontalLegend ?? true);
  const screenshotShowRangeBadgesRef = useRef(screenshotDisplayOptions?.showRangeBadges ?? true);

  const screenshotShowVerticalLegend = screenshotDisplayOptions?.showVerticalLegend ?? true;
  const screenshotShowHorizontalLegend = screenshotDisplayOptions?.showHorizontalLegend ?? true;
  const screenshotShowRangeBadges = screenshotDisplayOptions?.showRangeBadges ?? true;
  const chartHeight =
    screenshotPreviewMode && screenshotChartBlockHeightPx != null
      ? screenshotChartBlockHeightPx
      : height;

  useEffect(() => {
    screenshotPreviewModeRef.current = screenshotPreviewMode;
  }, [screenshotPreviewMode]);

  useEffect(() => {
    screenshotShowVerticalLegendRef.current = screenshotShowVerticalLegend;
    screenshotShowHorizontalLegendRef.current = screenshotShowHorizontalLegend;
    screenshotShowRangeBadgesRef.current = screenshotShowRangeBadges;
  }, [screenshotShowVerticalLegend, screenshotShowHorizontalLegend, screenshotShowRangeBadges]);

  useEffect(() => {
    holdingsStyleRef.current = holdingsStyle;
  }, [holdingsStyle]);

  useEffect(() => {
    holdingsPlotBackdropRef.current = holdingsPlotBackdrop;
  }, [holdingsPlotBackdrop]);

  useEffect(() => {
    holdingsQuarterBandsRef.current = holdingsQuarterBands;
    syncQuarterBandLayoutsRef.current?.();
  }, [holdingsQuarterBands]);

  useEffect(() => {
    chartMetricSeriesRef.current = series;
  }, [series]);

  const containerRef = useRef<HTMLDivElement>(null);
  const initialConsumedRef = useRef(false);
  /** Latest-request-wins for chart JSON loads and live polls. */
  const chartRequestGenRef = useRef(0);
  const wrapRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<"Baseline"> | ISeriesApi<"Area"> | null>(null);
  /** Holdings only: white area underlay (below blue gradient + line). */
  const holdingsFillUnderlayRef = useRef<ISeriesApi<"Area"> | null>(null);
  const liveSessionSpanSeriesRef = useRef<ISeriesApi<"Line"> | null>(null);
  const baselinePriceLineRef = useRef<IPriceLine | null>(null);
  const sessionOpenPriceRef = useRef<number | null>(null);
  const sessionHighPriceLineRef = useRef<IPriceLine | null>(null);
  const sessionLowPriceLineRef = useRef<IPriceLine | null>(null);
  const scaleTopPriceLineRef = useRef<IPriceLine | null>(null);
  const scaleBottomPriceLineRef = useRef<IPriceLine | null>(null);
  const yAxisTickLinesRef = useRef<IPriceLine[]>([]);
  const costBasisLineRef = useRef<IPriceLine | null>(null);
  const markersRef = useRef<ISeriesMarkersPluginApi<UTCTimestamp> | null>(null);
  /** Base in-bar marker templates (before bar-spacing scale) for overview. */
  const overviewInBarMarkersRef = useRef<SeriesMarker<UTCTimestamp>[] | null>(null);
  const rescaleOverviewInBarMarkersRef = useRef<(() => void) | null>(null);
  const syncRangePriceBadgesRef = useRef<(() => void) | null>(null);
  const syncQuarterBandLayoutsRef = useRef<(() => void) | null>(null);
  const holdingsQuarterBandsRef = useRef(holdingsQuarterBands);
  const [quarterBandLayouts, setQuarterBandLayouts] = useState<QuarterBandPixelLayout[]>([]);
  /** Fixed per-phase BaselineSeries — hover only toggles bright/dim styles (no setData). */
  const splitSeriesBundleRef = useRef<{
    byPhase: Map<Stock1DMultiSessionPhase, ISeriesApi<"Baseline">>;
    order: Stock1DMultiSessionPhase[];
    latest: Stock1DMultiSessionPhase;
    /** Tip / markers / price-lines host (always the latest phase series). */
    tip: ISeriesApi<"Baseline">;
  } | null>(null);
  /** Multi-session hover: phase under cursor (`null` / `__latest__` = idle latest bright). */
  const multiSessionHighlightPhaseRef = useRef<string | null>(null);
  const applyMultiSessionHighlightRef = useRef<(phase: StockChartPoint["sessionPhase"] | null) => void>(
    () => {},
  );
  const multiSessionPaintOptsRef = useRef<{
    open: number;
    relGrad: boolean;
    hideBottomFill: boolean;
    hideTopFill: boolean;
    sessionAboveOpen: boolean;
    autoscaleWithPrior: (original: () => AutoscaleInfo | null) => AutoscaleInfo | null;
  } | null>(null);
  const pointsRef = useRef<StockChartPoint[]>([]);
  const liveSessionChartMetaRef = useRef<{
    ymd: string;
    dataLen: number;
    timeZone: string;
  } | null>(null);
  const containerWidthRef = useRef(0);
  const hideMobileYAxisLabelsRef = useRef(false);
  const mobileHoverPointRef = useRef<{ x: number; y: number } | null>(null);
  const mobileScrubApplyRef = useRef<
    ((point: { x: number; y: number }, bar: StockChartPoint) => void) | null
  >(null);
  const mobileScrubClearRef = useRef<(() => void) | null>(null);

  const [loading, setLoading] = useState(true);
  const [points, setPoints] = useState<StockChartPoint[]>([]);
  const [clientMinuteBars, setClientMinuteBars] = useState<StockChartPoint[]>(() => {
    if (holdingsStyle || kind !== "stock" || range !== "1D") return [];
    if (getUsEquityMarketSession(new Date()) !== "regular") return [];
    const sessionYmd = usSessionYmdFromUnixSeconds(Math.floor(Date.now() / 1000));
    return readStock1DSessionBarsFromStorage(symbol, sessionYmd);
  });
  const [liveSessionMinute, setLiveSessionMinute] = useState(() =>
    resolveInitialLiveSessionMinute(liveSessionMinuteProp, initialChart, kind, symbol),
  );
  const liveSessionMinuteRef = useRef(liveSessionMinute);
  liveSessionMinuteRef.current = liveSessionMinute;
  const [sessionNowMs, setSessionNowMs] = useState(() => Date.now());

  useEffect(() => {
    setLiveSessionMinute(resolveInitialLiveSessionMinute(liveSessionMinuteProp, initialChart, kind, symbol));
  }, [kind, symbol, range, holdingsStyle, liveSessionMinuteProp, initialChart?.liveSessionMinute]);

  useEffect(() => {
    if (kind !== "stock" || range !== "1D" || holdingsStyle) return;
    if (getUsEquityMarketSession(new Date()) !== "regular") return;
    setSessionNowMs(Date.now());
    const id = window.setInterval(() => setSessionNowMs(Date.now()), STOCK_1D_LIVE_SESSION_CLOCK_TICK_MS);
    return () => window.clearInterval(id);
  }, [kind, range, holdingsStyle]);

  useEffect(() => {
    if (kind !== "stock" || range !== "1D" || holdingsStyle) return;
    if (getUsEquityMarketSession(new Date()) !== "regular") return;
    if (liveSpotUsd == null || !Number.isFinite(liveSpotUsd) || liveSpotUsd <= 0) return;
    setSessionNowMs(Date.now());
  }, [kind, range, holdingsStyle, liveSpotUsd]);

  useEffect(() => {
    if (holdingsStyle || kind !== "stock" || range !== "1D") {
      setClientMinuteBars([]);
      return;
    }
    if (getUsEquityMarketSession(new Date()) !== "regular") {
      setClientMinuteBars([]);
      return;
    }
    const sessionYmd = usSessionYmdFromUnixSeconds(Math.floor(Date.now() / 1000));
    setClientMinuteBars(readStock1DSessionBarsFromStorage(symbol, sessionYmd));
  }, [kind, symbol, range, holdingsStyle]);

  useEffect(() => {
    if (holdingsStyle || kind !== "stock" || range !== "1D") return;
    if (liveSessionMinute) return;
    if (getUsEquityMarketSession(new Date()) !== "regular") return;
    if (liveSpotUsd == null || !Number.isFinite(liveSpotUsd) || liveSpotUsd <= 0) return;
    const now = new Date(sessionNowMs);
    const sessionYmd = usSessionYmdFromUnixSeconds(Math.floor(now.getTime() / 1000));
    const bar = liveSpotToMinuteBar(liveSpotUsd, sessionYmd, now);
    if (!bar) return;
    setClientMinuteBars((prev) => {
      const merged = mergeStockChartPointsByTime([prev, [bar]]);
      writeStock1DSessionBarsToStorage(symbol, sessionYmd, merged);
      return merged;
    });
  }, [holdingsStyle, kind, range, liveSessionMinute, liveSpotUsd, sessionNowMs, symbol]);

  const chartSourcePoints = useMemo(
    () =>
      liveSessionMinute
        ? points
        : clientMinuteBars.length
          ? mergeStockChartPointsByTime([points, clientMinuteBars])
          : points,
    [points, clientMinuteBars, liveSessionMinute],
  );

  const dataTimeZoneHint = useMemo(
    () =>
      chartSourcePoints.find((p) => typeof p.timeZone === "string" && p.timeZone.length > 0)?.timeZone ??
      (kind === "stock" ? "America/New_York" : "UTC"),
    [chartSourcePoints, kind],
  );

  const liveSessionChartOptions = useMemo(
    () => ({ liveSessionMinute }),
    [liveSessionMinute],
  );

  const chartPoints = useMemo(() => {
    if (fx) return chartSourcePoints;
    const now = new Date(sessionNowMs);
    // Crypto 24H: keep 2m history; pin only the tip to the header's live WS price + timestamp.
    if (
      kind === "crypto" &&
      range === "1D" &&
      !holdingsStyle &&
      series === "price" &&
      isCryptoLive1DSymbol(symbol)
    ) {
      const last = chartSourcePoints[chartSourcePoints.length - 1];
      if (
        !shouldAcceptLiveSpotForChartTail({
          liveQuotedAtSec,
          lastPointTimeSec: last?.time,
        })
      ) {
        return chartSourcePoints;
      }
      return pinCryptoLive1DChartTip(chartSourcePoints, liveSpotUsd, liveQuotedAtSec);
    }
    if (kind === "crypto" && range !== "1D" && !holdingsStyle && series === "price") {
      return pinCryptoRangeTipToLive(chartSourcePoints, livePriceBadgeUsd, Math.floor(Date.now() / 1000))
        .points;
    }
    // JPM/TSLA: Robinhood-style multi-session 1D — pin live tip onto the 12a–8p line.
    if (
      kind === "stock" &&
      range === "1D" &&
      !holdingsStyle &&
      series === "price" &&
      stockChartPointsHaveSessionPhases(chartSourcePoints)
    ) {
      return mergeLiveSpotIntoMultiSessionPoints(
        chartSourcePoints,
        liveSpotUsd,
        now,
        livePostMarketTailTimeUnix,
      );
    }
    // Live share-price pin only for Price series — market cap / return stay last-session EODHD.
    if (
      kind === "stock" &&
      range === "1D" &&
      !holdingsStyle &&
      liveSessionMinute &&
      series === "price"
    ) {
      const last = chartSourcePoints[chartSourcePoints.length - 1];
      const acceptLive = shouldAcceptLiveSpotForChartTail({
        liveQuotedAtSec,
        lastPointTimeSec: last?.time,
      });
      if (usesStock1DLiveWsMinutePipeline(symbol, now)) {
        return pinLiveWsMinuteChartTail(
          chartSourcePoints,
          acceptLive ? liveSpotUsd : null,
          now,
          STOCK_1D_LIVE_SESSION_TZ,
          liveQuotedAtSec,
        );
      }
      // tip=tiingo RTH forming — same last-bar pin as WS; header + chart share accepted tip.
      if (
        usesStock1DLiveTiingoRthChart(symbol, now) ||
        usesStock1DLiveFormingSessionChart(symbol, now)
      ) {
        return pinLiveWsMinuteChartTail(
          chartSourcePoints,
          acceptLive ? liveSpotUsd : null,
          now,
          STOCK_1D_LIVE_SESSION_TZ,
          liveQuotedAtSec,
        );
      }
      if (usesStock1DLiveWsPostMarketChart(symbol, now)) {
        return pinLiveWsPostMarketChartTail(
          chartSourcePoints,
          acceptLive ? liveSpotUsd : null,
          now,
          STOCK_1D_LIVE_SESSION_TZ,
          livePostMarketTailTimeUnix,
        );
      }
    }
    // Prior-session 1D (non-live): render EODHD/Tiingo completed day as-is (header carries live spot).
    // Tip=tiingo RTH is a forming session — do not freeze on this short-circuit.
    if (
      kind === "stock" &&
      range === "1D" &&
      !holdingsStyle &&
      !liveSessionMinute &&
      !usesStock1DLiveFormingSessionChart(symbol, now)
    ) {
      return chartSourcePoints;
    }
    if (
      kind !== "stock" ||
      range !== "1D" ||
      holdingsStyle ||
      liveSessionMinute
    ) {
      return chartSourcePoints;
    }
    if (!shouldUseStock1DLiveSessionChart(kind, range, chartSourcePoints, holdingsStyle)) {
      return chartSourcePoints;
    }
    const lastSrc = chartSourcePoints[chartSourcePoints.length - 1];
    const spotForPin = shouldAcceptLiveSpotForChartTail({
      liveQuotedAtSec,
      lastPointTimeSec: lastSrc?.time,
    })
      ? liveSpotUsd
      : null;
    const prepared = prepareStock1DLiveSessionChartPoints(
      chartSourcePoints,
      spotForPin,
      STOCK_1D_LIVE_SESSION_TZ,
      now,
      undefined,
      undefined,
      liveSessionChartOptions,
    );
    if (prepared.length) {
      return pinLiveSessionChartPointsToSpot(
        prepared,
        spotForPin,
        now,
        liveSessionChartOptions,
      );
    }
    const sessionYmd = resolveStock1DLiveSessionYmd(
      chartSourcePoints,
      STOCK_1D_LIVE_SESSION_TZ,
      now,
      liveSessionChartOptions,
    );
    if (!sessionYmd) return chartSourcePoints;
    const filtered = filterStock1DLiveSessionPointsByTimeWindow(
      chartSourcePoints,
      sessionYmd,
      STOCK_1D_LIVE_SESSION_TZ,
      now,
      liveSessionChartOptions,
    );
    if (!filtered.length) return chartSourcePoints;
    const last = filtered[filtered.length - 1]!;
    const useLiveSpot =
      stock1DUsesLiveSessionClock(now, liveSessionChartOptions) &&
      liveSpotUsd != null &&
      Number.isFinite(liveSpotUsd) &&
      liveSpotUsd > 0;
    const tailValue = useLiveSpot ? liveSpotUsd : last.value;
    return appendLiveSessionNowTail(
      filtered,
      tailValue,
      sessionYmd,
      STOCK_1D_LIVE_SESSION_TZ,
      now,
      liveSessionChartOptions,
    );
  }, [fx, kind, range, holdingsStyle, liveSessionMinute, series, symbol, chartSourcePoints, liveSpotUsd, liveQuotedAtSec, livePriceBadgeUsd, livePostMarketTailTimeUnix, sessionNowMs, liveSessionChartOptions]);
  const hasChartPoints = chartPoints.length > 0;
  /** Series identity — live ticks within it never bring the skeleton back. */
  const skeletonDataKey = `${kind}|${symbol}|${range}|${series}`;
  const skeletonRevealedKeyRef = useRef<string | null>(null);
  const [hoverPrice, setHoverPrice] = useState<number | null>(null);
  const [hoverTimeUnix, setHoverTimeUnix] = useState<number | null>(null);
  const [hoverPoint, setHoverPoint] = useState<{ x: number; y: number } | null>(null);
  const hoverPointRef = useRef<{ x: number; y: number } | null>(null);
  const hoverPointRafRef = useRef<number>(0);
  const [ready, setReady] = useState(false);
  /** Avoid re-running series setData when only ready flips. */
  const readyRef = useRef(false);
  /**
   * Skeleton stays up a beat after data is ready so LWCharts can paint setData —
   * otherwise range switches flash an empty pane between skeleton and the line.
   */
  const [showSkeleton, setShowSkeleton] = useState(true);
  const skeletonRevealRafRef = useRef(0);
  const [containerWidth, setContainerWidth] = useState(0);
  const [rangeOpenBadge, setRangeOpenBadge] = useState<RangeChartPriceBadge | null>(null);
  const [rangeHighBadge, setRangeHighBadge] = useState<RangeChartPriceBadge | null>(null);
  const [rangePriorCloseBadge, setRangePriorCloseBadge] = useState<RangeChartPriceBadge | null>(null);
  const previousCloseBaselineRef = useRef(previousCloseBaseline);
  previousCloseBaselineRef.current = previousCloseBaseline;
  const livePriceBadgeUsdRef = useRef(livePriceBadgeUsd);
  livePriceBadgeUsdRef.current = livePriceBadgeUsd;
  const livePriceBadgeLineRef = useRef<LivePriceBadgeLine | null>(null);
  const [periodAxisLabels, setPeriodAxisLabels] = useState<OverviewAxisLabel[]>([]);
  const periodAxisLabelsRef = useRef<OverviewAxisLabel[]>([]);
  const [hoverAxisLabel, setHoverAxisLabel] = useState<{ leftPx: number; label: string } | null>(
    null,
  );
  const hoverTimeRef = useRef<Time | null>(null);
  const hoverPriceValueRef = useRef<number | null>(null);
  const hoverTimeUnixValueRef = useRef<number | null>(null);
  const hoverAxisLabelStateRef = useRef<{ leftPx: number; label: string } | null>(null);
  const crosshairHoveredRef = useRef(false);
  const dataTimeZoneRef = useRef("America/New_York");
  const overviewBottomAxisModeRef = useRef<OverviewBottomAxisMode>("calendar");
  const overviewCrosshairLabelByBarTimeRef = useRef<Map<number, string> | null>(null);
  const [overviewHover, setOverviewHover] = useState<OverviewHoverUi | null>(null);
  const overviewHoverDraftRef = useRef<OverviewHoverUi | null>(null);
  const overviewHoverRafRef = useRef(0);
  /** Public-style live tip pulse at the last 1D bar (forming session only). */
  const [liveTipPulse, setLiveTipPulse] = useState<{
    left: number;
    top: number;
    color: string;
  } | null>(null);
  /** Mobile overview scrub: drives header price via `crosshairForHeader` (no in-chart tooltip). */
  const [mobileOverviewHeaderCrosshair, setMobileOverviewHeaderCrosshair] = useState<{
    price: number;
    timeUnix: number;
    periodLabel: string | null;
  } | null>(null);
  const setMobileOverviewHeaderCrosshairRef = useRef(setMobileOverviewHeaderCrosshair);
  setMobileOverviewHeaderCrosshairRef.current = setMobileOverviewHeaderCrosshair;
  const holdingsHoverDraftRef = useRef<{
    price: number | null;
    timeUnix: number | null;
    point: { x: number; y: number } | null;
    axisLabel: { leftPx: number; label: string } | null;
  } | null>(null);
  const holdingsHoverRafRef = useRef(0);
  const holdingsTradeTooltipLastKeyRef = useRef<string | null>(null);
  const quarterBandLayoutsRef = useRef<QuarterBandPixelLayout[]>([]);
  const holdingsPriceTooltipRef = useRef<HTMLDivElement>(null);
  const holdingsPriceTooltipTextRef = useRef<HTMLParagraphElement>(null);
  const holdingsTradeTooltipRef = useRef<HTMLDivElement>(null);
  const holdingsTradeTooltipBodyRef = useRef<HTMLDivElement>(null);
  const holdingsHoverAxisLabelRef = useRef<HTMLSpanElement>(null);
  const holdingsPeriodAxisRowRef = useRef<HTMLDivElement>(null);
  const holdingsClearHoverDomRef = useRef<(() => void) | null>(null);
  const holdingsLineEnterCancelRef = useRef<(() => void) | null>(null);
  const holdingsLineEnterDoneRef = useRef(true);
  const holdingsLineAnimKeyRef = useRef("");
  const holdingsDeferredMarkersRef = useRef<SeriesMarker<UTCTimestamp>[]>([]);
  const tooltipByDateRef = useRef<Map<string, string[]>>(new Map());
  const dimOverlayRef = useRef<HTMLDivElement>(null);
  const stock1DMultiSession = useMemo(
    () => !fx && !holdingsStyle && range === "1D" && stockChartPointsHaveSessionPhases(points),
    [fx, holdingsStyle, range, points],
  );

  const stock1DLiveSession = useMemo(
    () =>
      !fx &&
      shouldUseStock1DLiveSessionChart(kind, range, points, holdingsStyle) &&
      // Multi-session tip charts own the 12a–8p pin — not the 9:30–16:00 live-session axis.
      !stock1DMultiSession,
    [fx, kind, range, points, holdingsStyle, stock1DMultiSession],
  );

  /** Live 24/7 crypto 1D (BTC): Google-Finance-style rolling-24h hour axis + subtle gridlines. */
  const cryptoLive1DAxis = useMemo(
    () => kind === "crypto" && range === "1D" && !holdingsStyle && isCryptoLive1DSymbol(symbol),
    [kind, range, holdingsStyle, symbol],
  );

  /**
   * Asset plot chrome: hide horz price grid, vignette dots, bottom-axis ruler ticks.
   * Gate DOM chrome until after mount so SSR HTML matches the first client paint (avoids hydration mismatch).
   */
  const assetPlotChrome = true;
  const assetPlotChromeRef = useRef(assetPlotChrome);
  assetPlotChromeRef.current = assetPlotChrome;
  const [assetPlotChromeMounted, setAssetPlotChromeMounted] = useState(false);
  useEffect(() => {
    setAssetPlotChromeMounted(true);
  }, []);
  const showAssetPlotChrome = assetPlotChrome && assetPlotChromeMounted;

  /**
   * Log price axis for long crypto ranges (BTC 5Y/ALL): $0.06 → $150k spans ~6 orders of
   * magnitude, so a linear axis flattens years of early history. Price/marketCap only —
   * the return series is already normalized to a 100-based index.
   */
  const logPriceScale = useMemo(
    () =>
      !holdingsStyle &&
      (series === "price" || series === "marketCap") &&
      usesCryptoLogPriceScale(symbol, range),
    [holdingsStyle, series, symbol, range],
  );
  const logPriceScaleRef = useRef(logPriceScale);
  useEffect(() => {
    logPriceScaleRef.current = logPriceScale;
  }, [logPriceScale]);

  const overviewBottomAxisMode = useMemo(() => {
    if (stock1DLiveSession || stock1DMultiSession) return "hour" as const;
    return resolveOverviewBottomAxisMode(range, chartPoints);
  }, [range, chartPoints, stock1DLiveSession, stock1DMultiSession]);

  const stock1DLiveSessionRef = useRef(stock1DLiveSession);
  useEffect(() => {
    stock1DLiveSessionRef.current = stock1DLiveSession;
  }, [stock1DLiveSession]);

  const stock1DMultiSessionRef = useRef(stock1DMultiSession);
  useEffect(() => {
    stock1DMultiSessionRef.current = stock1DMultiSession;
  }, [stock1DMultiSession]);

  const liveSpotUsdRef = useRef(liveSpotUsd);
  useEffect(() => {
    liveSpotUsdRef.current = liveSpotUsd;
  }, [liveSpotUsd]);

  /**
   * `setData` autoscales on the next frame, so axis numbers placed right after it use the old
   * range — a new low/high then runs past the outer labels. Re-place them once the scale settles.
   */
  const yAxisResyncRafRef = useRef(0);
  const resyncYAxisAfterAutoscaleRef = useRef<() => void>(() => {});
  resyncYAxisAfterAutoscaleRef.current = () => {
    cancelAnimationFrame(yAxisResyncRafRef.current);
    yAxisResyncRafRef.current = requestAnimationFrame(() => {
      yAxisResyncRafRef.current = requestAnimationFrame(() => {
        yAxisResyncRafRef.current = 0;
        const c = chartRef.current;
        const s = seriesRef.current;
        if (!c || !s || hideMobileYAxisLabelsRef.current) return;
        if (screenshotPreviewModeRef.current && !screenshotShowVerticalLegendRef.current) return;
        syncYAxisTickLabels(
          c,
          s,
          yAxisTickLinesRef,
          Y_AXIS_LABEL_COUNT,
          holdingsPlotBackdropRef.current,
          assetPlotChromeRef.current,
        );
      });
    });
  };
  useEffect(() => () => cancelAnimationFrame(yAxisResyncRafRef.current), []);

  const syncLivePriceBadgeRef = useRef<() => void>(() => {});
  syncLivePriceBadgeRef.current = () => {
    const s = seriesRef.current;
    const show =
      kindRef.current === "crypto" &&
      !holdingsStyleRef.current &&
      chartMetricSeriesRef.current === "price" &&
      !hideMobileYAxisLabelsRef.current &&
      (!screenshotPreviewModeRef.current || screenshotShowVerticalLegendRef.current);
    if (!show) {
      removeLivePriceBadgeLine(livePriceBadgeLineRef);
      return;
    }
    let price = livePriceBadgeUsdRef.current;
    if (price == null || !Number.isFinite(price) || price <= 0) {
      const pts = pointsRef.current;
      for (let i = pts.length - 1; i >= 0; i--) {
        if (isFiniteNumber(pts[i]!.value)) {
          price = pts[i]!.value;
          break;
        }
      }
    }
    syncLivePriceBadgeLine(livePriceBadgeLineRef, s, price ?? null);
  };
  useEffect(() => {
    syncLivePriceBadgeRef.current();
  }, [livePriceBadgeUsd]);

  const periodAxisSyncOptions = useMemo(
    (): OverviewPeriodAxisSyncOptions => ({
      stock1DLiveSession,
      stock1DMultiSession,
      liveSessionMinute,
      cryptoLive1D: cryptoLive1DAxis,
    }),
    [stock1DLiveSession, stock1DMultiSession, liveSessionMinute, cryptoLive1DAxis],
  );
  const periodAxisSyncOptionsRef = useRef(periodAxisSyncOptions);
  periodAxisSyncOptionsRef.current = periodAxisSyncOptions;

  const syncLiveSessionAxisLabels = useCallback(() => {
    if (!stock1DLiveSessionRef.current && !stock1DMultiSessionRef.current) return;
    const c = chartRef.current;
    const meta = liveSessionChartMetaRef.current;
    if (!c || !meta || holdingsStyleRef.current || hoverTimeRef.current != null) return;
    if (pointsRef.current.length === 0) return;
    setPeriodAxisLabelsGuarded(
      syncOverviewPeriodAxisLabels(
        c,
        pointsRef.current,
        meta.timeZone,
        "hour",
        containerWidthRef.current,
        stock1DMultiSessionRef.current
          ? { stock1DMultiSession: true }
          : { stock1DLiveSession: true, liveSessionMinute: liveSessionMinuteRef.current },
      ),
    );
    syncRangePriceBadgesRef.current?.();
  }, []);

  const syncLiveSessionAxisLabelsRef = useRef(syncLiveSessionAxisLabels);
  syncLiveSessionAxisLabelsRef.current = syncLiveSessionAxisLabels;

  const pinLiveSessionTimeScaleAndSyncAxis = useCallback(() => {
    if (!stock1DLiveSessionRef.current && !stock1DMultiSessionRef.current) return;
    const c = chartRef.current;
    const meta = liveSessionChartMetaRef.current;
    if (!c || !meta || holdingsStyleRef.current || hoverTimeRef.current != null) return;
    if (stock1DMultiSessionRef.current) {
      applyStock1DMultiSessionTimeScale(c, meta.ymd, meta.timeZone, () =>
        syncLiveSessionAxisLabelsRef.current?.(),
      );
      return;
    }
    applyStock1DLiveSessionTimeScale(
      c,
      meta.ymd,
      meta.timeZone,
      meta.dataLen,
      () => syncLiveSessionAxisLabelsRef.current?.(),
    );
  }, []);

  const pinLiveSessionTimeScaleAndSyncAxisRef = useRef(pinLiveSessionTimeScaleAndSyncAxis);
  pinLiveSessionTimeScaleAndSyncAxisRef.current = pinLiveSessionTimeScaleAndSyncAxis;

  const fitChartTimeScale = useCallback((chart: IChartApi, containerWidthPx: number, pointCount: number) => {
    if (stock1DMultiSessionRef.current) {
      const meta = liveSessionChartMetaRef.current;
      const ymd = meta?.ymd ?? resolveStock1DMultiSessionYmd(pointsRef.current);
      if (ymd) {
        applyStock1DMultiSessionTimeScale(chart, ymd, meta?.timeZone ?? STOCK_1D_LIVE_SESSION_TZ, () =>
          syncLiveSessionAxisLabelsRef.current?.(),
        );
        return;
      }
    }
    if (stock1DLiveSessionRef.current) {
      const meta = liveSessionChartMetaRef.current;
      const ymd =
        meta?.ymd ??
        resolveStock1DLiveSessionYmd(pointsRef.current, dataTimeZoneRef.current, new Date(), {
          liveSessionMinute: liveSessionMinuteRef.current,
        });
      if (ymd) {
        applyStock1DLiveSessionTimeScale(
          chart,
          ymd,
          meta?.timeZone ?? dataTimeZoneRef.current,
          meta?.dataLen ?? pointCount,
          () => syncLiveSessionAxisLabelsRef.current?.(),
        );
        return;
      }
    }
    fitOverviewChartTimeScale(
      chart,
      containerWidthPx,
      pointCount,
      {
        kind: kindRef.current,
        range: rangeRef.current,
        points: pointsRef.current,
        timeZone: dataTimeZoneRef.current,
        holdingsStyle: holdingsStyleRef.current,
        liveSessionMinute: liveSessionMinuteRef.current,
      },
    );
  }, [pinLiveSessionTimeScaleAndSyncAxis]);
  const fitChartTimeScaleRef = useRef(fitChartTimeScale);
  fitChartTimeScaleRef.current = fitChartTimeScale;

  useEffect(() => {
    kindRef.current = kind;
  }, [kind]);

  useEffect(() => {
    rangeRef.current = range;
  }, [range]);

  useEffect(() => {
    loadingRef.current = loading;
  }, [loading]);

  useEffect(() => {
    readyRef.current = ready;
  }, [ready]);

  useEffect(() => {
    overviewBottomAxisModeRef.current = overviewBottomAxisMode;
  }, [overviewBottomAxisMode]);

  const setPeriodAxisLabelsGuarded = (next: OverviewAxisLabel[]) => {
    if (overviewAxisLabelsEqual(periodAxisLabelsRef.current, next)) return;
    periodAxisLabelsRef.current = next;
    setPeriodAxisLabels(next);
  };

  const setHoverPriceGuarded = (value: number | null) => {
    if (hoverPriceValueRef.current === value) return;
    hoverPriceValueRef.current = value;
    setHoverPrice(value);
  };

  const setHoverTimeUnixGuarded = (value: number | null) => {
    if (hoverTimeUnixValueRef.current === value) return;
    hoverTimeUnixValueRef.current = value;
    setHoverTimeUnix(value);
  };

  const setHoverAxisLabelGuarded = (next: { leftPx: number; label: string } | null) => {
    const prev = hoverAxisLabelStateRef.current;
    if (prev == null && next == null) return;
    if (prev != null && next != null && prev.leftPx === next.leftPx && prev.label === next.label) return;
    hoverAxisLabelStateRef.current = next;
    setHoverAxisLabel(next);
  };

  // Portfolio (holdingsStyle) should behave like Overview: custom bottom axis + hover/badges.
  const useCustomBottomAxis = true;
  const axisRowPx = overviewChartAxisRowPx(containerWidth);
  const plotHeight = useCustomBottomAxis ? Math.max(120, chartHeight - axisRowPx) : chartHeight;
  const plotHeightRef = useRef(plotHeight);
  plotHeightRef.current = plotHeight;
  const useMobileOverviewCrosshair =
    !screenshotPreviewMode && useCustomBottomAxis && shouldHideMobileYAxisLabels(containerWidth);

  useEffect(() => {
    pointsRef.current = chartPoints;
  }, [chartPoints]);

  useEffect(() => {
    if (chartPoints.length === 0) {
      overviewCrosshairLabelByBarTimeRef.current = null;
      return;
    }
    overviewCrosshairLabelByBarTimeRef.current = buildOverviewCrosshairLabelByBarTime(
      chartPoints,
      dataTimeZoneHint,
      range,
      overviewBottomAxisMode,
    );
  }, [range, kind, chartPoints, overviewBottomAxisMode, dataTimeZoneHint]);

  useEffect(() => {
    containerWidthRef.current = containerWidth;
    hideMobileYAxisLabelsRef.current = shouldHideMobileYAxisLabels(containerWidth);
  }, [containerWidth]);

  useEffect(() => {
    if (!useMobileOverviewCrosshair || !ready) return;
    const host = wrapRef.current;
    if (!host) return;
    return attachMobilePriceChartHaptics(host, {
      getChart: () => chartRef.current,
      getPoints: () => pointsRef.current,
      onScrub: (clientX, clientY) => {
        const chart = chartRef.current;
        const apply = mobileScrubApplyRef.current;
        if (!chart || !apply) return;
        const rect = host.getBoundingClientRect();
        const x = clientX - rect.left;
        const y = clientY - rect.top;
        let bar = pointAtChartX(chart, pointsRef.current, x);
        let scrubX = x;
        if (stock1DLiveSessionRef.current || stock1DMultiSessionRef.current) {
          const extent = chartDataTimeExtent(pointsRef.current);
          if (!extent) {
            mobileScrubClearRef.current?.();
            return;
          }
          const firstX = chart.timeScale().timeToCoordinate(extent.first as UTCTimestamp);
          const lastX = chart.timeScale().timeToCoordinate(extent.last as UTCTimestamp);
          if (firstX != null && lastX != null) {
            const lo = Math.min(Number(firstX), Number(lastX));
            const hi = Math.max(Number(firstX), Number(lastX));
            if (x > hi + 6) {
              bar = nearestPointByTime(pointsRef.current, extent.last);
              scrubX = hi;
            } else if (x < lo - 6) {
              bar = nearestPointByTime(pointsRef.current, extent.first);
              scrubX = lo;
            }
          }
        }
        if (bar && isFiniteNumber(bar.time) && isFiniteNumber(bar.value)) {
          apply({ x: scrubX, y }, bar);
        }
      },
      onScrubEnd: () => {
        mobileScrubClearRef.current?.();
      },
    });
  }, [useMobileOverviewCrosshair, ready]);

  useEffect(() => {
    const chart = chartRef.current;
    const series = seriesRef.current;
    if (!chart) return;
    const hide = shouldHideMobileYAxisLabels(containerWidth);
    hideMobileYAxisLabelsRef.current = hide;
    const liveSession = stock1DLiveSessionRef.current || stock1DMultiSessionRef.current;
    chart.applyOptions({
      ...mobileOverviewChartScaleOptions(containerWidth),
      // Keep native time ticks off when using the custom bottom axis; otherwise we render
      // both native ticks and our labels (causes overlapping like "6AM 6AM").
      timeScale: {
        ...(liveSession
          ? {
              fixLeftEdge: true,
              fixRightEdge: false,
              rightOffset: 0,
              lockVisibleTimeRangeOnResize: true,
              shiftVisibleRangeOnNewBar: false,
              allowShiftVisibleRangeOnWhitespaceReplacement: false,
            }
          : mobileTimeScaleOptions(containerWidth)),
        ticksVisible: !useCustomBottomAxis,
        tickMarkFormatter: useCustomBottomAxis ? () => "" : undefined,
        minimumHeight: useCustomBottomAxis ? 0 : undefined,
      },
      crosshair: {
        mode: hide && !holdingsStyle ? CrosshairMode.Normal : CrosshairMode.Magnet,
      },
    });
    const wrapEl = wrapRef.current;
    // Skip zero-size frames during responsive layout thrash; recover on the next positive size.
    const w = wrapEl?.clientWidth ?? 0;
    if (wrapEl && shouldApplyChartResize(w, plotHeight)) {
      chart.resize(Math.max(2, w), plotHeight);
    }
    if (series) {
      if (holdingsStyle) {
        series.applyOptions({ lastValueVisible: !hide });
      } else {
        const pts = pointsRef.current;
        const openPt = pts.find((p) => isFiniteNumber(p.value));
        const relGrad =
          !hide &&
          openPt != null &&
          baselineRelativeGradientEnabled(
            pts.filter((p) => isFiniteNumber(p.time) && isFiniteNumber(p.value)).map((p) => ({
              value: p.value,
            })),
            openPt.value,
          );
        series.applyOptions({
          // Crypto: no colored last-price axis tag (CMC-style; header carries the live price).
          lastValueVisible: !hide && kindRef.current !== "crypto",
          relativeGradient: relGrad,
          lineType: LineType.Simple,
          lastPriceAnimation:
            hide ||
            kindRef.current === "crypto" ||
            !stock1DUsesLiveSessionClock(new Date(), {
              liveSessionMinute: liveSessionMinuteRef.current,
            })
              ? LastPriceAnimationMode.Disabled
              : LastPriceAnimationMode.OnDataUpdate,
          crosshairMarkerVisible: !hide,
        });
        const sessionOpen = sessionOpenPriceRef.current;
        if (
          (stock1DLiveSessionRef.current || stock1DMultiSessionRef.current) &&
          sessionOpen != null &&
          Number.isFinite(sessionOpen)
        ) {
          applyLiveSessionSeriesBadgeOptions(series, hide);
        } else {
          series.applyOptions({ priceLineVisible: false });
        }
      }
      if (hide) {
        removeYAxisTickLabels(series, yAxisTickLinesRef);
      } else if (!screenshotPreviewModeRef.current || screenshotShowVerticalLegendRef.current) {
        syncYAxisTickLabels(
        chart,
        series,
        yAxisTickLinesRef,
        Y_AXIS_LABEL_COUNT,
        holdingsPlotBackdropRef.current,
        assetPlotChromeRef.current,
      );
      } else {
        removeYAxisTickLabels(series, yAxisTickLinesRef);
      }
      syncLivePriceBadgeRef.current();
      if (pointsRef.current.some((p) => isFiniteNumber(p.time) && isFiniteNumber(p.value))) {
        fitChartTimeScale(chart, containerWidth, pointsRef.current.length);
      }
    }
  }, [containerWidth, plotHeight, holdingsStyle, useCustomBottomAxis]);

  // Long-range crypto (BTC 5Y/ALL): switch the price axis to logarithmic so early history is
  // legible. Re-place the Y-axis tick ladder since geometric vs. linear spacing differs.
  useEffect(() => {
    const chart = chartRef.current;
    const series = seriesRef.current;
    if (!chart) return;
    chart.priceScale("right").applyOptions({
      mode: logPriceScale ? PriceScaleMode.Logarithmic : PriceScaleMode.Normal,
    });
    if (
      series &&
      !shouldHideMobileYAxisLabels(containerWidthRef.current) &&
      (!screenshotPreviewModeRef.current || screenshotShowVerticalLegendRef.current)
    ) {
      syncYAxisTickLabels(
        chart,
        series,
        yAxisTickLinesRef,
        Y_AXIS_LABEL_COUNT,
        holdingsPlotBackdropRef.current,
        assetPlotChromeRef.current,
      );
    }
  }, [logPriceScale]);

  useEffect(() => {
    const series = seriesRef.current;
    if (!series || holdingsStyle || !stock1DLiveSession) return;
    const live = stock1DUsesLiveSessionClock(new Date(), { liveSessionMinute });
    series.applyOptions({
      lastPriceAnimation: live
        ? LastPriceAnimationMode.OnDataUpdate
        : LastPriceAnimationMode.Disabled,
    });
    syncRangePriceBadgesRef.current?.();
  }, [liveSessionMinute, stock1DLiveSession, holdingsStyle]);

  useEffect(() => {
    dataTimeZoneRef.current =
      points.find((p) => typeof p.timeZone === "string" && p.timeZone.length > 0)?.timeZone ??
      (kind === "stock" ? "America/New_York" : "UTC");
  }, [points, kind]);

  useEffect(() => {
    if (!useCustomBottomAxis || holdingsStyle || loading) return;
    const c = chartRef.current;
    if (!c || hoverTimeRef.current != null || pointsRef.current.length === 0) return;
    if (stock1DLiveSessionRef.current || stock1DMultiSessionRef.current) {
      pinLiveSessionTimeScaleAndSyncAxisRef.current?.();
      return;
    }
    setPeriodAxisLabelsGuarded(
      syncOverviewPeriodAxisLabels(
        c,
        pointsRef.current,
        dataTimeZoneRef.current,
        overviewBottomAxisMode,
        containerWidthRef.current,
        periodAxisSyncOptions,
      ),
    );
  }, [overviewBottomAxisMode, useCustomBottomAxis, holdingsStyle, points, containerWidth, loading, periodAxisSyncOptions]);

  // Holdings never drive the header. Mobile overview scrub updates header price; desktop keeps tip.
  const crosshairForHeader = useMemo(():
    | { price: number; timeUnix: number; periodLabel?: string | null }
    | null => {
    if (holdingsStyle || !useMobileOverviewCrosshair) return null;
    return mobileOverviewHeaderCrosshair;
  }, [holdingsStyle, useMobileOverviewCrosshair, mobileOverviewHeaderCrosshair]);

  const prevCloseBaseline1D =
    range === "1D" && !holdingsStyle && isFiniteNumber(previousCloseBaseline) && previousCloseBaseline > 0
      ? previousCloseBaseline
      : null;

  const metrics = useMemo(() => {
    const fromChart = computeChartHeaderMetrics(chartPoints, null, crosshairForHeader, prevCloseBaseline1D);
    const liveRegular =
      kind === "stock" &&
      range === "1D" &&
      series === "price" &&
      !holdingsStyle &&
      getUsEquityMarketSession(new Date()) === "regular" &&
      liveSessionMinute;
    if (
      liveRegular &&
      liveSpotUsd != null &&
      Number.isFinite(liveSpotUsd) &&
      liveSpotUsd > 0 &&
      !fromChart.isHovering
    ) {
      return { ...fromChart, displayPrice: liveSpotUsd };
    }
    return fromChart;
  }, [kind, range, series, holdingsStyle, chartPoints, crosshairForHeader, liveSpotUsd, liveSessionMinute, prevCloseBaseline1D]);

  const tooltipByDate = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const it of tradeTooltipItems) {
      const k = it.date.trim();
      if (!k) continue;
      const lines = Array.isArray(it.lines) ? it.lines.filter((s) => typeof s === "string" && s.trim()) : [];
      if (lines.length) m.set(k, lines);
    }
    return m;
  }, [tradeTooltipItems]);

  useEffect(() => {
    tooltipByDateRef.current = tooltipByDate;
  }, [tooltipByDate]);

  useEffect(() => {
    quarterBandLayoutsRef.current = quarterBandLayouts;
  }, [quarterBandLayouts]);

  const pushDisplay = useCallback(() => {
    if (!onDisplayChange) return;
    const priceTimestampLabel =
      metrics.displayTimeUnix != null && Number.isFinite(metrics.displayTimeUnix)
        ? formatAssetChartTimestamp(metrics.displayTimeUnix, {
            kind,
            timeZone: dataTimeZoneHint,
          })
        : null;
    onDisplayChange({
      // Keep header stable during background refetch — still have prior bars to display.
      loading: loading && metrics.displayPrice == null,
      empty: !loading && chartPoints.length === 0,
      displayPrice: metrics.displayPrice,
      displayChangePct: metrics.displayChangePct,
      displayChangeAbs: metrics.displayChangeAbs,
      selectionChangeAbs: metrics.selectionChangeAbs,
      selectionChangePct: metrics.selectionChangePct,
      isHovering: metrics.isHovering,
      selectionActive: metrics.selectionActive,
      periodLabelOverride: metrics.periodLabelOverride,
      priceTimestampLabel,
      scrubPeriodLabel: metrics.scrubPeriodLabel,
      sessionPhaseLabel: metrics.sessionPhaseLabel,
    });
  }, [loading, chartPoints.length, metrics, onDisplayChange, kind, dataTimeZoneHint]);

  useEffect(() => {
    pushDisplay();
  }, [pushDisplay]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    let widthTimer: ReturnType<typeof setTimeout> | null = null;
    const ro = new ResizeObserver(() => {
      if (widthTimer) clearTimeout(widthTimer);
      widthTimer = setTimeout(() => setContainerWidth(el.clientWidth), 100);
    });
    ro.observe(el);
    setContainerWidth(el.clientWidth);
    return () => {
      if (widthTimer) clearTimeout(widthTimer);
      ro.disconnect();
    };
  }, []);

  /** Reset hover + bottom axis when series/range/etc. change (avoid stale label smear while loading). */
  const clearMobileOverviewCrosshairDom = useCallback(() => {
    mobileHoverPointRef.current = null;
    setMobileOverviewHeaderCrosshairRef.current(null);
    setHoverAxisLabelGuarded(null);
    if (dimOverlayRef.current) dimOverlayRef.current.style.display = "none";
  }, []);

  const flushOverviewHover = useCallback(() => {
    overviewHoverRafRef.current = 0;
    const draft = overviewHoverDraftRef.current;
    setOverviewHover((prev) => (overviewHoverUiEqual(prev, draft) ? prev : draft));
    if (dimOverlayRef.current) {
      // Multi-session feel-test: no right-of-cursor dim (matches Yahoo/RH scrub; avoids opacity flash).
      if (draft && !stock1DMultiSessionRef.current) {
        dimOverlayRef.current.style.display = "";
        dimOverlayRef.current.style.left = `${Math.max(0, draft.point.x)}px`;
      } else {
        dimOverlayRef.current.style.display = "none";
      }
    }
  }, []);

  const scheduleOverviewHoverFlush = useCallback(() => {
    if (!overviewHoverRafRef.current) {
      overviewHoverRafRef.current = requestAnimationFrame(flushOverviewHover);
    }
  }, [flushOverviewHover]);

  const restoreTipPriceLineChromeRef = useRef<() => void>(() => {});
  const clearPinnedHoverKeyRef = useRef<() => void>(() => {});

  const clearOverviewHover = useCallback(() => {
    overviewHoverDraftRef.current = null;
    if (overviewHoverRafRef.current) {
      cancelAnimationFrame(overviewHoverRafRef.current);
      overviewHoverRafRef.current = 0;
    }
    setOverviewHover(null);
    clearMobileOverviewCrosshairDom();
    // Idle: latest session bright again; keep the current-price dash on the tip.
    applyMultiSessionHighlightRef.current?.(null);
    clearPinnedHoverKeyRef.current();
    restoreTipPriceLineChromeRef.current();
  }, [clearMobileOverviewCrosshairDom]);
  const clearOverviewHoverRef = useRef(clearOverviewHover);
  clearOverviewHoverRef.current = clearOverviewHover;
  const clearMobileOverviewCrosshairDomRef = useRef(clearMobileOverviewCrosshairDom);
  clearMobileOverviewCrosshairDomRef.current = clearMobileOverviewCrosshairDom;

  // Allow SSR/session seed only once per asset — range switches must fetch + skeleton (no stale 24H flash).
  useLayoutEffect(() => {
    initialConsumedRef.current = false;
  }, [kind, symbol, series, holdingsStyle]);

  useLayoutEffect(() => {
    hoverTimeRef.current = null;
    crosshairHoveredRef.current = false;

    overviewHoverDraftRef.current = null;
    if (overviewHoverRafRef.current) {
      cancelAnimationFrame(overviewHoverRafRef.current);
      overviewHoverRafRef.current = 0;
    }

    // Defer React state updates to avoid cascading render warnings in effects.
    requestAnimationFrame(() => {
      holdingsClearHoverDomRef.current?.();
      setHoverTimeUnixGuarded(null);
      setHoverAxisLabelGuarded(null);
      setPeriodAxisLabelsGuarded([]);
      setOverviewHover(null);
      clearMobileOverviewCrosshairDom();
    });
  }, [kind, symbol, range, series, holdingsStyle, clearMobileOverviewCrosshairDom]);
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;

    const chart = createChart(el, {
      width: Math.max(2, el.clientWidth),
      height: plotHeight,
      autoSize: false,
      layout: {
        background: { type: ColorType.Solid, color: "#00000000" },
        textColor: resolveFsColor("--fs-fg-muted"),
        fontSize: 11,
        fontFamily: "Inter, ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif",
        attributionLogo: false,
      },
      localization: {
        tickmarksPriceFormatter: HIDE_NATIVE_Y_AXIS_TICK_LABELS,
      },
      grid: {
        vertLines: { visible: false },
        // Overview: no tick grid — session high/low + dashed open use `createPriceLine` instead. Holdings: off.
        horzLines: { visible: false, color: resolveFsColor("--fs-stroke"), style: LineStyle.Solid },
      },
      ...mobileOverviewChartScaleOptions(containerWidthRef.current),
      timeScale: {
        borderVisible: false,
        ...mobileTimeScaleOptions(containerWidthRef.current),
        shiftVisibleRangeOnNewBar: false,
        ticksVisible: !useCustomBottomAxis,
        tickMarkFormatter: useCustomBottomAxis ? () => "" : undefined,
        minimumHeight: useCustomBottomAxis ? 0 : undefined,
      },
      crosshair: {
        mode:
          screenshotPreviewMode || (hideMobileYAxisLabelsRef.current && !holdingsStyleRef.current)
            ? CrosshairMode.Normal
            : CrosshairMode.Magnet,
        vertLine: {
          // Theme-aware — hard-coded dark rgba was invisible on dark chart panels.
          color: resolveFsColorWithAlpha("--fs-fg-muted", 0.55),
          labelVisible: false,
          width: 1,
          style: LineStyle.Dashed,
          visible: !screenshotPreviewMode,
        },
        horzLine: {
          visible: false,
          labelVisible: false,
        },
      },
      handleScroll: false,
      handleScale: false,
    });

    const series = holdingsStyle
      ? (() => {
          const underlay = holdingsAreaUnderlayColors(holdingsPlotBackdropRef.current, chartPlotBackdropColor(chart));
          holdingsFillUnderlayRef.current = chart.addSeries(AreaSeries, {
            lineColor: "rgba(255,255,255,0)",
            topColor: underlay.top,
            bottomColor: underlay.bottom,
            lineWidth: 1,
            lineVisible: false,
            lineType: LineType.Curved,
            priceLineVisible: false,
            lastValueVisible: false,
            lastPriceAnimation: LastPriceAnimationMode.Disabled,
            crosshairMarkerVisible: false,
          });
          const fill = accentAreaGradientColors();
          return chart.addSeries(AreaSeries, {
            lineColor: resolveFsColor("--fs-accent"),
            topColor: fill.top,
            bottomColor: fill.bottom,
            lineWidth: 2,
            lineType: LineType.Curved,
            priceLineVisible: false,
            lastValueVisible: false,
            lastPriceAnimation: LastPriceAnimationMode.Disabled,
            crosshairMarkerVisible: true,
            crosshairMarkerRadius: 5,
            crosshairMarkerBorderColor: resolveFsColor("--fs-accent"),
            crosshairMarkerBackgroundColor: chartMarkerDiscFillColor(),
            crosshairMarkerBorderWidth: 2,
          });
        })()
      : (() => {
          holdingsFillUnderlayRef.current = null;
          const isCrypto = kindRef.current === "crypto";
          return chart.addSeries(BaselineSeries, {
          baseValue: { type: "price", price: 0 },
          relativeGradient: false,
          ...baselineUpDownFillColors("bright"),
          lineWidth: 2,
          lineType: LineType.Simple,
          priceLineVisible: false,
          lastValueVisible: !isCrypto,
          ...(isCrypto
            ? { priceFormat: cryptoUsdPriceFormat(1, formatCryptoUsdAxis) }
            : {}),
          crosshairMarkerVisible: true,
          crosshairMarkerRadius: 5,
          crosshairMarkerBorderColor: resolveFsColor("--fs-up"),
          crosshairMarkerBackgroundColor: chartMarkerDiscFillColor(),
          crosshairMarkerBorderWidth: 2,
          });
        })();

    const markers = createSeriesMarkers(series, [], { autoScale: true });
    markersRef.current = markers as ISeriesMarkersPluginApi<UTCTimestamp>;

    chartRef.current = chart;
    seriesRef.current = series;

    // Apply log/linear price axis immediately on (re)creation so a rebuilt chart keeps the
    // correct scale even when `logPriceScale` itself did not change (the dedicated effect below
    // only fires on flag changes).
    chart.priceScale("right").applyOptions({
      mode: logPriceScaleRef.current ? PriceScaleMode.Logarithmic : PriceScaleMode.Normal,
    });

    const resyncPeriodAxisLabels = () => {
      if (!useCustomBottomAxis || loadingRef.current) return;
      const c = chartRef.current;
      if (!c || hoverTimeRef.current != null || pointsRef.current.length === 0) return;
      if (stock1DLiveSessionRef.current || stock1DMultiSessionRef.current) {
        pinLiveSessionTimeScaleAndSyncAxisRef.current?.();
        return;
      }
      setPeriodAxisLabelsGuarded(
        syncOverviewPeriodAxisLabels(
          c,
          pointsRef.current,
          dataTimeZoneRef.current,
          overviewBottomAxisModeRef.current,
          containerWidthRef.current,
          periodAxisSyncOptionsRef.current,
        ),
      );
    };

    const clearHoldingsHoverDom = () => {
      holdingsHoverDraftRef.current = null;
      holdingsTradeTooltipLastKeyRef.current = null;
      if (holdingsHoverRafRef.current) {
        cancelAnimationFrame(holdingsHoverRafRef.current);
        holdingsHoverRafRef.current = 0;
      }
      if (holdingsPriceTooltipRef.current) holdingsPriceTooltipRef.current.style.display = "none";
      if (holdingsTradeTooltipRef.current) holdingsTradeTooltipRef.current.style.display = "none";
      if (holdingsHoverAxisLabelRef.current) holdingsHoverAxisLabelRef.current.style.display = "none";
      if (holdingsPeriodAxisRowRef.current) holdingsPeriodAxisRowRef.current.style.visibility = "";
    };
    holdingsClearHoverDomRef.current = clearHoldingsHoverDom;

    const formatHoldingsHoverValue = (price: number) =>
      kindRef.current === "stock" && chartMetricSeriesRef.current === "marketCap"
        ? formatMarketCapAxis(price)
        : kindRef.current === "stock" && chartMetricSeriesRef.current === "return"
          ? formatReturnAxis(price)
          : kindRef.current === "crypto"
            ? formatCryptoUsd(price)
            : `$${formatStockPriceAxis(price)}`;

    const applyHoldingsHoverDom = () => {
      const draft = holdingsHoverDraftRef.current;
      if (!draft?.point || draft.price == null || draft.timeUnix == null) return;

      const plotW = containerWidthRef.current;
      const point = draft.point;
      const ymd = ymdFromUnixSeconds(draft.timeUnix);
      const bandLayout =
        holdingsQuarterBandsRef.current.length > 0
          ? findQuarterBandLayoutAtX(quarterBandLayoutsRef.current, point.x)
          : null;
      const tradeLines =
        !bandLayout && ymd ? (tooltipByDateRef.current.get(ymd) ?? null) : null;

      const renderHoldingsTradeTooltip = (title: string, lines: string[], tooltipKey: string) => {
        if (!holdingsTradeTooltipRef.current) return;
        if (holdingsPriceTooltipRef.current) holdingsPriceTooltipRef.current.style.display = "none";
        const tradeTip = holdingsTradeTooltipRef.current;
        const shown = Math.min(6, lines.length);
        const estH = Math.min(240, 34 + shown * 22 + (lines.length > 6 ? 18 : 0));
        const pos = layoutPointTooltip(point, plotW, plotHeight, estH);
        tradeTip.style.display = "block";
        tradeTip.style.left = `${pos.left}px`;
        tradeTip.style.top = `${pos.top}px`;
        tradeTip.style.transform = pos.transform;

        if (holdingsTradeTooltipLastKeyRef.current !== tooltipKey) {
          holdingsTradeTooltipLastKeyRef.current = tooltipKey;
          const body = holdingsTradeTooltipBodyRef.current;
          if (body) {
            body.replaceChildren();
            const titleEl = document.createElement("div");
            titleEl.className = "font-semibold tabular-nums text-fg";
            titleEl.textContent = title;
            body.appendChild(titleEl);
            const list = document.createElement("div");
            list.className = "mt-1 space-y-1 text-fg-muted";
            for (let i = 0; i < shown; i++) {
              const line = document.createElement("div");
              line.className = "whitespace-normal break-words";
              line.textContent = lines[i]!;
              list.appendChild(line);
            }
            if (lines.length > 6) {
              const more = document.createElement("div");
              more.className = "text-fg-muted";
              more.textContent = `+${lines.length - 6} more`;
              list.appendChild(more);
            }
            body.appendChild(list);
          }
        }
      };

      if (bandLayout) {
        const line = quarterBandActivityTooltipLine(bandLayout.band);
        const priceTitle = formatHoldingsHoverValue(draft.price);
        renderHoldingsTradeTooltip(priceTitle, [line], `${bandLayout.key}|${priceTitle}|${line}`);
      } else if (tradeLines?.length && ymd) {
        renderHoldingsTradeTooltip(formatTradeTooltipDateHeader(ymd), tradeLines, ymd);
      } else if (holdingsPriceTooltipRef.current && holdingsPriceTooltipTextRef.current) {
        if (holdingsTradeTooltipRef.current) holdingsTradeTooltipRef.current.style.display = "none";
        holdingsTradeTooltipLastKeyRef.current = null;
        const pos = layoutPointTooltip(point, plotW, plotHeight, 40);
        const tip = holdingsPriceTooltipRef.current;
        holdingsPriceTooltipTextRef.current.textContent = `Price: ${formatHoldingsHoverValue(draft.price)}`;
        tip.style.display = "block";
        tip.style.left = `${pos.left}px`;
        tip.style.top = `${pos.top}px`;
        tip.style.transform = pos.transform;
      }

      const axis = holdingsHoverAxisLabelRef.current;
      const axisLabel = draft.axisLabel;
      if (axis && axisLabel?.label) {
        if (holdingsPeriodAxisRowRef.current) holdingsPeriodAxisRowRef.current.style.visibility = "hidden";
        axis.textContent = axisLabel.label;
        // Prefer geometric left edge only — empty idle labels must not force every hover to left:0.
        const firstIdleLeft = periodAxisLabelsRef.current[0]?.leftPx;
        const isLeftmost =
          axisLabel.leftPx <= 24 ||
          (firstIdleLeft != null && axisLabel.leftPx <= firstIdleLeft + 4);
        const anchor = resolvePeriodAxisLabelAnchor(axisLabel.leftPx, { isLeftmost });
        const layout = periodAxisLabelLayoutStyle(
          axisLabel.leftPx,
          anchor,
          containerWidthRef.current,
        );
        axis.style.left = layout.left;
        axis.style.transform = anchor === "left" ? "none" : "translateX(-50%)";
        axis.style.display = "";
      }
    };

    const scheduleHoldingsHoverDom = () => {
      if (!holdingsHoverRafRef.current) {
        holdingsHoverRafRef.current = requestAnimationFrame(() => {
          holdingsHoverRafRef.current = 0;
          applyHoldingsHoverDom();
        });
      }
    };

    const applyMobileOverviewCrosshair = (
      point: { x: number; y: number },
      nearBar: StockChartPoint,
    ) => {
      mobileHoverPointRef.current = point;
      if (dimOverlayRef.current) {
        if (stock1DMultiSessionRef.current) {
          dimOverlayRef.current.style.display = "none";
        } else {
          dimOverlayRef.current.style.display = "";
          dimOverlayRef.current.style.left = `${Math.max(0, point.x)}px`;
        }
      }
      const timeUnix = chartPointDisplayUnix(nearBar, overviewBottomAxisModeRef.current);
      const phase = stock1DMultiSessionRef.current
        ? resolveStock1DSessionPhaseForHover(nearBar)
        : null;
      if (isFiniteNumber(nearBar.value) && isFiniteNumber(timeUnix)) {
        setMobileOverviewHeaderCrosshairRef.current({
          price: nearBar.value,
          timeUnix,
          periodLabel: stock1DSessionPhaseHoverLabel(phase),
        });
      }
    };

    /**
     * Hover marker — same session color as the tip (vs prior close), not the scrubbed print.
     * Keeps a green day from flashing red when scrubbing an early dip below the open dash.
     */
    const syncHoverMarkerColor = (series: MainPriceSeries, _value: number) => {
      const opts = series.options() as {
        baseValue?: { price?: number };
        crosshairMarkerBorderColor?: string;
      };
      const base = opts.baseValue?.price;
      if (typeof base !== "number" || !Number.isFinite(base)) return;
      const tipVal = pointsRef.current.at(-1)?.value;
      const sessionVal =
        tipVal != null && Number.isFinite(tipVal) ? tipVal : _value;
      const color = resolveFsColor(sessionVal >= base ? "--fs-up" : "--fs-down");
      if (opts.crosshairMarkerBorderColor === color) return;
      series.applyOptions({ crosshairMarkerBorderColor: color });
    };

    /** Re-assert tip dashed-line color from the live tip (not the hovered bar). */
    const restoreTipPriceLineChrome = () => {
      const tipSeries = splitSeriesBundleRef.current?.tip ?? seriesRef.current;
      const tipVal = pointsRef.current.at(-1)?.value;
      if (!tipSeries || tipVal == null || !Number.isFinite(tipVal)) return;
      syncLiveSessionTipChrome(tipSeries, tipVal);
    };
    restoreTipPriceLineChromeRef.current = restoreTipPriceLineChrome;

    /** `setCrosshairPosition` / `applyOptions` re-enter `subscribeCrosshairMove` — bail out. */
    let suppressCrosshairHandler = false;
    let lastPinnedHoverKey: string | null = null;
    clearPinnedHoverKeyRef.current = () => {
      lastPinnedHoverKey = null;
    };

    mobileScrubApplyRef.current = (point, nearBar) => {
      crosshairHoveredRef.current = true;
      hoverTimeRef.current = nearBar.time as Time;
      if (stock1DMultiSessionRef.current) {
        applyMultiSessionHighlightRef.current?.(nearBar.sessionPhase ?? null);
      }
      applyMobileOverviewCrosshair(point, nearBar);
    };
    mobileScrubClearRef.current = () => {
      crosshairHoveredRef.current = false;
      hoverTimeRef.current = null;
      lastPinnedHoverKey = null;
      clearMobileOverviewCrosshairDom();
      applyMultiSessionHighlightRef.current?.(null);
      restoreTipPriceLineChrome();
    };
    /**
     * Live / multi-session 1D: empty axis after the tip. Past the last print → pin to tip;
     * before the first print → pin to start (Robinhood-style clamp).
     */
    const clampPinnedSessionHoverBar = (pointerX: number): StockChartPoint | null => {
      if (!stock1DLiveSessionRef.current && !stock1DMultiSessionRef.current) return null;
      const extent = chartDataTimeExtent(pointsRef.current);
      if (!extent) return null;
      const firstX = chart.timeScale().timeToCoordinate(extent.first as UTCTimestamp);
      const lastX = chart.timeScale().timeToCoordinate(extent.last as UTCTimestamp);
      if (firstX == null || lastX == null) return null;
      const lo = Math.min(Number(firstX), Number(lastX));
      const hi = Math.max(Number(firstX), Number(lastX));
      if (pointerX > hi + 6) return nearestPointByTime(pointsRef.current, extent.last);
      if (pointerX < lo - 6) return nearestPointByTime(pointsRef.current, extent.first);
      return null;
    };

    const applyOverviewPinnedHover = (
      nearBar: StockChartPoint,
      pointer: { x: number; y: number },
      series: MainPriceSeries,
    ) => {
      crosshairHoveredRef.current = true;
      hoverTimeRef.current = nearBar.time as Time;
      const sessionPhase = stock1DMultiSessionRef.current
        ? resolveStock1DSessionPhaseForHover(nearBar)
        : null;
      if (stock1DMultiSessionRef.current) {
        applyMultiSessionHighlightRef.current?.(sessionPhase);
      }
      // Multi-session: marker must target the phase series that owns this bar (tip alone misses pre/RTH).
      let markerSeries = series;
      if (stock1DMultiSessionRef.current && sessionPhase) {
        const phaseSeries = splitSeriesBundleRef.current?.byPhase.get(
          sessionPhase as Stock1DMultiSessionPhase,
        );
        if (phaseSeries) markerSeries = phaseSeries;
      }
      syncHoverMarkerColor(markerSeries, nearBar.value);
      const pinKey = `${nearBar.time}|${nearBar.value}|${sessionPhase ?? ""}`;
      if (lastPinnedHoverKey !== pinKey) {
        lastPinnedHoverKey = pinKey;
        suppressCrosshairHandler = true;
        try {
          chart.setCrosshairPosition(nearBar.value, nearBar.time as Time, markerSeries);
        } catch {
          /* ignore */
        } finally {
          suppressCrosshairHandler = false;
        }
      }
      if (hideMobileYAxisLabelsRef.current) {
        applyMobileOverviewCrosshair(pointer, nearBar);
        return;
      }
      const xCoord = chart.timeScale().timeToCoordinate(nearBar.time as UTCTimestamp);
      const leftPx = resolveOverviewCrosshairLeftPx(
        chart,
        nearBar.time,
        xCoord != null && Number.isFinite(xCoord) ? xCoord : pointer.x,
        stock1DLiveSessionRef.current || stock1DMultiSessionRef.current,
        liveSessionChartMetaRef.current,
        stock1DMultiSessionRef.current,
      );
      const label = overviewCrosshairLabelByBarTimeRef.current?.get(nearBar.time) ?? "";
      const tipX = xCoord != null && Number.isFinite(xCoord) ? Number(xCoord) : pointer.x;
      overviewHoverDraftRef.current = {
        point: { x: tipX, y: pointer.y },
        price: nearBar.value,
        timeUnix: nearBar.time,
        sessionPhaseLabel: stock1DSessionPhaseHoverLabel(sessionPhase),
        axisLabel: { leftPx, label },
      };
      scheduleOverviewHoverFlush();
    };

    const onCrosshairMove = (param: MouseEventParams) => {
      if (suppressCrosshairHandler) return;
      const s = seriesRef.current;
      if (!s) return;
      // Magnet can snap Y slightly above the pane at range highs. Holdings still
      // has a valid X to resolve the nearest bar; don't treat that as a mouse-leave.
      if (
        param.point === undefined ||
        param.point.x < 0 ||
        (param.point.y < 0 && !holdingsStyleRef.current)
      ) {
        const wasHovered = crosshairHoveredRef.current;
        crosshairHoveredRef.current = false;
        hoverTimeRef.current = null;
        lastPinnedHoverKey = null;
        if (holdingsStyleRef.current) {
          clearHoldingsHoverDom();
        } else if (hideMobileYAxisLabelsRef.current) {
          clearMobileOverviewCrosshairDom();
          applyMultiSessionHighlightRef.current?.(null);
          restoreTipPriceLineChrome();
        } else {
          clearOverviewHover();
        }
        return;
      }
      if (!holdingsStyleRef.current) {
        const clamped = clampPinnedSessionHoverBar(param.point.x);
        if (
          clamped &&
          isFiniteNumber(clamped.time) &&
          isFiniteNumber(clamped.value)
        ) {
          applyOverviewPinnedHover(clamped, { x: param.point.x, y: param.point.y }, s);
          return;
        }
      }
      // Long holdings ranges leave gaps between weekly/monthly bars. Magnet + nearest-x
      // lookup still produce a tooltip when `param.time` is missing between points.
      if (param.time === undefined && !holdingsStyleRef.current) {
        const wasHovered = crosshairHoveredRef.current;
        crosshairHoveredRef.current = false;
        hoverTimeRef.current = null;
        lastPinnedHoverKey = null;
        if (hideMobileYAxisLabelsRef.current) {
          clearMobileOverviewCrosshairDom();
          applyMultiSessionHighlightRef.current?.(null);
          restoreTipPriceLineChrome();
        } else {
          clearOverviewHover();
        }
        return;
      }

      if (!holdingsStyleRef.current) {
        const sec = horzTimeToUnixSeconds(param.time as Time);
        const nearBar = sec != null ? nearestPointByTime(pointsRef.current, sec) : null;
        if (nearBar && isFiniteNumber(nearBar.time) && isFiniteNumber(nearBar.value)) {
          applyOverviewPinnedHover(nearBar, { x: param.point.x, y: param.point.y }, s);
        } else {
          const wasHovered = crosshairHoveredRef.current;
          crosshairHoveredRef.current = false;
          hoverTimeRef.current = null;
          lastPinnedHoverKey = null;
          if (hideMobileYAxisLabelsRef.current) {
            clearMobileOverviewCrosshairDom();
            applyMultiSessionHighlightRef.current?.(null);
            restoreTipPriceLineChrome();
          } else {
            clearOverviewHover();
            if (wasHovered) resyncPeriodAxisLabels();
          }
        }
        return;
      }

      const nextPt = { x: param.point.x, y: Math.max(0, param.point.y) };
      let hoverValue: number | null = null;
      let tunix: number | null = null;
      let nearBar: StockChartPoint | null = null;
      // Between sparse 5Y/ALL bars `param.time` is missing; seriesData can still hold the
      // last snapped row, which would pin the tooltip to one date across the whole plot.
      const data = param.time !== undefined ? param.seriesData.get(s) : undefined;
      if (data && typeof data === "object" && "value" in data && isFiniteNumber((data as { value: number }).value)) {
        hoverValue = (data as { value: number }).value;
        const row = data as { value: number; time?: UTCTimestamp };
        tunix =
          typeof row.time === "number" && Number.isFinite(row.time) ? row.time : horzTimeToUnixSeconds(param.time as Time);
        if (typeof row.time === "number" && Number.isFinite(row.time)) {
          nearBar = { time: row.time, value: hoverValue };
        }
      }
      if (hoverValue == null || tunix == null) {
        const sec = param.time !== undefined ? horzTimeToUnixSeconds(param.time as Time) : null;
        nearBar = sec != null ? nearestPointByTime(pointsRef.current, sec) : null;
        if (!nearBar) {
          nearBar = pointAtChartX(chart, pointsRef.current, nextPt.x);
        }
        if (nearBar && isFiniteNumber(nearBar.time) && isFiniteNumber(nearBar.value)) {
          hoverValue = nearBar.value;
          tunix = chartPointDisplayUnix(nearBar, overviewBottomAxisModeRef.current);
        }
      }
      if (hoverValue != null && tunix != null) {
        crosshairHoveredRef.current = true;
        const barTime = nearBar && isFiniteNumber(nearBar.time) ? nearBar.time : tunix;
        const xCoord = chart.timeScale().timeToCoordinate(barTime as UTCTimestamp);
        const leftPx = resolveOverviewCrosshairLeftPx(
          chart,
          barTime,
          xCoord != null && Number.isFinite(xCoord) ? xCoord : nextPt.x,
          stock1DLiveSessionRef.current || stock1DMultiSessionRef.current,
          liveSessionChartMetaRef.current,
          stock1DMultiSessionRef.current,
        );
        const label = overviewCrosshairLabelByBarTimeRef.current?.get(barTime) ?? "";
        holdingsHoverDraftRef.current = {
          price: hoverValue,
          timeUnix: tunix,
          point: nextPt,
          axisLabel: { leftPx, label },
        };
        scheduleHoldingsHoverDom();
      } else {
        const wasHovered = crosshairHoveredRef.current;
        crosshairHoveredRef.current = false;
        hoverTimeRef.current = null;
        clearHoldingsHoverDom();
        if (wasHovered) resyncPeriodAxisLabels();
      }
    };
    if (!screenshotPreviewMode) {
      chart.subscribeCrosshairMove(onCrosshairMove);
    }

    rescaleOverviewInBarMarkersRef.current = () => {
      const c = chartRef.current;
      const m = markersRef.current;
      const templates = overviewInBarMarkersRef.current;
      if (!c || !m || !templates?.length) return;
      scheduleScaledInBarMarkers(c, m, templates);
    };
    syncQuarterBandLayoutsRef.current = () => {
      const chart = chartRef.current;
      const bands = holdingsQuarterBandsRef.current;
      if (!chart || !holdingsStyleRef.current || bands.length === 0) {
        setQuarterBandLayouts((prev) => (prev.length === 0 ? prev : []));
        return;
      }
      const pts = pointsRef.current.filter((p) => isFiniteNumber(p.time) && isFiniteNumber(p.value));
      const series = seriesRef.current;
      const ts = chart.timeScale();
      const plotHeightPx = chart.paneSize(0).height;
      const layouts = computeQuarterBandPixelLayouts(
        (time) => {
          const x = ts.timeToCoordinate(time as Time);
          return x == null ? null : Number(x);
        },
        pts.map((p) => ({ time: p.time, value: p.value })),
        bands,
        series && plotHeightPx > 0
          ? {
              priceToY: (price) => {
                const y = series.priceToCoordinate(price);
                return y == null ? null : Number(y);
              },
              plotHeightPx,
              bandHeightRatio: HOLDINGS_QUARTER_BAND_HEIGHT_RATIO,
            }
          : undefined,
      );
      setQuarterBandLayouts((prev) => (quarterBandLayoutsEqual(prev, layouts) ? prev : layouts));
    };
    syncRangePriceBadgesRef.current = () => {
      const clearLiveTipPulse = () =>
        setLiveTipPulse((prev) => (prev == null ? prev : null));
      if (hideMobileYAxisLabelsRef.current && crosshairHoveredRef.current) {
        return;
      }
      if (
        screenshotPreviewModeRef.current &&
        !screenshotShowRangeBadgesRef.current
      ) {
        commitRangePriceBadge(setRangeOpenBadge, null);
        commitRangePriceBadge(setRangeHighBadge, null);
        commitRangePriceBadge(setRangePriorCloseBadge, null);
        clearLiveTipPulse();
        return;
      }
      if (holdingsStyleRef.current) {
        commitRangePriceBadge(setRangeOpenBadge, null);
        commitRangePriceBadge(setRangeHighBadge, null);
        commitRangePriceBadge(setRangePriorCloseBadge, null);
        clearLiveTipPulse();
        return;
      }
      const chart = chartRef.current;
      const s = seriesRef.current;
      if (!chart || !s) {
        commitRangePriceBadge(setRangeOpenBadge, null);
        commitRangePriceBadge(setRangeHighBadge, null);
        commitRangePriceBadge(setRangePriorCloseBadge, null);
        clearLiveTipPulse();
        return;
      }
      const pts = pointsRef.current.filter((p) => isFiniteNumber(p.time) && isFiniteNumber(p.value));
      const first = pts[0];
      if (!first) {
        commitRangePriceBadge(setRangeOpenBadge, null);
        commitRangePriceBadge(setRangeHighBadge, null);
        commitRangePriceBadge(setRangePriorCloseBadge, null);
        clearLiveTipPulse();
        return;
      }
      const plotWidth = containerRef.current?.clientWidth ?? chart.paneSize(0).width;
      const metric = chartMetricSeriesRef.current;
      const liveSessionPlot =
        (stock1DLiveSessionRef.current || stock1DMultiSessionRef.current) &&
        liveSessionChartMetaRef.current
          ? {
              sessionYmd: liveSessionChartMetaRef.current.ymd,
              timeZone: liveSessionChartMetaRef.current.timeZone,
              multiSession: stock1DMultiSessionRef.current,
            }
          : null;
      const openLayout = layoutRangePriceBadge(chart, s, first, "start", plotWidth, liveSessionPlot);
      commitRangePriceBadge(
        setRangeOpenBadge,
        openLayout
          ? {
              ...openLayout,
              label: formatOverviewChartAxisValue(first.value, kindRef.current, metric, fxRef.current),
              anchor: "start",
            }
          : null,
      );

      const highPt = findRangeHighPoint(pts);
      if (
        !highPt ||
        (highPt.time === first.time && Math.abs(highPt.value - first.value) < 1e-9)
      ) {
        commitRangePriceBadge(setRangeHighBadge, null);
      } else {
        const highLayout = layoutRangePriceBadge(chart, s, highPt, "center", plotWidth, liveSessionPlot);
        commitRangePriceBadge(
          setRangeHighBadge,
          highLayout
            ? {
                ...highLayout,
                label: formatOverviewChartAxisValue(highPt.value, kindRef.current, metric, fxRef.current),
                anchor: "center",
              }
            : null,
        );
      }

      // Prior-close badge on the open dash (left) — same anchor as header day %.
      const priorClose = previousCloseBaselineRef.current;
      const showPriorCloseBadge =
        rangeRef.current === "1D" &&
        kindRef.current === "stock" &&
        metric === "price" &&
        isFiniteNumber(priorClose) &&
        priorClose > 0 &&
        Math.abs(priorClose - first.value) > 0.005;
      if (showPriorCloseBadge) {
        const priorPt: StockChartPoint = { time: first.time, value: priorClose };
        const priorLayout = layoutRangePriceBadge(
          chart,
          s,
          priorPt,
          "baseline",
          plotWidth,
          liveSessionPlot,
        );
        commitRangePriceBadge(
          setRangePriorCloseBadge,
          priorLayout
            ? {
                ...priorLayout,
                label: formatOverviewChartAxisValue(priorClose, kindRef.current, metric, fxRef.current),
                anchor: "baseline",
              }
            : null,
        );
      } else {
        commitRangePriceBadge(setRangePriorCloseBadge, null);
      }

      // Live tip pulse (Public-style) at the last forming-session bar.
      const canPulse =
        !holdingsStyleRef.current &&
        !screenshotPreviewModeRef.current &&
        kindRef.current === "stock" &&
        rangeRef.current === "1D" &&
        metric === "price" &&
        (stock1DLiveSessionRef.current || stock1DMultiSessionRef.current) &&
        !(
          stock1DMultiSessionRef.current &&
          isStock1DMultiSessionShowingCompletedDay(new Date())
        ) &&
        !(
          stock1DLiveSessionRef.current &&
          !stock1DMultiSessionRef.current &&
          !stock1DUsesLiveSessionClock(new Date())
        );
      if (!canPulse) {
        clearLiveTipPulse();
      } else {
        const tipSeries = splitSeriesBundleRef.current?.tip ?? s;
        const last = pts[pts.length - 1];
        if (!tipSeries || !last) {
          clearLiveTipPulse();
        } else {
          let tipX: number | null = chart.timeScale().timeToCoordinate(last.time as UTCTimestamp);
          if (liveSessionPlot && isFiniteNumber(last.time)) {
            const mapped = liveSessionPlot.multiSession
              ? stock1DMultiSessionPlotLeftPx(
                  chart,
                  last.time,
                  liveSessionPlot.sessionYmd,
                  liveSessionPlot.timeZone,
                )
              : stock1DLiveSessionPlotLeftPx(
                  chart,
                  last.time,
                  liveSessionPlot.sessionYmd,
                  liveSessionPlot.timeZone,
                );
            if (mapped != null) tipX = mapped;
          }
          const tipY = tipSeries.priceToCoordinate(last.value);
          if (
            tipX == null ||
            tipY == null ||
            !Number.isFinite(tipX) ||
            !Number.isFinite(tipY) ||
            tipY < 2 ||
            tipY > chart.paneSize(0).height
          ) {
            clearLiveTipPulse();
          } else {
            const base =
              isFiniteNumber(priorClose) && priorClose > 0
                ? priorClose
                : first.value;
            const color = resolveFsColor(last.value >= base ? "--fs-up" : "--fs-down");
            const left = Math.round(tipX);
            const top = Math.round(tipY);
            setLiveTipPulse((prev) => {
              if (
                prev &&
                Math.abs(prev.left - left) < 0.5 &&
                Math.abs(prev.top - top) < 0.5 &&
                prev.color === color
              ) {
                return prev;
              }
              return { left, top, color };
            });
          }
        }
      }

      syncLivePriceBadgeRef.current();
    };
    const syncBoundsLines = () => {
      const c = chartRef.current;
      const s = seriesRef.current;
      if (!c || !s) return;
      requestAnimationFrame(() => {
        const c2 = chartRef.current;
        const s2 = seriesRef.current;
        if (!c2 || !s2) return;
        removeScaleBoundsPriceLines(s2, scaleTopPriceLineRef, scaleBottomPriceLineRef);
        const showYAxisLabels =
          !hideMobileYAxisLabelsRef.current &&
          (!screenshotPreviewModeRef.current || screenshotShowVerticalLegendRef.current);
        if (showYAxisLabels) {
          syncYAxisTickLabels(
            c2,
            s2,
            yAxisTickLinesRef,
            Y_AXIS_LABEL_COUNT,
            holdingsPlotBackdropRef.current,
            assetPlotChromeRef.current,
          );
        } else {
          removeYAxisTickLabels(s2, yAxisTickLinesRef);
        }
        syncRangePriceBadgesRef.current?.();
      });
    };
    let visRangeTimer: ReturnType<typeof setTimeout> | null = null;
    const runVisRangeSideEffects = () => {
      rescaleOverviewInBarMarkersRef.current?.();
      syncBoundsLines();
      syncQuarterBandLayoutsRef.current?.();
    };
    const onVisRangeForMarkers = () => {
      if (hideMobileYAxisLabelsRef.current && crosshairHoveredRef.current) return;
      if (visRangeTimer) clearTimeout(visRangeTimer);
      visRangeTimer = setTimeout(runVisRangeSideEffects, hideMobileYAxisLabelsRef.current ? 200 : 100);
    };
    const ts = chart.timeScale();
    ts.subscribeVisibleLogicalRangeChange(onVisRangeForMarkers);
    ts.subscribeVisibleTimeRangeChange(onVisRangeForMarkers);

    let resizeTimer: ReturnType<typeof setTimeout> | null = null;
    const ro = new ResizeObserver(() => {
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        // Zero-width/height frames (breakpoint / orientation thrash) must not paint a blank pane.
        const rawW = el.clientWidth;
        const h = plotHeightRef.current;
        if (!shouldApplyChartResize(rawW, h)) return;
        const w = Math.max(2, rawW);
        chart.resize(w, h);
        const plotW = containerRef.current?.clientWidth ?? w;
        if (pointsRef.current.some((p) => isFiniteNumber(p.time) && isFiniteNumber(p.value))) {
          fitChartTimeScale(chart, plotW, pointsRef.current.length);
        }
        onVisRangeForMarkers();
        if (!holdingsStyleRef.current && hoverTimeRef.current != null) {
          const sec = horzTimeToUnixSeconds(hoverTimeRef.current);
          const near = sec != null ? nearestPointByTime(pointsRef.current, sec) : null;
          if (near && isFiniteNumber(near.time) && isFiniteNumber(near.value)) {
            if (hideMobileYAxisLabelsRef.current) {
              const pt = mobileHoverPointRef.current ?? { x: 0, y: 0 };
              applyMobileOverviewCrosshair(pt, near);
            } else {
              const x = chart.timeScale().timeToCoordinate(near.time as UTCTimestamp);
              if (x != null && Number.isFinite(x)) {
                const label = overviewCrosshairLabelByBarTimeRef.current?.get(near.time) ?? "";
                const prev = overviewHoverDraftRef.current;
                const phase = stock1DMultiSessionRef.current
                  ? resolveStock1DSessionPhaseForHover(near)
                  : null;
                overviewHoverDraftRef.current = {
                  point: prev?.point ?? { x, y: 0 },
                  price: near.value,
                  timeUnix: near.time,
                  sessionPhaseLabel: stock1DSessionPhaseHoverLabel(phase),
                  axisLabel: { leftPx: x, label },
                };
                scheduleOverviewHoverFlush();
              }
            }
          }
        } else if (!hideMobileYAxisLabelsRef.current || hoverTimeRef.current == null) {
          resyncPeriodAxisLabels();
        }
      }, 100);
    });
    ro.observe(el);
    const initialW = el.clientWidth;
    if (initialW > 0) {
      chart.resize(Math.max(2, initialW), plotHeightRef.current);
    }

    return () => {
      mobileScrubApplyRef.current = null;
      mobileScrubClearRef.current = null;
      clearHoldingsHoverDom();
      holdingsClearHoverDomRef.current = null;
      if (visRangeTimer) clearTimeout(visRangeTimer);
      if (resizeTimer) clearTimeout(resizeTimer);
      ro.disconnect();
      ts.unsubscribeVisibleLogicalRangeChange(onVisRangeForMarkers);
      ts.unsubscribeVisibleTimeRangeChange(onVisRangeForMarkers);
      rescaleOverviewInBarMarkersRef.current = null;
      syncRangePriceBadgesRef.current = null;
      syncQuarterBandLayoutsRef.current = null;
      setQuarterBandLayouts([]);
      overviewInBarMarkersRef.current = null;
      commitRangePriceBadge(setRangeOpenBadge, null);
      commitRangePriceBadge(setRangeHighBadge, null);
      commitRangePriceBadge(setRangePriorCloseBadge, null);
      if (!screenshotPreviewMode) {
        chart.unsubscribeCrosshairMove(onCrosshairMove);
      }
      markersRef.current = null;
      holdingsLineEnterCancelRef.current?.();
      holdingsLineEnterCancelRef.current = null;
      holdingsLineEnterDoneRef.current = true;
      applyHoldingsLineRevealClip(wrapRef.current, 1);
      const sUnmount = seriesRef.current;
      if (sUnmount) {
        removeScaleBoundsPriceLines(sUnmount, scaleTopPriceLineRef, scaleBottomPriceLineRef);
        removeSessionHighLowPriceLines(sUnmount, sessionHighPriceLineRef, sessionLowPriceLineRef);
        removeYAxisTickLabels(sUnmount, yAxisTickLinesRef);
      }
      baselinePriceLineRef.current = null;
      sessionOpenPriceRef.current = null;
      costBasisLineRef.current = null;
      splitSeriesBundleRef.current = null;
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
      holdingsFillUnderlayRef.current = null;
      liveSessionSpanSeriesRef.current = null;
    };
    // Intentionally omit plotHeight: remounting on axis-row mobile/desktop height changes
    // left a blank pane because the series layout effect does not re-run when only height
    // changes. Height is applied via chart.resize in the containerWidth/plotHeight effect
    // and ResizeObserver below — preserving series data across responsive breakpoints.
  }, [
    holdingsStyle,
    useCustomBottomAxis,
    clearOverviewHover,
    scheduleOverviewHoverFlush,
    clearMobileOverviewCrosshairDom,
    screenshotPreviewMode,
    chartThemePaintKey,
  ]);

  useEffect(() => {
    if (!screenshotPreviewMode || !ready) return;
    const chart = chartRef.current;
    const series = seriesRef.current;
    if (!chart || !series) return;
    const hide = shouldHideMobileYAxisLabels(containerWidth);
    if (!hide && screenshotShowVerticalLegend) {
      syncYAxisTickLabels(
        chart,
        series,
        yAxisTickLinesRef,
        Y_AXIS_LABEL_COUNT,
        holdingsPlotBackdropRef.current,
        assetPlotChromeRef.current,
      );
    } else {
      removeYAxisTickLabels(series, yAxisTickLinesRef);
    }
    syncRangePriceBadgesRef.current?.();
  }, [
    screenshotPreviewMode,
    screenshotShowVerticalLegend,
    screenshotShowRangeBadges,
    ready,
    containerWidth,
  ]);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    const fmt =
      kind === "stock" && series === "marketCap"
        ? formatMarketCapAxis
        : kind === "stock" && series === "return"
          ? formatReturnAxis
          : kind === "crypto"
            ? formatCryptoUsdAxis
            : formatStockPriceAxis;
    chart.applyOptions({
      localization: {
        priceFormatter: fmt,
        tickmarksPriceFormatter: HIDE_NATIVE_Y_AXIS_TICK_LABELS,
      },
    });
  }, [kind, series]);

  /**
   * Range/series/symbol switches only: drop the previous sparkline before paint and show skeleton.
   * Deps are chart identity only — never liveSpot / parent re-renders / stable callback identity.
   * Bump request generation so in-flight responses from the prior identity cannot apply.
   */
  useLayoutEffect(() => {
    chartRequestGenRef.current += 1;
    if (skeletonRevealRafRef.current) {
      cancelAnimationFrame(skeletonRevealRafRef.current);
      skeletonRevealRafRef.current = 0;
    }
    setShowSkeleton(true);
    setLoading(true);
    setReady(false);
    readyRef.current = false;
    setPoints([]);
    setPeriodAxisLabelsGuarded([]);
    setHoverPriceGuarded(null);
    setHoverTimeUnixGuarded(null);
    clearOverviewHoverRef.current();
    clearMobileOverviewCrosshairDomRef.current();
    commitRangePriceBadge(setRangeOpenBadge, null);
    commitRangePriceBadge(setRangeHighBadge, null);
    commitRangePriceBadge(setRangePriorCloseBadge, null);
    overviewInBarMarkersRef.current = null;
    try {
      seriesRef.current?.setData([]);
      holdingsFillUnderlayRef.current?.setData([]);
      markersRef.current?.setMarkers([]);
      removeScaleBoundsPriceLines(seriesRef.current, scaleTopPriceLineRef, scaleBottomPriceLineRef);
      removeSessionHighLowPriceLines(seriesRef.current, sessionHighPriceLineRef, sessionLowPriceLineRef);
      removeYAxisTickLabels(seriesRef.current, yAxisTickLinesRef);
    } catch {
      /* chart may not exist yet */
    }
    // Intentionally omit clear* callbacks — use refs so live updates cannot retrigger a full clear.
  }, [kind, symbol, range, series, chartDataCadence]);
  // Fetch — latest-request-wins via chartRequestGenRef; AbortController for dedicated fetches.
  useEffect(() => {
    const gen = ++chartRequestGenRef.current;
    const ac = new AbortController();
    const isCurrent = () => !ac.signal.aborted && chartRequestGenRef.current === gen;

    async function load() {
      const now = new Date();
      const formingSession =
        kind === "stock" &&
        range === "1D" &&
        series === "price" &&
        !holdingsStyle &&
        usesStock1DLiveFormingSessionChart(symbol, now);
      const todayYmd = usSessionYmdFromUnixSeconds(Math.floor(now.getTime() / 1000));
      // Race protection: chartRequestGenRef + AbortController + applyChartPointsIfCurrent
      // + chartPointsMatchSessionYmd (forming 1D). Full-path cache keys isolate range/series.
      // buildChartRequestIdentity remains available for tests / future wiring — do not
      // construct-and-discard here (Phase 2.7.1).

      if (
        series === "price" &&
        initialChart &&
        initialChart.range === range &&
        initialChart.points.length > 0 &&
        !initialConsumedRef.current
      ) {
        initialConsumedRef.current = true;
        if (!isCurrent()) return;
        setPeriodAxisLabelsGuarded([]);
        setHoverPriceGuarded(null);
        setHoverTimeUnixGuarded(null);

        const regularSession = getUsEquityMarketSession(now) === "regular";
        const ssrSessionOk =
          !formingSession ||
          chartPointsMatchSessionYmd(initialChart.points, todayYmd, usSessionYmdFromUnixSeconds);
        const ssrLive1DReady =
          initialChart.points.length >= 2 &&
          initialChart.liveSessionMinute === true &&
          ssrSessionOk;
        const referenceTicker = kind === "stock" && isStock1DLiveMinuteChartTicker(symbol);
        const shouldRefresh1DChart =
          kind === "stock" &&
          range === "1D" &&
          series === "price" &&
          !holdingsStyle &&
          (formingSession ||
            (regularSession
              ? !ssrLive1DReady
              : referenceTicker ||
                usesStock1DLiveWsPostMarketChart(symbol, now) ||
                usesStock1DLiveTiingoRthChart(symbol, now) ||
                !(
                  initialChart.liveSessionMinute === false &&
                  initialChart.points.length > 0
                )));

        if (initialChart.liveSessionMinute != null && isCurrent()) {
          setLiveSessionMinute(initialChart.liveSessionMinute);
        }

        // Prefer network whenever forming / refresh required — never paint a mismatched SSR seed.
        // Applies to all tickers (no AAPL/NVDA/GOOGL-only skeleton exceptions).
        const preferNetworkOverSeed =
          (kind === "crypto" && range === "1D") || shouldRefresh1DChart || formingSession;

        if (preferNetworkOverSeed) {
          if (!isCurrent()) return;
          setShowSkeleton(true);
          setLoading(true);
          setReady(false);
          readyRef.current = false;
          setPoints([]);
        } else {
          if (!isCurrent()) return;
          setShowSkeleton(true);
          setLoading(true);
          setReady(false);
          readyRef.current = false;
          setPoints(initialChart.points);
          setLoading(false);
          setReady(true);
          readyRef.current = true;
        }

        if (preferNetworkOverSeed) {
          let gotFreshPoints = false;
          try {
            const path =
              kind === "crypto"
                ? `/api/crypto/${encodeURIComponent(symbol)}/chart?range=1D&series=${encodeURIComponent(series)}`
                : `/api/stocks/${encodeURIComponent(symbol)}/chart?range=1D&series=${encodeURIComponent(series)}`;
            let json: { points?: StockChartPoint[]; liveSessionMinute?: boolean } | null = null;
            if (kind === "crypto") {
              const res = await fetch(path, { credentials: "include", signal: ac.signal });
              if (res.ok) {
                json = (await res.json()) as {
                  points?: StockChartPoint[];
                  liveSessionMinute?: boolean;
                };
              }
            } else {
              json = await fetchShared1DChartJson(path);
            }
            if (json && isCurrent()) {
              let nextPoints = Array.isArray(json.points) ? json.points : [];
              if (
                formingSession &&
                nextPoints.length &&
                !chartPointsMatchSessionYmd(nextPoints, todayYmd, usSessionYmdFromUnixSeconds)
              ) {
                // Prior-session payload while forming — refuse to paint.
                nextPoints = [];
              }
              const applied = applyChartPointsIfCurrent({
                generation: gen,
                currentGeneration: chartRequestGenRef.current,
                prev: [],
                next: nextPoints,
                keepPrevOnEmpty: false,
              });
              if (applied && applied.length) {
                gotFreshPoints = true;
                setPoints(applied);
              }
              if (typeof json.liveSessionMinute === "boolean") {
                setLiveSessionMinute(json.liveSessionMinute);
              }
            }
          } catch {
            /* network error — may fall back to session-matching SSR below */
          } finally {
            if (isCurrent()) {
              if (!gotFreshPoints) {
                // Last-known-good only when SSR matches the forming session.
                // Prior-session seeds stay suppressed (empty + no flash of wrong day).
                const ssrOk =
                  !formingSession ||
                  chartPointsMatchSessionYmd(
                    initialChart.points,
                    todayYmd,
                    usSessionYmdFromUnixSeconds,
                  );
                if (ssrOk && initialChart.points.length) {
                  setPoints(initialChart.points);
                }
              }
              setLoading(false);
              setReady(true);
              readyRef.current = true;
            }
          }
        }
        return;
      }

      if (!isCurrent()) return;
      setLoading(true);
      setPeriodAxisLabelsGuarded([]);
      setHoverPriceGuarded(null);
      setHoverTimeUnixGuarded(null);
      setReady(false);
      readyRef.current = false;
      setPoints([]);
      const dailyCadence = chartDataCadence === "daily";
      const cacheKey =
        dailyCadence && kind === "stock"
          ? superinvestorHoldingChartCacheKey(symbol, range, series)
          : null;
      if (cacheKey) {
        const cached = readSuperinvestorHoldingChartCache(cacheKey);
        if (cached?.length) {
          if (!isCurrent()) return;
          setPoints(cached);
          setLoading(false);
          setReady(true);
          readyRef.current = true;
          return;
        }
      }
      const cadenceQ = dailyCadence ? "&cadence=daily" : "";
      const path =
        kind === "stock"
          ? `/api/stocks/${encodeURIComponent(symbol)}/chart?range=${encodeURIComponent(range)}&series=${encodeURIComponent(series)}${cadenceQ}`
          : chartApiPath("crypto", symbol, range, series);
      const disallowStale =
        (kind === "stock" && range === "1D" && formingSession) ||
        (kind === "crypto" && range === "1D");
      try {
        const json = await fetchChartJsonCached<{
          points?: StockChartPoint[];
          liveSessionMinute?: boolean;
        }>(path, chartRangeCacheTtlMs(range), chartRangeCacheStaleMs(range), {
          signal: ac.signal,
          allowStale: !disallowStale,
        });
        if (!isCurrent()) return;
        if (!json) {
          setPoints([]);
          setLoading(false);
          setReady(true);
          readyRef.current = true;
          return;
        }
        let nextPoints = Array.isArray(json.points) ? json.points : [];
        if (
          formingSession &&
          nextPoints.length &&
          !chartPointsMatchSessionYmd(nextPoints, todayYmd, usSessionYmdFromUnixSeconds)
        ) {
          // Prior-session payload while forming — refuse to paint.
          nextPoints = [];
        }
        if (typeof json.liveSessionMinute === "boolean") {
          setLiveSessionMinute(json.liveSessionMinute);
        }
        if (cacheKey && nextPoints.length) writeSuperinvestorHoldingChartCache(cacheKey, nextPoints);
        const applied = applyChartPointsIfCurrent({
          generation: gen,
          currentGeneration: chartRequestGenRef.current,
          prev: [],
          next: nextPoints,
          keepPrevOnEmpty: false,
        });
        if (applied) setPoints(applied);
        setLoading(false);
        setReady(true);
        readyRef.current = true;
      } catch {
        if (!isCurrent()) return;
        if (ac.signal.aborted) return;
        setPoints([]);
        setLoading(false);
        setReady(true);
        readyRef.current = true;
      }
    }
    void load();
    return () => {
      ac.abort();
    };
  }, [kind, symbol, range, series, initialChart, chartDataCadence, holdingsStyle]);

  // Phase 2.6.2: no idle multi-range prefetch — ranges load on request / intent (ChartControls).

  // Refresh 1D during live regular session — ~60s (Supabase WS minute bars). Price only.
  useEffect(() => {
    if (holdingsStyle || kind !== "stock" || range !== "1D" || screenshotPreviewMode) return;
    if (series !== "price") return;
    if (!liveSessionMinute || getUsEquityMarketSession(new Date()) !== "regular") return;
    const pollGen = chartRequestGenRef.current;
    let cancelled = false;
    const pollMs = STOCK_1D_LIVE_CHART_POLL_MS;
    const hasSsr1DSeed =
      initialChart?.range === "1D" &&
      Array.isArray(initialChart.points) &&
      initialChart.points.length >= 2;

    const poll = async () => {
      if (document.hidden || cancelled) return;
      if (chartRequestGenRef.current !== pollGen) return;
      const path = `/api/stocks/${encodeURIComponent(symbol)}/chart?range=1D&series=${encodeURIComponent(series)}`;
      try {
        const json = await fetchShared1DChartJson(path);
        if (!json || cancelled || chartRequestGenRef.current !== pollGen) return;
        const next = Array.isArray(json.points) ? json.points : [];
        if (typeof json.liveSessionMinute === "boolean") {
          setLiveSessionMinute(json.liveSessionMinute);
        }
        if (next.length) {
          setPoints((prev) => {
            const applied = applyChartPointsIfCurrent({
              generation: pollGen,
              currentGeneration: chartRequestGenRef.current,
              prev,
              next,
              keepPrevOnEmpty: true,
            });
            return applied ?? prev;
          });
        }
      } catch {
        /* ignore */
      }
    };
    let id: number;
    if (hasSsr1DSeed) {
      id = window.setInterval(() => void poll(), pollMs);
    } else {
      void poll();
      id = window.setInterval(() => void poll(), pollMs);
    }
    const onVisibility = () => {
      if (!document.hidden) void poll();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      cancelled = true;
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [holdingsStyle, kind, range, series, symbol, screenshotPreviewMode, liveSessionMinute, initialChart]);

  // JPM/TSLA multi-session 1D: refresh Yahoo pre/post bars ~60s so the line fills L→R through the day.
  useEffect(() => {
    if (holdingsStyle || kind !== "stock" || range !== "1D" || screenshotPreviewMode) return;
    if (series !== "price") return;
    if (!usesStock1DMultiSessionChart(symbol)) return;
    const pollGen = chartRequestGenRef.current;
    let cancelled = false;
    const poll = async () => {
      if (document.hidden || cancelled) return;
      if (chartRequestGenRef.current !== pollGen) return;
      const path = `/api/stocks/${encodeURIComponent(symbol)}/chart?range=1D&series=${encodeURIComponent(series)}`;
      try {
        const json = await fetchShared1DChartJson(path);
        if (!json || cancelled || chartRequestGenRef.current !== pollGen) return;
        const next = Array.isArray(json.points) ? json.points : [];
        if (typeof json.liveSessionMinute === "boolean") {
          setLiveSessionMinute(json.liveSessionMinute);
        }
        if (next.length) {
          setPoints((prev) => {
            const applied = applyChartPointsIfCurrent({
              generation: pollGen,
              currentGeneration: chartRequestGenRef.current,
              prev,
              next,
              keepPrevOnEmpty: true,
            });
            return applied ?? prev;
          });
        }
      } catch {
        /* ignore */
      }
    };
    void poll();
    const id = window.setInterval(() => void poll(), STOCK_1D_LIVE_CHART_POLL_MS);
    const onVisibility = () => {
      if (!document.hidden) void poll();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      cancelled = true;
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [holdingsStyle, kind, range, series, symbol, screenshotPreviewMode]);

  // Live crypto 1D (BTC/ETH allowlist) — rolling last 24h, refresh ~60s. Separate from stock session logic:
  // crypto is 24/7, so no market-session gating. Full-replace the series each poll.
  useEffect(() => {
    if (holdingsStyle || kind !== "crypto" || range !== "1D" || screenshotPreviewMode) return;
    if (!isCryptoLive1DSymbol(symbol)) return;
    const pollGen = chartRequestGenRef.current;
    let cancelled = false;
    const poll = async () => {
      if (document.hidden || cancelled) return;
      if (chartRequestGenRef.current !== pollGen) return;
      const path = `/api/crypto/${encodeURIComponent(symbol)}/chart?range=1D&series=${encodeURIComponent(series)}`;
      try {
        const res = await fetch(path, { credentials: "include", cache: "no-store" });
        if (!res.ok || cancelled || chartRequestGenRef.current !== pollGen) return;
        const json = (await res.json()) as { points?: StockChartPoint[] };
        const next = Array.isArray(json.points) ? json.points : [];
        if (next.length) {
          const applied = applyChartPointsIfCurrent({
            generation: pollGen,
            currentGeneration: chartRequestGenRef.current,
            prev: [],
            next,
            keepPrevOnEmpty: false,
          });
          if (applied) setPoints(applied);
        }
      } catch {
        /* ignore */
      }
    };
    void poll();
    const id = window.setInterval(() => void poll(), 60_000);
    const onVisibility = () => {
      if (!document.hidden) void poll();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      cancelled = true;
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [holdingsStyle, kind, range, symbol, series, screenshotPreviewMode]);

  // Series data, price lines, markers
  useLayoutEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;

    const removeSplitBundle = () => {
      const bundle = splitSeriesBundleRef.current;
      if (!bundle) return;
      if (baselinePriceLineRef.current) {
        try {
          bundle.tip.removePriceLine(baselinePriceLineRef.current);
          clearDashedPriceLine(bundle.tip);
        } catch {
          /* ignore */
        }
        baselinePriceLineRef.current = null;
      }
      removeScaleBoundsPriceLines(bundle.tip, scaleTopPriceLineRef, scaleBottomPriceLineRef);
      removeSessionHighLowPriceLines(bundle.tip, sessionHighPriceLineRef, sessionLowPriceLineRef);
      markersRef.current = null;
      overviewInBarMarkersRef.current = null;
      for (const phaseSeries of bundle.byPhase.values()) {
        try {
          chart.removeSeries(phaseSeries);
        } catch {
          /* ignore */
        }
      }
      splitSeriesBundleRef.current = null;
      applyMultiSessionHighlightRef.current = () => {};
      multiSessionPaintOptsRef.current = null;
      seriesRef.current = null;
    };

    const removeOverviewSingleBaselineLine = (s: ISeriesApi<"Baseline"> | ISeriesApi<"Area">) => {
      if (baselinePriceLineRef.current) {
        try {
          s.removePriceLine(baselinePriceLineRef.current);
          clearDashedPriceLine(s);
        } catch {
          /* ignore */
        }
        baselinePriceLineRef.current = null;
      }
    };

    const removeCostLine = () => {
      const s = seriesRef.current;
      if (!s || !costBasisLineRef.current) return;
      try {
        s.removePriceLine(costBasisLineRef.current);
      } catch {
        /* ignore */
      }
      costBasisLineRef.current = null;
    };

    const ensureOverviewSingleSeries = (
      open: number,
      relGrad: boolean,
      sessionAboveOpen: boolean,
    ): ISeriesApi<"Baseline"> => {
      if (splitSeriesBundleRef.current) {
        removeSplitBundle();
      }
      const existing = seriesRef.current;
      if (existing && !splitSeriesBundleRef.current) {
        return existing as ISeriesApi<"Baseline">;
      }
      const s = chart.addSeries(
        BaselineSeries,
        overviewBaselineOptions(
          open,
          "bright",
          isTouchLikeChartDevice(),
          relGrad,
          kindRef.current === "crypto",
          sessionAboveOpen,
        ),
      );
      seriesRef.current = s;
      markersRef.current = createSeriesMarkers(s, [], { autoScale: true }) as ISeriesMarkersPluginApi<UTCTimestamp>;
      return s;
    };

    let series = seriesRef.current;
    let markers = markersRef.current;

    if (!chartPoints.length) {
      removeSplitBundle();
      overviewInBarMarkersRef.current = null;
      series?.setData([]);
      holdingsFillUnderlayRef.current?.setData([]);
      markers?.setMarkers([]);
      if (series) {
        removeScaleBoundsPriceLines(series, scaleTopPriceLineRef, scaleBottomPriceLineRef);
        removeSessionHighLowPriceLines(series, sessionHighPriceLineRef, sessionLowPriceLineRef);
        removeYAxisTickLabels(series, yAxisTickLinesRef);
        removeOverviewSingleBaselineLine(series);
      }
      sessionOpenPriceRef.current = null;
      removeCostLine();
      return;
    }

    const useLiveSessionChart = stock1DLiveSessionRef.current;
    const timeZone = useLiveSessionChart ? STOCK_1D_LIVE_SESSION_TZ : dataTimeZoneRef.current;
    const liveSessionYmd = useLiveSessionChart
      ? resolveStock1DLiveSessionYmd(chartPoints, timeZone, new Date(), {
          liveSessionMinute: liveSessionMinuteRef.current,
        })
      : null;
    const sessionChartPoints = chartPoints;
    const valued = sessionChartPoints.filter(
      (p) => isFiniteNumber(p.time) && isFiniteNumber(p.value),
    );
    const valuedLineData = valued.map((p) => ({
      time: p.time as UTCTimestamp,
      value: p.value,
    }));
    const data =
      useLiveSessionChart && liveSessionMinuteRef.current
        ? stock1DLiveSessionLineDataWithGapBreaks(valued)
        : valuedLineData;

    const multiSessionChart = stockChartPointsHaveSessionPhases(sessionChartPoints);
    // Multi-session + normal 1D: dashed open = prior regular close (matches header “At close” %).
    const prevCloseBase =
      !holdingsStyleRef.current &&
      rangeRef.current === "1D" &&
      isFiniteNumber(previousCloseBaseline) &&
      previousCloseBaseline > 0
        ? previousCloseBaseline
        : null;
    const open =
      prevCloseBase ??
      (useLiveSessionChart && liveSessionYmd
        ? (resolveSessionOpenAnchorValue(
            sessionChartPoints,
            liveSessionYmd,
            timeZone,
            liveSessionMinuteRef.current ? null : liveSpotUsdRef.current,
            new Date(),
            { liveSessionMinute: liveSessionMinuteRef.current },
          ) ?? sessionChartPoints.find((p) => isFiniteNumber(p.value))?.value)
        : sessionChartPoints.find((p) => isFiniteNumber(p.value))?.value);
    if (!isFiniteNumber(open)) {
      removeSplitBundle();
      overviewInBarMarkersRef.current = null;
      const sInv = seriesRef.current;
      if (sInv) {
        removeScaleBoundsPriceLines(sInv, scaleTopPriceLineRef, scaleBottomPriceLineRef);
        removeSessionHighLowPriceLines(sInv, sessionHighPriceLineRef, sessionLowPriceLineRef);
        removeYAxisTickLabels(sInv, yAxisTickLinesRef);
      }
      seriesRef.current?.setData([]);
      holdingsFillUnderlayRef.current?.setData([]);
      markersRef.current?.setMarkers([]);
      return;
    }

    const tipForSessionColor = valuedLineData.at(-1)?.value;
    const sessionAboveOpen =
      tipForSessionColor != null && Number.isFinite(tipForSessionColor)
        ? tipForSessionColor >= open
        : true;

    if (holdingsStyle) {
      overviewInBarMarkersRef.current = null;
      removeSplitBundle();
      series = seriesRef.current;
      if (!series) return;
      removeSessionHighLowPriceLines(series, sessionHighPriceLineRef, sessionLowPriceLineRef);
      if (baselinePriceLineRef.current) {
        try {
          series.removePriceLine(baselinePriceLineRef.current);
        } catch {
          /* ignore */
        }
        baselinePriceLineRef.current = null;
      }
      clearDashedPriceLine(series);
      holdingsFillUnderlayRef.current?.setData(data);
      series.setData(data);
      fitContentWithMobilePlotGutter(
        chart,
        containerRef.current?.clientWidth ?? chart.paneSize(0).width,
        data.length,
      );

      if (costBasisPrice != null && Number.isFinite(costBasisPrice) && costBasisPrice > 0) {
        const title = costBasisPriceLineTitle(costBasisPrice);
        let cbl = costBasisLineRef.current;
        if (!cbl) {
          cbl = series.createPriceLine({
            price: costBasisPrice,
            color: BASELINE_LINE,
            lineWidth: 1,
            lineStyle: LineStyle.Dashed,
            axisLabelVisible: true,
            lineVisible: true,
            title,
          });
          costBasisLineRef.current = cbl;
        } else {
          cbl.applyOptions({ price: costBasisPrice, title, lineVisible: true });
        }
      } else {
        removeCostLine();
      }

      if (holdingsQuarterBands.length > 0) {
        holdingsLineEnterCancelRef.current?.();
        holdingsLineEnterCancelRef.current = null;
        holdingsLineEnterDoneRef.current = true;
        applyHoldingsLineRevealClip(wrapRef.current, 1);
        markersRef.current?.setMarkers([]);
      } else {
        const chartMarkers = tradeMarkersForChart(tradeMarkers, data);
        holdingsDeferredMarkersRef.current = chartMarkers;
        const lineAnimKey = `${symbol}:${range}:${data.length}:${data[0]?.time ?? ""}:${data.at(-1)?.time ?? ""}`;
        const shouldAnimateHoldingsLine =
          readyRef.current &&
          !loadingRef.current &&
          !screenshotPreviewMode &&
          data.length >= 2 &&
          !prefersReducedFundamentalsBarMotion();

        if (shouldAnimateHoldingsLine && lineAnimKey !== holdingsLineAnimKeyRef.current) {
          holdingsLineAnimKeyRef.current = lineAnimKey;
          holdingsLineEnterCancelRef.current?.();
          holdingsLineEnterDoneRef.current = false;
          markersRef.current?.setMarkers([]);
          applyHoldingsLineRevealClip(wrapRef.current, 0);
          holdingsLineEnterCancelRef.current = runFundamentalsBarEnterAnimation({
            periodCount: 1,
            onFrame: (elapsedMs) => {
              applyHoldingsLineRevealClip(
                wrapRef.current,
                fundamentalsBarEnterProgress(0, 1, elapsedMs),
              );
            },
            onComplete: () => {
              holdingsLineEnterDoneRef.current = true;
              applyHoldingsLineRevealClip(wrapRef.current, 1);
              markersRef.current?.setMarkers(holdingsDeferredMarkersRef.current);
              holdingsLineEnterCancelRef.current = null;
            },
          });
        } else if (shouldAnimateHoldingsLine && !holdingsLineEnterDoneRef.current) {
          // Trade markers may arrive while the line is still revealing — defer until complete.
        } else {
          holdingsLineEnterCancelRef.current?.();
          holdingsLineEnterCancelRef.current = null;
          holdingsLineEnterDoneRef.current = true;
          applyHoldingsLineRevealClip(wrapRef.current, 1);
          markersRef.current?.setMarkers(chartMarkers);
        }
      }
      requestAnimationFrame(() => syncQuarterBandLayoutsRef.current?.());
      // Portfolio chart: hide top/bottom plot border lines (keep right-axis numbers).
      removeScaleBoundsPriceLines(series, scaleTopPriceLineRef, scaleBottomPriceLineRef);
      if (!hideMobileYAxisLabelsRef.current) {
        syncYAxisTickLabels(
        chart,
        series,
        yAxisTickLinesRef,
        Y_AXIS_LABEL_COUNT,
        holdingsPlotBackdropRef.current,
        assetPlotChromeRef.current,
      );
      } else {
        removeYAxisTickLabels(series, yAxisTickLinesRef);
      }
      resyncYAxisAfterAutoscaleRef.current();
      return;
    }

    removeCostLine();

    const useMultiSessionChart = stock1DMultiSessionRef.current || multiSessionChart;
    const multiSessionYmd = useMultiSessionChart
      ? resolveStock1DMultiSessionYmd(sessionChartPoints)
      : null;
    const relGrad = baselineRelativeGradientEnabled(
      sessionChartPoints.filter((p) => isFiniteNumber(p.value)),
      open,
    );

    // Baseline fills shade the whole band past the base; if the session never crosses open,
    // hide the unused side so we don't paint an empty red/green strip.
    let sessionMin = Infinity;
    let sessionMax = -Infinity;
    for (const p of valuedLineData) {
      if (p.value < sessionMin) sessionMin = p.value;
      if (p.value > sessionMax) sessionMax = p.value;
    }
    const hideBottomFill = Number.isFinite(sessionMin) && sessionMin >= open;
    const hideTopFill = Number.isFinite(sessionMax) && sessionMax <= open;

    const autoscaleWithPrior = (original: () => AutoscaleInfo | null) => {
      const info = original();
      if (prevCloseBase == null || !info?.priceRange) return info;
      return {
        ...info,
        priceRange: {
          minValue: Math.min(info.priceRange.minValue, prevCloseBase),
          maxValue: Math.max(info.priceRange.maxValue, prevCloseBase),
        },
      };
    };

    let single: ISeriesApi<"Baseline">;
    let baselineData: Array<{ time: UTCTimestamp; value: number }> = valuedLineData;
    const multiPhases = useMultiSessionChart
      ? splitStock1DMultiSessionPhases(sessionChartPoints)
      : null;

    if (multiPhases) {
      if (seriesRef.current && !splitSeriesBundleRef.current) {
        try {
          chart.removeSeries(seriesRef.current);
        } catch {
          /* ignore */
        }
        seriesRef.current = null;
        markersRef.current = null;
      }

      const order = multiPhases.series.map((s) => s.phase);
      const orderKey = order.join("|");
      let bundle = splitSeriesBundleRef.current;
      const bundleKey = bundle?.order.join("|") ?? "";
      if (!bundle || bundleKey !== orderKey) {
        if (bundle) removeSplitBundle();
        const byPhase = new Map<Stock1DMultiSessionPhase, ISeriesApi<"Baseline">>();
        for (const row of multiPhases.series) {
          const isLatest = row.phase === multiPhases.latest;
          const phaseSeries = chart.addSeries(
            BaselineSeries,
            overviewBaselineOptions(
              open,
              isLatest ? "bright" : "dim",
              isTouchLikeChartDevice(),
              isLatest ? relGrad : false,
              kindRef.current === "crypto",
              sessionAboveOpen,
            ),
          );
          byPhase.set(row.phase, phaseSeries);
        }
        const tip = byPhase.get(multiPhases.latest)!;
        bundle = { byPhase, order, latest: multiPhases.latest, tip };
        splitSeriesBundleRef.current = bundle;
        seriesRef.current = tip;
        markersRef.current = createSeriesMarkers(tip, [], {
          autoScale: true,
        }) as ISeriesMarkersPluginApi<UTCTimestamp>;
        multiSessionHighlightPhaseRef.current = "__latest__";
      } else {
        bundle.latest = multiPhases.latest;
        bundle.tip = bundle.byPhase.get(multiPhases.latest) ?? bundle.tip;
        seriesRef.current = bundle.tip;
      }

      single = bundle.tip;
      markers = markersRef.current;
      if (!markers) return;

      const toLine = (rows: Array<{ time: number; value: number }>) =>
        rows.map((p) => ({ time: p.time as UTCTimestamp, value: p.value }));

      // Freeze Y-scale from the full session (+ prior close so the open dash stays on-screen).
      const frozenMin = Math.min(
        sessionMin,
        prevCloseBase != null && Number.isFinite(prevCloseBase) ? prevCloseBase : sessionMin,
        open,
      );
      const frozenMax = Math.max(
        sessionMax,
        prevCloseBase != null && Number.isFinite(prevCloseBase) ? prevCloseBase : sessionMax,
        open,
      );
      const frozenPad = Math.max((frozenMax - frozenMin) * 0.02, 0.01);
      const frozenAutoscale = (): AutoscaleInfo => ({
        priceRange: {
          minValue: frozenMin - frozenPad,
          maxValue: frozenMax + frozenPad,
        },
      });

      multiSessionPaintOptsRef.current = {
        open,
        relGrad,
        hideBottomFill,
        hideTopFill,
        sessionAboveOpen,
        autoscaleWithPrior: () => frozenAutoscale(),
      };

      const paintPhaseStyle = (
        phaseSeries: ISeriesApi<"Baseline">,
        variant: "bright" | "dim",
        isTip: boolean,
      ) => {
        const opts = multiSessionPaintOptsRef.current!;
        const prev = phaseSeries.options() as {
          crosshairMarkerBorderColor?: string;
          priceLineColor?: string;
        };
        phaseSeries.applyOptions({
          ...overviewBaselineOptions(
            opts.open,
            variant,
            isTouchLikeChartDevice(),
            variant === "bright" ? opts.relGrad : false,
            kindRef.current === "crypto",
            opts.sessionAboveOpen,
          ),
          // Tip keeps axis badge + last-price dashed line even when another phase is bright.
          lastValueVisible: isTip && !isTouchLikeChartDevice(),
          priceLineVisible: isTip && !isTouchLikeChartDevice(),
          priceLineWidth: 1,
          priceLineStyle: LineStyle.Dashed,
          crosshairMarkerBorderColor: prev.crosshairMarkerBorderColor,
          priceLineColor: prev.priceLineColor,
          ...(fxRef.current && chartMetricSeriesRef.current === "price"
            ? { priceFormat: fxPriceFormat(opts.open) }
            : {}),
          ...(opts.hideBottomFill
            ? { bottomFillColor1: "rgba(0,0,0,0)", bottomFillColor2: "rgba(0,0,0,0)" }
            : {}),
          ...(opts.hideTopFill
            ? { topFillColor1: "rgba(0,0,0,0)", topFillColor2: "rgba(0,0,0,0)" }
            : {}),
          autoscaleInfoProvider: () => frozenAutoscale(),
          lastPriceAnimation: LastPriceAnimationMode.Disabled,
        });
      };

      /** Hover: bright/dim the focused phase; keep multicolor stroke above/below baseline. */
      const paintPhaseColorsOnly = (
        phaseSeries: ISeriesApi<"Baseline">,
        variant: "bright" | "dim",
      ) => {
        const opts = multiSessionPaintOptsRef.current!;
        const fills = baselineUpDownFillColors(variant);
        phaseSeries.applyOptions({
          baseValue: { type: "price", price: opts.open },
          ...fills,
          relativeGradient: variant === "bright" ? opts.relGrad : false,
          ...(opts.hideBottomFill
            ? { bottomFillColor1: "rgba(0,0,0,0)", bottomFillColor2: "rgba(0,0,0,0)" }
            : {}),
          ...(opts.hideTopFill
            ? { topFillColor1: "rgba(0,0,0,0)", topFillColor2: "rgba(0,0,0,0)" }
            : {}),
        });
      };

      const focusFromKey = (key: string | null): Stock1DMultiSessionPhase => {
        if (key && key !== "__latest__" && bundle!.byPhase.has(key as Stock1DMultiSessionPhase)) {
          return key as Stock1DMultiSessionPhase;
        }
        return bundle!.latest;
      };

      const applyPhaseHighlight = (phase: StockChartPoint["sessionPhase"] | null) => {
        const b = splitSeriesBundleRef.current;
        if (!b) return;
        const key = phase ?? "__latest__";
        if (multiSessionHighlightPhaseRef.current === key) return;
        // Same visual focus (e.g. idle `__latest__` ↔ hovering tip phase) — skip paint.
        const focus = focusFromKey(key);
        const prevFocus = focusFromKey(multiSessionHighlightPhaseRef.current);
        multiSessionHighlightPhaseRef.current = key;
        if (focus === prevFocus) return;
        // Prior-close dash stays fixed; only bright/dim the focused session.
        for (const [p, phaseSeries] of b.byPhase) {
          paintPhaseColorsOnly(phaseSeries, p === focus ? "bright" : "dim");
        }
      };

      // Stable setData per phase — hover only flips bright/dim colors.
      for (const row of multiPhases.series) {
        const phaseSeries = bundle.byPhase.get(row.phase);
        if (!phaseSeries) continue;
        phaseSeries.setData(toLine(row.points));
      }

      const idleFocus = focusFromKey(multiSessionHighlightPhaseRef.current);
      for (const [p, phaseSeries] of bundle.byPhase) {
        paintPhaseStyle(phaseSeries, p === idleFocus ? "bright" : "dim", p === bundle.latest);
      }
      applyMultiSessionHighlightRef.current = applyPhaseHighlight;
    } else {
      removeSplitBundle();
      single = ensureOverviewSingleSeries(open, relGrad, sessionAboveOpen);
      markers = markersRef.current;
      if (!markers) return;

      single.applyOptions({
        ...overviewBaselineOptions(
          open,
          "bright",
          isTouchLikeChartDevice(),
          relGrad,
          kindRef.current === "crypto",
          sessionAboveOpen,
        ),
        // Live ticks re-apply options mid-hover: keep tip + dashed last-price line colors.
        crosshairMarkerBorderColor: single.options().crosshairMarkerBorderColor,
        priceLineColor: (single.options() as { priceLineColor?: string }).priceLineColor,
        ...(fxRef.current && chartMetricSeriesRef.current === "price"
          ? { priceFormat: fxPriceFormat(open) }
          : {}),
        ...(hideBottomFill
          ? { bottomFillColor1: "rgba(0,0,0,0)", bottomFillColor2: "rgba(0,0,0,0)" }
          : {}),
        ...(hideTopFill ? { topFillColor1: "rgba(0,0,0,0)", topFillColor2: "rgba(0,0,0,0)" } : {}),
        // Keep the prior-close baseline on screen even when the whole session traded above/below it.
        autoscaleInfoProvider: autoscaleWithPrior,
      });
      if (
        (useLiveSessionChart || useMultiSessionChart) &&
        !stock1DUsesLiveSessionClock(new Date(), { liveSessionMinute: liveSessionMinuteRef.current })
      ) {
        single.applyOptions({ lastPriceAnimation: LastPriceAnimationMode.Disabled });
      }
    }

    if (useMultiSessionChart && multiSessionYmd) {
      let span = liveSessionSpanSeriesRef.current;
      if (!span) {
        span = chart.addSeries(LineSeries, {
          visible: true,
          color: "rgba(0,0,0,0)",
          lineWidth: 1,
          lineVisible: false,
          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerVisible: false,
          autoscaleInfoProvider: () => null,
        });
        liveSessionSpanSeriesRef.current = span;
      }
      span.setData(multiSessionSpanWhitespaceData(multiSessionYmd, STOCK_1D_LIVE_SESSION_TZ));
    } else if (useLiveSessionChart && liveSessionYmd) {
      let span = liveSessionSpanSeriesRef.current;
      if (!span) {
        span = chart.addSeries(LineSeries, {
          visible: true,
          color: "rgba(0,0,0,0)",
          lineWidth: 1,
          lineVisible: false,
          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerVisible: false,
          autoscaleInfoProvider: () => null,
        });
        liveSessionSpanSeriesRef.current = span;
      }
      span.setData(liveSessionSpanWhitespaceData(liveSessionYmd, timeZone));
    } else {
      liveSessionSpanSeriesRef.current?.setData([]);
    }

    baselineData =
      useLiveSessionChart && liveSessionYmd && !liveSessionMinuteRef.current
        ? padStock1DLiveSessionBaselineData(valuedLineData, liveSessionYmd, open, timeZone)
        : valuedLineData;
    const seriesData =
      useLiveSessionChart && liveSessionMinuteRef.current ? data : baselineData;

    chart.timeScale().applyOptions({
      shiftVisibleRangeOnNewBar: false,
      allowShiftVisibleRangeOnWhitespaceReplacement: false,
      ...((useLiveSessionChart && liveSessionYmd) || (useMultiSessionChart && multiSessionYmd)
        ? {
            fixLeftEdge: true,
            fixRightEdge: false,
            rightOffset: 0,
            lockVisibleTimeRangeOnResize: true,
          }
        : mobileTimeScaleOptions(containerWidthRef.current)),
    });

    if (!multiPhases) {
      single.setData(seriesData);
    }
    // Range/session open — dashed horizontal across the plot (all asset overview charts).
    // Multi-session: prefer focused-session open (idle = latest / AH) from paint opts.
    const baselineOpen = multiSessionPaintOptsRef.current?.open ?? open;
    let bl = baselinePriceLineRef.current;
    if (!bl) {
      bl = single.createPriceLine({
        price: baselineOpen,
        color: BASELINE_LINE,
        lineWidth: 1,
        lineStyle: LineStyle.LargeDashed,
        axisLabelVisible: false,
        lineVisible: false,
      });
      baselinePriceLineRef.current = bl;
    } else {
      bl.applyOptions({ price: baselineOpen });
    }
    dashedPriceLineFor(single).setLine(baselineOpen, BASELINE_LINE, BASELINE_DASH_PX);

    if (useLiveSessionChart || useMultiSessionChart) {
      sessionOpenPriceRef.current = baselineOpen;
      applyLiveSessionSeriesBadgeOptions(single, hideMobileYAxisLabelsRef.current);
      const tip = valuedLineData.at(-1)?.value;
      if (tip != null && Number.isFinite(tip)) syncLiveSessionTipChrome(single, tip);
    } else {
      sessionOpenPriceRef.current = null;
      single.applyOptions({ priceLineVisible: false });
    }

    if (useMultiSessionChart && multiSessionYmd) {
      liveSessionChartMetaRef.current = {
        ymd: multiSessionYmd,
        dataLen: baselineData.length,
        timeZone: STOCK_1D_LIVE_SESSION_TZ,
      };
      const pinMultiScale = () => {
        applyStock1DMultiSessionTimeScale(chart, multiSessionYmd, STOCK_1D_LIVE_SESSION_TZ, () =>
          syncLiveSessionAxisLabelsRef.current?.(),
        );
      };
      requestAnimationFrame(() => {
        pinMultiScale();
        requestAnimationFrame(pinMultiScale);
      });
    } else if (useLiveSessionChart && liveSessionYmd) {
      liveSessionChartMetaRef.current = {
        ymd: liveSessionYmd,
        dataLen: baselineData.length,
        timeZone,
      };
      const pinSessionScale = () => {
        applyStock1DLiveSessionTimeScale(
          chart,
          liveSessionYmd,
          timeZone,
          baselineData.length,
          () => syncLiveSessionAxisLabelsRef.current?.(),
        );
      };
      // Pin after setData — time scale must include the 16:00 whitespace anchor first.
      requestAnimationFrame(() => {
        pinSessionScale();
        requestAnimationFrame(pinSessionScale);
      });
    } else {
      liveSessionChartMetaRef.current = null;
      const plotW = containerRef.current?.clientWidth ?? chart.paneSize(0).width;
      fitChartTimeScaleRef.current(chart, plotW, data.length);
    }
    // No end-of-line “live” dot — hover crosshair marker is enough.
    overviewInBarMarkersRef.current = null;
    markers.setMarkers([]);
    syncRangePriceBadgesRef.current?.();
    removeScaleBoundsPriceLines(single, scaleTopPriceLineRef, scaleBottomPriceLineRef);
    removeSessionHighLowPriceLines(single, sessionHighPriceLineRef, sessionLowPriceLineRef);
    if (!hideMobileYAxisLabelsRef.current) {
      syncYAxisTickLabels(
        chart,
        single,
        yAxisTickLinesRef,
        Y_AXIS_LABEL_COUNT,
        holdingsPlotBackdropRef.current,
        assetPlotChromeRef.current,
      );
    } else {
      removeYAxisTickLabels(single, yAxisTickLinesRef);
    }
    resyncYAxisAfterAutoscaleRef.current();
    if (!useLiveSessionChart && !useMultiSessionChart) {
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          if (!holdingsStyle && !loadingRef.current && chartRef.current && hoverTimeRef.current == null) {
            setPeriodAxisLabelsGuarded(
              syncOverviewPeriodAxisLabels(
                chartRef.current,
                pointsRef.current,
                dataTimeZoneRef.current,
                overviewBottomAxisModeRef.current,
                containerWidthRef.current,
                periodAxisSyncOptionsRef.current,
              ),
            );
          }
        });
      });
    }
  }, [chartPoints, holdingsStyle, tradeMarkers, holdingsQuarterBands, costBasisPrice, previousCloseBaseline, kind, series, symbol, screenshotPreviewMode, chartThemePaintKey]);

  const empty = !loading && chartPoints.length === 0;

  useEffect(() => {
    if (skeletonRevealRafRef.current) {
      cancelAnimationFrame(skeletonRevealRafRef.current);
      skeletonRevealRafRef.current = 0;
    }
    if (loading || !ready) {
      skeletonRevealedKeyRef.current = null;
      setShowSkeleton(true);
      return;
    }
    // Confirmed empty range — drop skeleton and show the empty message.
    if (!hasChartPoints) {
      setShowSkeleton(false);
      return;
    }
    // Already on screen for this series: live ticks just repaint the line.
    if (skeletonRevealedKeyRef.current === skeletonDataKey) {
      setShowSkeleton(false);
      return;
    }
    setShowSkeleton(true);
    let cancelled = false;
    let revealTimer: ReturnType<typeof setTimeout> | null = null;
    // Wait for LWCharts to paint setData, then a short beat so the empty pane never flashes.
    skeletonRevealRafRef.current = requestAnimationFrame(() => {
      skeletonRevealRafRef.current = requestAnimationFrame(() => {
        skeletonRevealRafRef.current = 0;
        revealTimer = setTimeout(() => {
          if (cancelled) return;
          skeletonRevealedKeyRef.current = skeletonDataKey;
          setShowSkeleton(false);
        }, 50);
      });
    });
    return () => {
      cancelled = true;
      if (revealTimer) clearTimeout(revealTimer);
      if (skeletonRevealRafRef.current) {
        cancelAnimationFrame(skeletonRevealRafRef.current);
        skeletonRevealRafRef.current = 0;
      }
    };
  }, [loading, ready, hasChartPoints, skeletonDataKey]);

  const overviewHoverTooltip = useMemo(() => {
    if (holdingsStyle || !overviewHover) return null;
    const hoverPrice = overviewHover.price;
    if (!Number.isFinite(hoverPrice)) return null;
    const valueLabel =
      fx && series === "price"
        ? formatFxValue(hoverPrice)
        : kind === "stock" && series === "marketCap"
          ? formatMarketCapAxis(hoverPrice)
          : kind === "stock" && series === "return"
            ? formatReturnAxis(hoverPrice)
            : kind === "crypto"
              ? formatCryptoUsd(hoverPrice)
              : `$${formatStockPriceAxis(hoverPrice)}`;

    if (series === "return") {
      return { valueLabel, changeLabel: null as string | null, changePct: null as number | null };
    }

    const openPoint = chartPoints.find((p) => isFiniteNumber(p.value));
    const open =
      range === "1D" && isFiniteNumber(previousCloseBaseline) && previousCloseBaseline > 0
        ? previousCloseBaseline
        : openPoint?.value;
    if (open == null || !Number.isFinite(open) || open === 0) {
      return { valueLabel, changeLabel: null, changePct: null };
    }

    const changePct = ((hoverPrice - open) / open) * 100;
    return {
      valueLabel,
      changeLabel: formatSignedPercent2dp(changePct),
      changePct,
    };
  }, [holdingsStyle, overviewHover, fx, kind, series, chartPoints, range, previousCloseBaseline]);

  const overviewMetricTitle =
    series === "marketCap" ? "Market cap" : series === "return" ? "Return" : "Price";

  const overviewTooltipPos = useMemo(() => {
    if (holdingsStyle || !overviewHover || containerWidth <= 0 || !overviewHoverTooltip) return null;
    return layoutPointTooltip(overviewHover.point, containerWidth, plotHeight, 40);
  }, [holdingsStyle, overviewHover, containerWidth, plotHeight, overviewHoverTooltip]);

  const quarterBandPlotInset = useMemo(() => {
    const { top, bottom } = chartSeriesPlotInsetPct(containerWidth);
    return { top: `${top}%`, bottom: `${bottom}%` };
  }, [containerWidth]);

  const holdingsEarlierLines = useMemo(
    () => (holdingsEarlierSummary ? formatEarlierActivityLines(holdingsEarlierSummary) : []),
    [holdingsEarlierSummary],
  );

  const showHoldingsActivityOverlay =
    holdingsStyle && (quarterBandLayouts.length > 0 || holdingsEarlierSummary != null);

  /** Hover date on the bottom time legend (not the plot top). */
  const activeBottomAxisLabel = useMobileOverviewCrosshair
    ? null
    : holdingsStyle
      ? null
      : (overviewHover?.axisLabel?.label ? overviewHover.axisLabel : null);

  const visiblePeriodAxisLabels = useMemo(() => {
    if (periodAxisLabels.length === 0) return [];
    if (!Number.isFinite(containerWidth) || containerWidth <= 0) return periodAxisLabels;
    const clampLeft = (x: number) =>
      Math.min(Math.max(0, x), Math.max(0, containerWidth - 8));

    const isLive1DSessionAxis =
      periodAxisLabels.length > 0 &&
      periodAxisLabels.every((lab) => lab.key.startsWith("live-1d-"));

    if (screenshotPreviewMode || isLive1DSessionAxis) {
      return periodAxisLabels.map((lab) => ({
        ...lab,
        leftPx: clampLeft(lab.leftPx),
      }));
    }

    const out: OverviewAxisLabel[] = [];
    let last = -Infinity;
    // Avoid overlaps near the edges where multiple labels clamp to the same left position.
    for (const lab of periodAxisLabels) {
      const left = clampLeft(lab.leftPx);
      if (left - last < 24) continue;
      out.push({ ...lab, leftPx: left });
      last = left;
    }
    return out;
  }, [periodAxisLabels, containerWidth, screenshotPreviewMode]);

  const leftmostPeriodAxisLeftPx = useMemo(() => {
    if (!periodAxisLabels.length) return null;
    return periodAxisLabels.reduce((min, lab) => Math.min(min, lab.leftPx), periodAxisLabels[0]!.leftPx);
  }, [periodAxisLabels]);

  const activeBottomAxisAnchor = useMemo((): PeriodAxisLabelAnchor => {
    if (!activeBottomAxisLabel) return "center";
    const isLeftmostTick =
      leftmostPeriodAxisLeftPx != null &&
      activeBottomAxisLabel.leftPx <= leftmostPeriodAxisLeftPx + 4;
    return resolvePeriodAxisLabelAnchor(activeBottomAxisLabel.leftPx, {
      isLeftmost: isLeftmostTick || activeBottomAxisLabel.leftPx <= 24,
    });
  }, [activeBottomAxisLabel, leftmostPeriodAxisLeftPx]);

  return (
    <div
      ref={containerRef}
      className={cn(
        "relative z-0 min-w-0 select-none",
        useCustomBottomAxis ? "flex flex-col" : "",
        useMobileOverviewCrosshair && "touch-pan-y",
      )}
      style={{ height: chartHeight }}
      onMouseLeave={
        useCustomBottomAxis && !screenshotPreviewMode
          ? () => {
              crosshairHoveredRef.current = false;
              hoverTimeRef.current = null;
              clearOverviewHover();
              if (!useMobileOverviewCrosshair) {
                if (stock1DLiveSessionRef.current || stock1DMultiSessionRef.current) {
                  pinLiveSessionTimeScaleAndSyncAxisRef.current?.();
                } else {
                  const c = chartRef.current;
                  if (c && points.length > 0) {
                    setPeriodAxisLabelsGuarded(
                      syncOverviewPeriodAxisLabels(
                        c,
                        points,
                        dataTimeZoneRef.current,
                        overviewBottomAxisModeRef.current,
                        containerWidthRef.current,
                        periodAxisSyncOptions,
                      ),
                    );
                  }
                }
              }
            }
          : undefined
      }
    >
      <div className={cn("relative min-h-0", useCustomBottomAxis ? "min-w-0 flex-1" : "absolute inset-0")} style={useCustomBottomAxis ? { height: plotHeight } : undefined}>
      <div className={cn("pointer-events-none absolute inset-0 z-0", holdingsStyle && holdingsPlotBackdrop === "surface" ? "bg-surface" : CHART_PLOT_BACKGROUND_CLASS)} aria-hidden />
      {showAssetPlotChrome ? (
        <div className={cn("z-[1]", CHART_PLOT_DOTS_PATTERN_CLASS)} aria-hidden />
      ) : null}
      {showHoldingsActivityOverlay ? (
        <HoldingsQuarterBandsOverlay
          layouts={quarterBandLayouts}
          earlierSummary={holdingsEarlierSummary}
          earlierLines={holdingsEarlierLines}
          plotInsetTop={quarterBandPlotInset.top}
          plotInsetBottom={quarterBandPlotInset.bottom}
          plotBackdrop={holdingsPlotBackdrop}
        />
      ) : null}
      <div
        ref={wrapRef}
        // Hide while skeleton is up (no empty-canvas flash). Fade in only after reveal.
        className={cn(
          "absolute inset-0 z-10",
          showSkeleton || loading || !ready
            ? "opacity-0"
            : "opacity-100 transition-opacity duration-300 ease-out",
        )}
      />
      <div
        ref={dimOverlayRef}
        className={cn(
          "pointer-events-none absolute inset-y-0 right-0 z-[15]",
          holdingsStyle && holdingsPlotBackdrop === "surface" ? "bg-surface/55" : CHART_PLOT_BACKGROUND_FAINT_CLASS,
        )}
        style={{ display: "none", left: 0 }}
        aria-hidden
      />
      {holdingsStyle ? (
        <>
          <div
            ref={holdingsPriceTooltipRef}
            className={cn(
              "pointer-events-none absolute z-30 min-w-[148px] px-3 py-2 will-change-[left,top]",
              tooltipSurfaceClassName,
            )}
            style={{ display: "none" }}
            role="tooltip"
          >
            <p ref={holdingsPriceTooltipTextRef} className="text-xs font-semibold tabular-nums text-fg" />
          </div>
          <div
            ref={holdingsTradeTooltipRef}
            className={cn(
              "pointer-events-none absolute z-30 min-w-[220px] max-w-[280px] px-3 py-2 text-[12px] leading-4 will-change-[left,top]",
              tooltipSurfaceClassName,
            )}
            style={{ display: "none" }}
            role="status"
          >
            <div ref={holdingsTradeTooltipBodyRef} />
          </div>
        </>
      ) : null}
      {!holdingsStyle && !showSkeleton && !loading && ready && (!screenshotPreviewMode || screenshotShowRangeBadges)
        ? [rangeOpenBadge, rangeHighBadge, rangePriorCloseBadge]
            .filter((b): b is RangeChartPriceBadge => b != null)
            .map((badge) => (
              <div
                key={
                  badge.anchor === "start"
                    ? "open"
                    : badge.anchor === "baseline"
                      ? "prior-close"
                      : "high"
                }
                className={`pointer-events-none absolute max-w-[min(100%,120px)] -translate-y-full pb-1 ${
                  screenshotPreviewMode ? "z-50" : "z-20"
                } ${badge.anchor === "center" ? "-translate-x-1/2" : ""}`}
                style={{ left: badge.left, top: badge.top }}
                aria-hidden={screenshotPreviewMode ? undefined : true}
              >
                <span className={RANGE_PRICE_BADGE_CLASS}>{badge.label}</span>
              </div>
            ))
        : null}
      {!holdingsStyle && !showSkeleton && !loading && ready && liveTipPulse ? (
        <div
          className="pointer-events-none absolute z-[26]"
          style={{
            left: liveTipPulse.left,
            top: liveTipPulse.top,
            color: liveTipPulse.color,
            transform: "translate(-50%, -50%)",
          }}
          aria-hidden
        >
          <span className="fs-live-tip-pulse" />
        </div>
      ) : null}
      {!holdingsStyle &&
      !screenshotPreviewMode &&
      !useMobileOverviewCrosshair &&
      overviewHoverTooltip &&
      overviewHover &&
      overviewTooltipPos ? (
        <div
          className={cn(
            "pointer-events-none absolute z-30 min-w-[148px] px-3 py-2",
            tooltipSurfaceClassName,
          )}
          style={{
            left: overviewTooltipPos.left,
            top: overviewTooltipPos.top,
            transform: overviewTooltipPos.transform,
          }}
          role="tooltip"
        >
          <p className="text-xs font-semibold tabular-nums text-fg">
            {overviewMetricTitle}: {overviewHoverTooltip.valueLabel}
          </p>
          {overviewHoverTooltip.changeLabel != null ? (
            <p
              className={cn(
                "text-xs font-semibold tabular-nums",
                overviewHoverTooltip.changePct != null && overviewHoverTooltip.changePct > 0
                  ? "text-up"
                  : overviewHoverTooltip.changePct != null && overviewHoverTooltip.changePct < 0
                    ? "text-down"
                    : "text-fg-muted",
              )}
            >
              {overviewHoverTooltip.changeLabel}
            </p>
          ) : null}
        </div>
      ) : null}
      {showSkeleton ? (
        <div className="absolute inset-0 z-20 flex flex-col px-1 py-1">
          <ChartSkeleton fill variant="minimal" />
        </div>
      ) : null}
      {empty && !showSkeleton ? (
        <div className="absolute inset-0 z-20 flex items-center justify-center px-6 text-center text-[14px] text-fg-muted">
          {kind === "stock" && series === "marketCap"
            ? "No market cap data for this range (shares outstanding unavailable)."
            : kind === "stock" && series === "return"
              ? "No return data for this range."
              : "No price data for this range."}
        </div>
      ) : null}
      </div>
      {useCustomBottomAxis && !loading && (!screenshotPreviewMode || screenshotShowHorizontalLegend) ? (
        <div
          className={cn(
            "relative w-full shrink-0 overflow-visible",
            screenshotPreviewMode && "z-30",
            // Labels from a half-loaded series flash behind the skeleton; keep the row height only.
            showSkeleton && "invisible",
          )}
          style={{ height: axisRowPx }}
          aria-hidden={periodAxisLabels.length === 0 && !activeBottomAxisLabel}
        >
          {holdingsStyle ? (
            <>
              <div ref={holdingsPeriodAxisRowRef} className="absolute inset-0">
                {visiblePeriodAxisLabels.map((lab, i) => {
                  const anchor = resolvePeriodAxisLabelAnchor(lab.leftPx, { isLeftmost: i === 0 });
                  return (
                  <span
                    key={lab.key}
                    className={cn(
                      "absolute bottom-1 inline-block whitespace-nowrap font-['Inter'] text-[11px] font-normal tabular-nums leading-none text-fg-muted sm:text-[12px]",
                      periodAxisLabelMaxWidthClass(anchor),
                      periodAxisLabelTransformClass(anchor),
                    )}
                    style={periodAxisLabelLayoutStyle(
                      lab.leftPx,
                      anchor,
                      screenshotPreviewMode ? containerWidth : 0,
                    )}
                  >
                    {lab.label}
                  </span>
                  );
                })}
              </div>
              <span
                ref={holdingsHoverAxisLabelRef}
                className="absolute bottom-1 max-w-[min(100%,calc(100%-16px))] whitespace-nowrap font-['Inter'] text-[11px] font-medium tabular-nums leading-none text-fg sm:text-[12px]"
                style={{ display: "none" }}
              />
            </>
          ) : activeBottomAxisLabel ? (
            <span
              className={cn(
                "absolute top-1/2 inline-block -translate-y-1/2 whitespace-nowrap font-['Inter'] text-[11px] font-medium tabular-nums leading-none text-fg sm:text-[12px]",
                periodAxisLabelMaxWidthClass(activeBottomAxisAnchor),
                periodAxisLabelTransformClass(activeBottomAxisAnchor),
              )}
              style={periodAxisLabelLayoutStyle(
                activeBottomAxisLabel.leftPx,
                activeBottomAxisAnchor,
                screenshotPreviewMode ? containerWidth : 0,
              )}
            >
              {activeBottomAxisLabel.label}
            </span>
          ) : (
            <>
            {visiblePeriodAxisLabels.map((lab, i) => {
              const isLive1DLabel = lab.key.startsWith("live-1d-");
              const anchor = resolvePeriodAxisLabelAnchor(lab.leftPx, {
                isLeftmost: !isLive1DLabel && i === 0,
              });
              return (
              <span
                key={lab.key}
                className={cn(
                  "absolute top-1/2 inline-block -translate-y-1/2 whitespace-nowrap font-['Inter'] tabular-nums leading-none",
                  cryptoLive1DAxis
                    ? "text-[12px] font-medium text-[#8A8A8A]"
                    : "text-[11px] font-normal text-fg-muted sm:text-[12px]",
                  periodAxisLabelMaxWidthClass(anchor),
                  periodAxisLabelTransformClass(anchor),
                )}
                style={periodAxisLabelLayoutStyle(
                  lab.leftPx,
                  anchor,
                  screenshotPreviewMode ? containerWidth : 0,
                )}
              >
                {lab.label}
              </span>
              );
            })}
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}
