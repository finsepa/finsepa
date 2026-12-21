"use client";

import { resolveFsColor } from "@/lib/theme/resolve-fs-color";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { useRouter } from "next/navigation";
import { ChartScreenshotDownloadModal } from "@/components/chart/chart-screenshot-download-modal";
import { Plus, Download, RefreshCw, X, LineChart } from "@/lib/icons";
import type { ChartScreenshotSnapshot } from "@/lib/chart/chart-screenshot-types";
import type { CanvasRenderingTarget2D } from "fancy-canvas";
import {
  ColorType,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  createChart,
  type IChartApi,
  type IPanePrimitive,
  type IPanePrimitivePaneView,
  type IPrimitivePaneRenderer,
  type ISeriesApi,
  type MouseEventParams,
  type PaneAttachedParameter,
  type UTCTimestamp,
} from "lightweight-charts";

import type { ChartingSeriesPoint } from "@/lib/market/charting-series-types";
import { getStockDetailMetaFromTicker } from "@/lib/market/stock-detail-meta";
import {
  appendChartingTtmPeriod,
  chartingRowPlotTimeSec,
  formatChartingPeriodAxisLabel,
  formatChartingPeriodLabel,
  fundamentalsPeriodAxisShowsLabel,
  parseChartingTtmPoint,
} from "@/lib/market/charting-period-display";
import {
  CHARTING_DEFAULT_METRICS,
  CHARTING_METRIC_IDS,
  CHARTING_METRIC_KIND,
  CHARTING_METRIC_LABEL,
  type ChartingMetricId,
  type ChartingMetricKind,
  buildStandaloneChartPath,
  parseChartingMetricsParam,
  readChartingMetricValue,
  isPriceSeriesChartingMetric,
  PRICE_SERIES_CHARTING_METRIC_IDS,
  type StandaloneChartRoute,
} from "@/lib/market/stock-charting-metrics";
import { StockDrawdownChartPanel } from "@/components/stock/stock-drawdown-chart-modal";
import { useRegisterChartingCompanyRail, useChartingRailPickerAnchors } from "@/components/charting/charting-company-rail-context";
import type { CompanyPickerOpenControls } from "@/components/charting/company-picker";
import {
  ChartingIndividualCompanyTable,
  formatBarChartDataLabel,
  formatChartingTableCell,
} from "@/components/charting/charting-individual-company-table";
import { ChartingSelectedMetricsTable } from "@/components/charting/charting-selected-metrics-table";
import {
  DEFAULT_CHART_TIME_RANGE,
  DEFAULT_CHART_TIME_RANGE_ORDER,
  type ChartTimeRange,
  type ChartType,
} from "@/components/charting/charting-time-range";
import { ChartingDataTableSettingsMenu } from "@/components/charting/charting-data-table-settings-menu";
import { DataFetchTopLoader } from "@/components/layout/data-fetch-top-loader";
import { CompanyRailCard } from "@/components/layout/company-rail";
import { TopbarDropdownPortal } from "@/components/layout/topbar-dropdown-portal";
import { ChartLoadingIndicator } from "@/components/ui/chart-loading-indicator";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { ChartingVisualSwitcher } from "@/components/stock/multichart-visual-switcher";
import { secondaryFillButtonClassName, secondaryOutlineButtonClassName, TabSwitcher, type TabSwitcherOption, whiteSurfaceChipDividerClass, whiteSurfaceChipLabelClass, whiteSurfaceChipRemoveClass, whiteSurfaceChipShellClass } from "@/components/design-system";
import { topbarSquircleIconClass } from "@/components/design-system/topbar-control-classes";
import {
  MOBILE_ELEVATED_CARD_CLASS,
  STOCK_OVERVIEW_SECTION_HEADING_CLASS,
} from "@/components/design-system/card-surface-styles";
import { ChartingMetricPickerMenu } from "@/components/charting/charting-metric-picker-menu";
import { CHART_PLOT_DOTS_PATTERN_CLASS } from "@/components/chart/overview-bottom-axis";
import { cn } from "@/lib/utils";
import {
  fundamentalsBarColorAtIndex,
  fundamentalsBarSolidAtIndex,
} from "@/lib/colors/fundamentals-multi-bar-colors";
import {
  buildChartingPercentYAxisTicks,
  buildFundamentalsYAxisTicks,
  chartingPercentPlotValue,
  chartingFundamentalsSeriesNoReferenceLines,
  chartingFundamentalsLineSeriesOptions,
  CHARTING_LINE_HOVER_HALO_BG,
  CHARTING_LINE_HOVER_HALO_RADIUS_PX,
  CHARTING_LINE_POINT_MARKER_BORDER_PX,
  CHARTING_LINE_POINT_MARKER_DIAMETER_PX,
  computeFundamentalsChartTooltipPlacement,
  formatFundamentalsAxisTickLabel,
  FUNDAMENTALS_CHART_AXIS_LABEL_ROTATE_DEG,
  FUNDAMENTALS_CHART_HOVER_BAND_BG,
  FUNDAMENTALS_CHART_SCALE_MARGIN_BOTTOM_BARS,
  FUNDAMENTALS_CHART_SCALE_MARGIN_BOTTOM_LINE,
  FUNDAMENTALS_CHART_BAR_VALUE_LABEL_HEIGHT_PX,
  fundamentalsChartScaleMarginTop,
  FUNDAMENTALS_CHART_TOOLTIP_CLASS,
  FUNDAMENTALS_CHART_Y_AXIS_PADDING_CLASS,
  FUNDAMENTALS_CHART_Y_AXIS_W_PX,
  HIDE_NATIVE_Y_AXIS_TICK_LABELS,
} from "@/lib/chart/fundamentals-chart-surface";
import {
  FUNDAMENTALS_BAR_VALUE_LABEL_STAGGER_MS,
  fundamentalsBarEnterProgress,
  prefersReducedFundamentalsBarMotion,
  runFundamentalsBarEnterAnimation,
  scaleBarPointsForEnter,
} from "@/lib/chart/fundamentals-bar-enter-animation";
import {
  FundamentalsRoundedBarsPrimitive,
  type FundamentalsRoundedBarItem,
} from "@/lib/chart/fundamentals-rounded-bar-primitive";
import { CHART_BASELINE_COLOR } from "@/lib/chart/dashed-price-line-primitive";

import { fetchChartingFundamentalsSeriesCached } from "@/lib/charting/charting-fundamentals-client-cache";
import {
  ChartingFundamentalsLineChart,
  chartingMetricsShareLineChartKind,
} from "@/components/charting/charting-fundamentals-line-chart";
import {
  DEFAULT_FUNDAMENTALS_CHART_DISPLAY_OPTIONS,
  type FundamentalsChartDisplayOptions,
} from "@/lib/chart/fundamentals-chart-display-options";
import { filterPointsForChartingFundamentalsLineChart } from "@/lib/chart/fundamentals-line-chart-series";
import { chartingFundamentalsLineTimeRange } from "@/lib/chart/fundamentals-line-chart-config";

export type { ChartTimeRange, ChartType } from "@/components/charting/charting-time-range";
export {
  DEFAULT_CHART_TIME_RANGE,
  DEFAULT_CHART_TIME_RANGE_ORDER,
  STANDALONE_CHARTING_TIME_RANGE_ORDER,
} from "@/components/charting/charting-time-range";

/** Y-axis tick labels — match reference (e.g. "30 B", "15 B", "0"). */
function formatChartAxisPrice(p: number): string {
  if (!Number.isFinite(p)) return "";
  const abs = Math.abs(p);
  if (abs >= 1e9) return `${Math.round(p / 1e9)} B`;
  if (abs >= 1e6) return `${Math.round(p / 1e6)} M`;
  if (abs >= 1e3) return `${Math.round(p / 1e3)} K`;
  if (abs < 1e-9) return "0";
  return p.toLocaleString("en-US", { maximumFractionDigits: 2 });
}

/** Figma 8479:70857 — fixed unit dropdown (axis labels). */
export type ChartingUnitScale = "auto" | "billions" | "millions" | "thousands";

function formatAxisForUnit(p: number, unit: ChartingUnitScale): string {
  if (!Number.isFinite(p)) return "";
  if (unit === "auto") return formatChartAxisPrice(p);
  const sign = p < 0 ? "-" : "";
  const abs = Math.abs(p);
  switch (unit) {
    case "billions": {
      const v = abs / 1e9;
      const t = v >= 100 ? Math.round(v).toString() : v.toFixed(2);
      return `${sign}${t} B`;
    }
    case "millions": {
      const v = abs / 1e6;
      const t = v >= 100 ? Math.round(v).toString() : v.toFixed(2);
      return `${sign}${t} M`;
    }
    case "thousands": {
      return `${sign}${Math.round(abs / 1e3)} K`;
    }
    default:
      return formatChartAxisPrice(p);
  }
}

/** Draw shorter metric first, taller last so stacked-from-zero columns remain legible with alpha. */
function barMetricOrder(ids: ChartingMetricId[]): ChartingMetricId[] {
  const rank = (id: ChartingMetricId) => {
    if (id === "net_income") return 0;
    if (id === "revenue") return 1;
    return 2 + CHARTING_METRIC_IDS.indexOf(id);
  };
  return [...ids].sort((a, b) => rank(a) - rank(b));
}

function scaleIdForKind(k: ChartingMetricKind): string {
  switch (k) {
    case "usd":
      return "usd";
    case "shares":
      return "shares";
    case "eps":
      return "eps";
    case "percent":
      return "pct";
    case "multiple":
    case "ratio":
      return "mult";
    default:
      return "usd";
  }
}

function isValuationMetricKind(kind: ChartingMetricKind): boolean {
  return kind === "multiple" || kind === "ratio";
}

function chartingMetricUsesLineSeries(id: ChartingMetricId, chartType: ChartType): boolean {
  if (chartType === "line") return true;
  return isValuationMetricKind(CHARTING_METRIC_KIND[id]);
}

function chartingBarMetrics(selected: ChartingMetricId[], chartType: ChartType): ChartingMetricId[] {
  if (chartType !== "bars") return selected;
  return selected.filter((id) => !isValuationMetricKind(CHARTING_METRIC_KIND[id]));
}

function chartingValuationLineMetrics(selected: ChartingMetricId[], chartType: ChartType): ChartingMetricId[] {
  if (chartType !== "bars") return [];
  return selected.filter((id) => isValuationMetricKind(CHARTING_METRIC_KIND[id]));
}

function chartingHasValuationLineOverlays(chartType: ChartType, selected: ChartingMetricId[]): boolean {
  return chartingValuationLineMetrics(selected, chartType).length > 0;
}

/** Bar metrics first (stack order), then valuation lines when mixed on a bar chart. */
function chartingSeriesRenderOrder(selected: ChartingMetricId[], chartType: ChartType): ChartingMetricId[] {
  if (chartType === "line") return selected;
  return [...chartingBarMetrics(selected, chartType), ...chartingValuationLineMetrics(selected, chartType)];
}

function chartingPlotValueForKind(kind: ChartingMetricKind, raw: number): number {
  if (kind !== "percent") return raw;
  return chartingPercentPlotValue(raw);
}

function chartingPlotBarPointsForKind(
  points: ChartingBarSeriesPoint[],
  kind: ChartingMetricKind,
): ChartingBarSeriesPoint[] {
  if (kind !== "percent") return points;
  return points.map((p) => ({
    ...p,
    value: isTransparentChartingBarPoint(p) ? p.value : chartingPercentPlotValue(p.value),
  }));
}

function chartingPlotLinePointsForKind(
  points: ChartingBarSeriesPoint[],
  kind: ChartingMetricKind,
): { time: UTCTimestamp; value: number }[] {
  return points.map((p) => ({
    time: p.time,
    value: chartingPlotValueForKind(kind, p.value),
  }));
}

type ChartingYAxisConfig = {
  kind: ChartingMetricKind;
  ticks: number[];
};

function priceFormatForKind(kind: ChartingMetricKind) {
  switch (kind) {
    case "eps":
      return { type: "price" as const, precision: 2, minMove: 0.01 };
    case "percent":
      return { type: "percent" as const, precision: 2, minMove: 0.01 };
    case "multiple":
    case "ratio":
      return { type: "price" as const, precision: 2, minMove: 0.01 };
    default:
      return { type: "price" as const, precision: 2, minMove: 0.01 };
  }
}

/** Right-edge value pills (Figma / TradingView-style) for multi-metric line charts. */
type LineEndBadge = {
  id: ChartingMetricId;
  topPx: number;
  text: string;
  color: string;
};

/** Value label centered above a histogram bar. */
type BarValueLabel = {
  key: string;
  metricId: ChartingMetricId;
  leftPx: number;
  topPx: number;
  text: string;
  color: string;
  periodIndex: number;
};

/** Hollow dot on a line series (white fill, series-color stroke). */
type LinePointMarker = {
  key: string;
  leftPx: number;
  topPx: number;
  color: string;
};

type PeriodAxisLabel = {
  key: string;
  leftPx: number;
  axisText: string;
  title: string;
};

const LINE_BADGE_MIN_GAP_PX = 22;

function staggerLineEndBadges(badges: LineEndBadge[], chartHeightPx: number): LineEndBadge[] {
  if (badges.length === 0) return [];
  const maxY = Math.max(LINE_BADGE_MIN_GAP_PX, chartHeightPx - 12);
  const tops = badges.map((b) => Math.min(Math.max(b.topPx, 12), maxY));
  for (let j = 1; j < tops.length; j++) {
    if (tops[j]! - tops[j - 1]! < LINE_BADGE_MIN_GAP_PX) {
      tops[j] = tops[j - 1]! + LINE_BADGE_MIN_GAP_PX;
    }
  }
  for (let j = tops.length - 2; j >= 0; j--) {
    if (tops[j + 1]! - tops[j]! < LINE_BADGE_MIN_GAP_PX) {
      tops[j] = tops[j + 1]! - LINE_BADGE_MIN_GAP_PX;
    }
  }
  for (let j = 0; j < tops.length; j++) {
    tops[j] = Math.min(Math.max(tops[j]!, 12), maxY);
  }
  return badges.map((b, i) => ({ ...b, topPx: tops[i]! }));
}

function computeLineEndBadgeLayout(
  chartType: ChartType,
  seriesByMetric: Map<ChartingMetricId, ISeriesApi<"Line"> | ISeriesApi<"Histogram">>,
  ordered: ChartingSeriesPoint[],
  selected: ChartingMetricId[],
  chartHeightPx: number,
  baseTimeByPeriodEnd: Map<string, number> | null = null,
): LineEndBadge[] {
  if (chartType !== "line" || !ordered.length || !selected.length) return [];
  const raw: LineEndBadge[] = [];
  let colorIdx = 0;
  for (const id of selected) {
    const series = seriesByMetric.get(id);
    if (!series) {
      colorIdx += 1;
      continue;
    }
    const data = baseTimeByPeriodEnd
      ? seriesDataUniformPeriodTimes(ordered, id, baseTimeByPeriodEnd, 0)
      : seriesData(ordered, id, 0);
    if (!data.length) {
      colorIdx += 1;
      continue;
    }
    const last = data[data.length - 1]!;
    const y = series.priceToCoordinate(chartingPlotValueForKind(CHARTING_METRIC_KIND[id], last.value));
    if (y == null || !Number.isFinite(y)) {
      colorIdx += 1;
      continue;
    }
    raw.push({
      id,
      topPx: y,
      text: formatChartingTableCell(CHARTING_METRIC_KIND[id], last.value),
      color: fundamentalsBarSolidAtIndex(colorIdx),
    });
    colorIdx += 1;
  }
  return staggerLineEndBadges(raw, chartHeightPx);
}

function chartingMetricSolidColor(
  id: ChartingMetricId,
  selected: ChartingMetricId[],
  chartType: ChartType,
): string {
  const order = chartingSeriesRenderOrder(selected, chartType);
  const idx = order.indexOf(id);
  return fundamentalsBarSolidAtIndex(idx >= 0 ? idx : 0);
}

function computeLinePointMarkersLayout(
  chart: IChartApi,
  seriesByMetric: Map<ChartingMetricId, ISeriesApi<"Line"> | ISeriesApi<"Histogram">>,
  ordered: ChartingSeriesPoint[],
  metrics: ChartingMetricId[],
  baseTimeByPeriodEnd: Map<string, number> | null,
  colorSelected: ChartingMetricId[],
  chartType: ChartType,
): LinePointMarker[] {
  if (!ordered.length || !metrics.length) return [];
  const ts = chart.timeScale();
  const markers: LinePointMarker[] = [];
  for (const id of metrics) {
    const series = seriesByMetric.get(id);
    if (!series) continue;
    const color = chartingMetricSolidColor(id, colorSelected, chartType);
    const data = baseTimeByPeriodEnd
      ? seriesDataUniformPeriodTimes(ordered, id, baseTimeByPeriodEnd, 0)
      : seriesData(ordered, id, 0);
    const kind = CHARTING_METRIC_KIND[id];
    for (const pt of data) {
      const x = ts.timeToCoordinate(pt.time);
      const y = series.priceToCoordinate(chartingPlotValueForKind(kind, pt.value));
      if (x == null || y == null || !Number.isFinite(x) || !Number.isFinite(y)) continue;
      markers.push({
        key: `${id}-${pt.time}`,
        leftPx: x,
        topPx: y,
        color,
      });
    }
  }
  return markers;
}

function computePeriodAxisLabelsLayout(
  chart: IChartApi,
  ordered: ChartingSeriesPoint[],
  periodMode: "annual" | "quarterly",
  chartType: ChartType,
  selected: ChartingMetricId[],
  barBaseTimeByPeriodEnd: Map<string, number> | null,
  stockFullWidthFixedBars: boolean,
): PeriodAxisLabel[] {
  if (!ordered.length) return [];
  const ts = chart.timeScale();
  const seriesOrder = chartType === "bars" ? barMetricOrder(chartingBarMetrics(selected, chartType)) : selected;
  const labels: PeriodAxisLabel[] = [];

  for (let i = 0; i < ordered.length; i++) {
    const row = ordered[i]!;
    let x: number | null = null;
    if (barBaseTimeByPeriodEnd) {
      x = chartingPeriodCenterXPx(
        chart,
        i,
        ordered,
        seriesOrder,
        barBaseTimeByPeriodEnd,
        stockFullWidthFixedBars,
      );
    } else {
      const timeSec = chartingRowPlotTimeSec(ordered, i);
      if (timeSec != null) {
        const coord = ts.timeToCoordinate(timeSec as UTCTimestamp);
        if (coord != null && Number.isFinite(coord)) x = coord;
      }
    }
    if (x == null) continue;
    labels.push({
      key: row.periodEnd,
      leftPx: x,
      axisText: formatChartingPeriodAxisLabel(row.periodEnd, periodMode),
      title: formatChartingPeriodLabel(row.periodEnd, periodMode),
    });
  }
  return labels;
}

function computeBarValueLabelsLayout(
  chart: IChartApi,
  seriesByMetric: Map<ChartingMetricId, ISeriesApi<"Line"> | ISeriesApi<"Histogram">>,
  ordered: ChartingSeriesPoint[],
  selected: ChartingMetricId[],
  barBaseTimeByPeriodEnd: Map<string, number> | null,
  stockFullWidthFixedBars: boolean,
): BarValueLabel[] {
  if (!ordered.length || !selected.length) return [];
  const seriesOrder = barMetricOrder(chartingBarMetrics(selected, "bars"));
  const ts = chart.timeScale();
  const labels: BarValueLabel[] = [];

  for (let ci = 0; ci < seriesOrder.length; ci++) {
    const id = seriesOrder[ci]!;
    const series = seriesByMetric.get(id);
    if (!series) continue;
    const kind = CHARTING_METRIC_KIND[id];
    const shiftSec =
      selected.length > 1 ? groupedBarShiftSeconds(id, seriesOrder, stockFullWidthFixedBars) : 0;

    for (let periodIndex = 0; periodIndex < ordered.length; periodIndex++) {
      const row = ordered[periodIndex]!;
      const v = rowValue(row, id);
      if (v == null || !Number.isFinite(v) || v === 0) continue;

      let timeSec: number | null = null;
      if (barBaseTimeByPeriodEnd) {
        const base = barBaseTimeByPeriodEnd.get(row.periodEnd);
        if (base != null) timeSec = base + shiftSec;
      } else {
        const baseSec = chartingRowPlotTimeSec(ordered, periodIndex);
        if (baseSec != null) timeSec = baseSec + shiftSec;
      }
      if (timeSec == null) continue;

      const x = ts.timeToCoordinate(timeSec as UTCTimestamp);
      const plotV = chartingPlotValueForKind(kind, v);
      const yVal = series.priceToCoordinate(plotV);
      const yZero = series.priceToCoordinate(0);
      if (x == null || yVal == null || yZero == null || !Number.isFinite(x) || !Number.isFinite(yVal)) continue;

      const barTop = v >= 0 ? yVal : yZero;
      const labelAnchorMin =
        FUNDAMENTALS_CHART_BAR_VALUE_LABEL_HEIGHT_PX + 4;
      labels.push({
        key: `${id}-${row.periodEnd}`,
        metricId: id,
        leftPx: x,
        topPx: Math.max(labelAnchorMin, barTop - 4),
        text: formatBarChartDataLabel(id, v),
        color: fundamentalsBarSolidAtIndex(ci),
        periodIndex,
      });
    }
  }

  return labels;
}

function computeLineValueLabelsLayout(
  chart: IChartApi,
  seriesByMetric: Map<ChartingMetricId, ISeriesApi<"Line"> | ISeriesApi<"Histogram">>,
  ordered: ChartingSeriesPoint[],
  metrics: ChartingMetricId[],
  baseTimeByPeriodEnd: Map<string, number> | null,
  colorSelected: ChartingMetricId[],
  chartType: ChartType,
): BarValueLabel[] {
  if (!ordered.length || !metrics.length) return [];
  const ts = chart.timeScale();
  const labels: BarValueLabel[] = [];
  const labelAnchorMin = FUNDAMENTALS_CHART_BAR_VALUE_LABEL_HEIGHT_PX + 4;
  const dotClearance = CHARTING_LINE_POINT_MARKER_DIAMETER_PX / 2 + 4;

  for (const id of metrics) {
    const series = seriesByMetric.get(id);
    if (!series) continue;
    const kind = CHARTING_METRIC_KIND[id];
    const data = baseTimeByPeriodEnd
      ? seriesDataUniformPeriodTimes(ordered, id, baseTimeByPeriodEnd, 0)
      : seriesData(ordered, id, 0);

    for (const pt of data) {
      if (pt.value === 0) continue;
      const x = ts.timeToCoordinate(pt.time);
      const plotV = chartingPlotValueForKind(kind, pt.value);
      const y = series.priceToCoordinate(plotV);
      if (x == null || y == null || !Number.isFinite(x) || !Number.isFinite(y)) continue;

      labels.push({
        key: `${id}-${pt.time}`,
        metricId: id,
        leftPx: x,
        topPx: Math.max(labelAnchorMin, y - dotClearance),
        text: formatBarChartDataLabel(id, pt.value),
        color: chartingMetricSolidColor(id, colorSelected, chartType),
        periodIndex: pt.periodIndex ?? 0,
      });
    }
  }

  return labels;
}

/** Left-to-right reveal clip — matches Metrics / Multichart line enter animation. */
function applyChartingLineRevealClip(el: HTMLElement | null, progress: number): void {
  if (!el) return;
  if (progress >= 1) {
    el.style.clipPath = "";
    return;
  }
  const rightInset = (1 - progress) * 100;
  el.style.clipPath = `inset(0 ${rightInset}% 0 0)`;
}

/** Map Y-axis tick values to pane Y coordinates so the $0 grid line matches bar bases. */
function computeYGridTickTopsPx(
  series: ISeriesApi<"Line"> | ISeriesApi<"Histogram"> | undefined,
  ticks: readonly number[],
): number[] | null {
  if (!series || ticks.length === 0) return null;
  const tops: number[] = [];
  for (const tick of ticks) {
    const y = series.priceToCoordinate(tick);
    if (y == null || !Number.isFinite(y)) return null;
    tops.push(y);
  }
  return tops;
}

/** Hover column top/bottom — align with top Y tick ($500B) and $0 baseline grid lines. */
function chartingHoverBandVerticalRangePx(
  series: ISeriesApi<"Line"> | ISeriesApi<"Histogram"> | undefined,
  ticks: readonly number[] | undefined,
): { y0: number; y1: number } | null {
  if (!series || !ticks?.length) return null;
  const yTop = series.priceToCoordinate(ticks[0]!);
  const yBottom = series.priceToCoordinate(0);
  if (yTop == null || yBottom == null || !Number.isFinite(yTop) || !Number.isFinite(yBottom)) {
    return null;
  }
  return { y0: yTop, y1: yBottom };
}

const TIME_RANGE_LABELS: Record<ChartTimeRange, string> = {
  "1Y": "1Y",
  "2Y": "2Y",
  "3Y": "3Y",
  "5Y": "5Y",
  "10Y": "10Y",
  all: "All",
};

const RANGE_PERIODS: Record<ChartTimeRange, { annual: number; quarterly: number }> = {
  "1Y": { annual: 1, quarterly: 4 },
  "2Y": { annual: 2, quarterly: 8 },
  "3Y": { annual: 3, quarterly: 12 },
  "5Y": { annual: 5, quarterly: 20 },
  "10Y": { annual: 10, quarterly: 40 },
  all: { annual: Number.POSITIVE_INFINITY, quarterly: Number.POSITIVE_INFINITY },
};

export function applyTimeRange(
  points: ChartingSeriesPoint[],
  periodMode: "annual" | "quarterly",
  range: ChartTimeRange,
): ChartingSeriesPoint[] {
  if (range === "all" || points.length === 0) return points;
  const max = RANGE_PERIODS[range][periodMode];
  if (!Number.isFinite(max)) return points;
  return points.slice(-max);
}

function rowValue(row: ChartingSeriesPoint, id: ChartingMetricId): number | null {
  return readChartingMetricValue(row, id);
}

const CHARTING_BAR_TRANSPARENT = "rgba(0,0,0,0)";
/** Non-hovered period bars while a column is hovered (Multicharts-style focus). */
const CHARTING_BAR_HOVER_DIM_OPACITY = 0.6;

type ChartingBarSeriesPoint = {
  time: UTCTimestamp;
  value: number;
  color?: string;
  periodIndex: number;
};

function isTransparentChartingBarPoint(p: ChartingBarSeriesPoint): boolean {
  return p.value === 0 && p.color === CHARTING_BAR_TRANSPARENT;
}

function chartingBarPointFillColor(
  colorIdx: number,
  periodIndex: number,
  hoveredPeriodIndex: number | null,
): string {
  if (hoveredPeriodIndex == null || periodIndex === hoveredPeriodIndex) {
    return fundamentalsBarSolidAtIndex(colorIdx);
  }
  return fundamentalsBarColorAtIndex(colorIdx, CHARTING_BAR_HOVER_DIM_OPACITY);
}

function chartingBarPointsToHistogramData(
  points: ChartingBarSeriesPoint[],
  colorIdx: number,
  hoveredPeriodIndex: number | null,
  useNativeHistogramBarColors: boolean,
) {
  return points.map((p) => ({
    time: p.time,
    value: p.value,
    color:
      useNativeHistogramBarColors && !isTransparentChartingBarPoint(p)
        ? chartingBarPointFillColor(colorIdx, p.periodIndex, hoveredPeriodIndex)
        : CHARTING_BAR_TRANSPARENT,
  }));
}

function chartingHistogramBarWidthPx(chart: IChartApi, denseQuarterly = false): number {
  const barSpacing = chart.timeScale().options().barSpacing;
  if (denseQuarterly) {
    return Math.max(5, Math.floor(barSpacing * 0.84));
  }
  return Math.max(1, Math.round(barSpacing) - (barSpacing > 4 ? 1 : 0));
}

const CHARTING_GROUPED_BAR_GAP_PX = 3;

/** Grouped bars: width from center spacing so a visible gutter remains between columns. */
function chartingGroupedHistogramBarWidthPx(
  chart: IChartApi,
  ordered: ChartingSeriesPoint[],
  seriesOrder: ChartingMetricId[],
  barBaseTimeByPeriodEnd: Map<string, number> | null,
  stockFullWidthFixedBars: boolean,
  denseQuarterly = false,
): number {
  const soloWidth = chartingHistogramBarWidthPx(chart, denseQuarterly);
  if (!barBaseTimeByPeriodEnd || seriesOrder.length <= 1) return soloWidth;

  const ts = chart.timeScale();
  let minNeighborDist = Infinity;

  for (const row of ordered) {
    const base = barBaseTimeByPeriodEnd.get(row.periodEnd);
    if (base == null) continue;
    const xs: number[] = [];
    for (const id of seriesOrder) {
      const v = rowValue(row, id);
      if (v == null || !Number.isFinite(v)) continue;
      const coord = ts.timeToCoordinate(
        (base + groupedBarShiftSeconds(id, seriesOrder, stockFullWidthFixedBars)) as UTCTimestamp,
      );
      if (coord != null && Number.isFinite(coord)) xs.push(coord);
    }
    if (xs.length < 2) continue;
    xs.sort((a, b) => a - b);
    for (let i = 1; i < xs.length; i++) {
      const d = xs[i]! - xs[i - 1]!;
      if (d > 0) minNeighborDist = Math.min(minNeighborDist, d);
    }
  }

  if (!Number.isFinite(minNeighborDist)) return soloWidth;
  return Math.max(4, Math.floor(minNeighborDist - CHARTING_GROUPED_BAR_GAP_PX));
}

function computeRoundedBarDrawLayout(
  chart: IChartApi,
  seriesByMetric: Map<ChartingMetricId, ISeriesApi<"Line"> | ISeriesApi<"Histogram">>,
  displayedByMetric: Map<ChartingMetricId, ChartingBarSeriesPoint[]>,
  colorIdxByMetric: Map<ChartingMetricId, number>,
  hoveredPeriodIndex: number | null,
): FundamentalsRoundedBarItem[] {
  const ts = chart.timeScale();
  const items: FundamentalsRoundedBarItem[] = [];

  for (const [metricId, points] of displayedByMetric) {
    const series = seriesByMetric.get(metricId);
    if (!series) continue;
    const colorIdx = colorIdxByMetric.get(metricId) ?? 0;

    for (const p of points) {
      if (isTransparentChartingBarPoint(p)) continue;
      const x = ts.timeToCoordinate(p.time);
      const yVal = series.priceToCoordinate(p.value);
      const yZero = series.priceToCoordinate(0);
      if (
        x == null ||
        yVal == null ||
        yZero == null ||
        !Number.isFinite(x) ||
        !Number.isFinite(yVal) ||
        !Number.isFinite(yZero)
      ) {
        continue;
      }

      const top = Math.min(yVal, yZero);
      const bottom = Math.max(yVal, yZero);
      if (bottom - top <= 0) continue;

      items.push({
        centerX: x,
        top,
        bottom,
        color: chartingBarPointFillColor(colorIdx, p.periodIndex, hoveredPeriodIndex),
      });
    }
  }

  return items;
}

function seriesData(
  points: ChartingSeriesPoint[],
  id: ChartingMetricId,
  shiftSeconds = 0,
): ChartingBarSeriesPoint[] {
  const out: ChartingBarSeriesPoint[] = [];
  for (let i = 0; i < points.length; i++) {
    const row = points[i]!;
    const v = rowValue(row, id);
    if (v == null || !Number.isFinite(v)) continue;
    const t = chartingRowPlotTimeSec(points, i);
    if (t == null) continue;
    out.push({
      time: (t + shiftSeconds) as UTCTimestamp,
      value: v,
      periodIndex: i,
    });
  }
  return out;
}

function seriesDataBarsWithGapSlots(
  points: ChartingSeriesPoint[],
  id: ChartingMetricId,
  baseTimeByPeriodEnd: Map<string, number>,
  shiftSeconds = 0,
): ChartingBarSeriesPoint[] {
  const out: ChartingBarSeriesPoint[] = [];
  for (let i = 0; i < points.length; i++) {
    const row = points[i]!;
    const v = rowValue(row, id);
    if (v == null || !Number.isFinite(v)) continue;
    const base = baseTimeByPeriodEnd.get(row.periodEnd);
    if (base == null) continue;
    const barTime = (base + shiftSeconds) as UTCTimestamp;
    out.push({
      time: barTime,
      value: v,
      periodIndex: i,
    });
    out.push({
      time: (barTime + BAR_GAP_SLOT_SEC) as UTCTimestamp,
      value: 0,
      color: CHARTING_BAR_TRANSPARENT,
      periodIndex: -1,
    });
  }
  return out;
}

const CHARTING_STOCK_INTER_GROUP_GAP_SLOTS = 3;

function chartingIsDenseQuarterlyStockBars(
  stockFullWidthFixedBars: boolean,
  periodMode: "annual" | "quarterly",
  timeRange: ChartTimeRange,
  periodCount: number,
): boolean {
  return (
    stockFullWidthFixedBars &&
    periodMode === "quarterly" &&
    (timeRange === "10Y" || periodCount >= 36)
  );
}

function chartingStockInterGroupGapSlots(
  stockFullWidthFixedBars: boolean,
  periodMode: "annual" | "quarterly",
  timeRange: ChartTimeRange,
  periodCount: number,
): number {
  if (!stockFullWidthFixedBars) return CHARTING_STOCK_INTER_GROUP_GAP_SLOTS;
  if (periodMode !== "quarterly") return CHARTING_STOCK_INTER_GROUP_GAP_SLOTS;
  if (timeRange === "10Y" || periodCount >= 36) return 1;
  if (timeRange === "5Y" || periodCount >= 18) return 2;
  return CHARTING_STOCK_INTER_GROUP_GAP_SLOTS;
}

function chartingPeriodBarTimesSec(
  base: number,
  row: ChartingSeriesPoint,
  ids: ChartingMetricId[],
  stockFullWidthFixedBars: boolean,
): number[] {
  const times: number[] = [];
  for (const metricId of ids) {
    const v = rowValue(row, metricId);
    if (v == null || !Number.isFinite(v)) continue;
    times.push(base + groupedBarShiftSeconds(metricId, ids, stockFullWidthFixedBars));
  }
  return times;
}

/** Stock tab: transparent gap slots between period groups only (side inset comes from layout). */
function seriesDataBarsStockFullWidth(
  points: ChartingSeriesPoint[],
  id: ChartingMetricId,
  baseTimeByPeriodEnd: Map<string, number>,
  shiftSeconds: number,
  seriesOrder: ChartingMetricId[],
  interGroupGapSlots = CHARTING_STOCK_INTER_GROUP_GAP_SLOTS,
): ChartingBarSeriesPoint[] {
  const out: ChartingBarSeriesPoint[] = [];

  for (let i = 0; i < points.length; i++) {
    const row = points[i]!;
    const v = rowValue(row, id);
    const base = baseTimeByPeriodEnd.get(row.periodEnd);
    if (base == null) continue;
    if (v != null && Number.isFinite(v)) {
      out.push({
        time: (base + shiftSeconds) as UTCTimestamp,
        value: v,
        periodIndex: i,
      });
    }
    if (i >= points.length - 1) continue;
    const next = points[i + 1]!;
    const baseNext = baseTimeByPeriodEnd.get(next.periodEnd);
    if (baseNext == null) continue;

    const curTimes = chartingPeriodBarTimesSec(base, row, seriesOrder, true);
    const nextTimes = chartingPeriodBarTimesSec(baseNext, next, seriesOrder, true);
    if (!curTimes.length || !nextTimes.length) continue;

    const groupEnd = Math.max(...curTimes);
    const nextGroupStart = Math.min(...nextTimes);
    if (!Number.isFinite(groupEnd) || !Number.isFinite(nextGroupStart) || nextGroupStart <= groupEnd) {
      continue;
    }
    const span = nextGroupStart - groupEnd;
    for (let g = 0; g < interGroupGapSlots; g++) {
      out.push({
        time: (groupEnd + ((g + 1) / (interGroupGapSlots + 1)) * span) as UTCTimestamp,
        value: 0,
        color: CHARTING_BAR_TRANSPARENT,
        periodIndex: -1,
      });
    }
  }

  return out;
}

/** Period column anchor in time — grouped bar shifts are symmetric around `base`. */
function chartingPeriodCenterTimeSec(
  periodIndex: number,
  ordered: ChartingSeriesPoint[],
  seriesOrder: ChartingMetricId[],
  baseTimeByPeriodEnd: Map<string, number>,
): number | null {
  const row = ordered[periodIndex];
  if (!row) return null;
  const base = baseTimeByPeriodEnd.get(row.periodEnd);
  if (base == null) return null;
  return base;
}

/** Logical index at the center of a period column (average for grouped bars). */
function chartingPeriodCenterLogicalIndex(
  chart: IChartApi,
  periodIndex: number,
  ordered: ChartingSeriesPoint[],
  seriesOrder: ChartingMetricId[],
  baseTimeByPeriodEnd: Map<string, number>,
  stockFullWidthFixedBars: boolean,
): number | null {
  const row = ordered[periodIndex];
  if (!row) return null;
  const base = baseTimeByPeriodEnd.get(row.periodEnd);
  if (base == null) return null;
  const ts = chart.timeScale();
  const indices: number[] = [];
  for (const id of seriesOrder) {
    const v = rowValue(row, id);
    if (v == null || !Number.isFinite(v)) continue;
    const idx = ts.timeToIndex(
      (base + groupedBarShiftSeconds(id, seriesOrder, stockFullWidthFixedBars)) as UTCTimestamp,
      false,
    );
    if (idx != null && Number.isFinite(idx)) indices.push(idx);
  }
  if (indices.length === 0) {
    const idx = ts.timeToIndex(base as UTCTimestamp, false);
    return idx != null && Number.isFinite(idx) ? idx : null;
  }
  return indices.reduce((sum, idx) => sum + idx, 0) / indices.length;
}

/** Pixel center of a period column — average of visible grouped bar x coords. */
function chartingPeriodCenterXPx(
  chart: IChartApi,
  periodIndex: number,
  ordered: ChartingSeriesPoint[],
  seriesOrder: ChartingMetricId[],
  baseTimeByPeriodEnd: Map<string, number>,
  stockFullWidthFixedBars: boolean,
): number | null {
  const row = ordered[periodIndex];
  if (!row) return null;
  const base = baseTimeByPeriodEnd.get(row.periodEnd);
  if (base == null) return null;
  const ts = chart.timeScale();
  const xs: number[] = [];
  for (const id of seriesOrder) {
    const v = rowValue(row, id);
    if (v == null || !Number.isFinite(v)) continue;
    const coord = ts.timeToCoordinate(
      (base + groupedBarShiftSeconds(id, seriesOrder, stockFullWidthFixedBars)) as UTCTimestamp,
    );
    if (coord != null && Number.isFinite(coord)) xs.push(coord);
  }
  if (xs.length === 0) {
    const centerTime = chartingPeriodCenterTimeSec(periodIndex, ordered, seriesOrder, baseTimeByPeriodEnd);
    if (centerTime == null) return null;
    const fallback = ts.timeToCoordinate(centerTime as UTCTimestamp);
    return fallback != null && Number.isFinite(fallback) ? fallback : null;
  }
  return xs.reduce((sum, x) => sum + x, 0) / xs.length;
}

/** Extra px beyond bar half-width on non–full-width bar layouts. */
const CHARTING_HOVER_BAND_EXTRA_PX = 10;

/** Equal-width period columns that tile between adjacent year centers (Multicharts parity). */
function chartingPeriodColumnBoundsPx(
  chart: IChartApi,
  periodIndex: number,
  ordered: ChartingSeriesPoint[],
  seriesOrder: ChartingMetricId[],
  baseTimeByPeriodEnd: Map<string, number>,
  stockFullWidthFixedBars: boolean,
): { x0: number; x1: number } | null {
  const ts = chart.timeScale();
  const centerXs: number[] = [];

  for (let i = 0; i < ordered.length; i++) {
    const centerX = chartingPeriodCenterXPx(
      chart,
      i,
      ordered,
      seriesOrder,
      baseTimeByPeriodEnd,
      stockFullWidthFixedBars,
    );
    if (centerX == null) continue;
    centerXs.push(centerX);
  }

  if (centerXs.length === 0 || periodIndex < 0 || periodIndex >= centerXs.length) return null;

  const n = centerXs.length;
  const centerX = centerXs[periodIndex]!;
  const plotW = ts.width();
  const spacing =
    n > 1
      ? (centerXs[n - 1]! - centerXs[0]!) / (n - 1)
      : chartingEqualPeriodColumnHalfPx(plotW > 0 ? plotW : 1, 1) * 2;

  if (periodIndex === 0) {
    return {
      x0: centerX - spacing / 2,
      x1: n > 1 ? (centerX + centerXs[1]!) / 2 : centerX + spacing / 2,
    };
  }
  if (periodIndex === n - 1) {
    return {
      x0: (centerXs[periodIndex - 1]! + centerX) / 2,
      x1: centerX + spacing / 2,
    };
  }
  return {
    x0: (centerXs[periodIndex - 1]! + centerX) / 2,
    x1: (centerX + centerXs[periodIndex + 1]!) / 2,
  };
}

/** Hover band: bar span, or full period column (stock tab — matches year label width). */
function chartingPeriodBarHighlightRange(
  chart: IChartApi,
  periodIndex: number,
  ordered: ChartingSeriesPoint[],
  seriesOrder: ChartingMetricId[],
  baseTimeByPeriodEnd: Map<string, number>,
  stockFullWidthFixedBars: boolean,
  spanMode: "bars" | "periodColumn" = "bars",
): { x0: number; x1: number } | null {
  const ts = chart.timeScale();
  const half = ts.options().barSpacing / 2;
  const row = ordered[periodIndex];
  if (!row) return null;
  const base = baseTimeByPeriodEnd.get(row.periodEnd);
  if (base == null) return null;

  const xs: number[] = [];
  for (const id of seriesOrder) {
    const v = rowValue(row, id);
    if (v == null || !Number.isFinite(v)) continue;
    const coord = ts.timeToCoordinate(
      (base + groupedBarShiftSeconds(id, seriesOrder, stockFullWidthFixedBars)) as UTCTimestamp,
    );
    if (coord != null && Number.isFinite(coord)) xs.push(coord);
  }

  let x0: number;
  let x1: number;
  if (xs.length === 0) {
    const centerTime = chartingPeriodCenterTimeSec(periodIndex, ordered, seriesOrder, baseTimeByPeriodEnd);
    if (centerTime == null) return null;
    const center = ts.timeToCoordinate(centerTime as UTCTimestamp);
    if (center == null || !Number.isFinite(center)) return null;
    x0 = center - half;
    x1 = center + half;
  } else {
    const min = Math.min(...xs);
    const max = Math.max(...xs);
    x0 = min - half;
    x1 = max + half;
  }

  if (spanMode === "periodColumn") {
    if (stockFullWidthFixedBars && ordered.length === 1) {
      const centerX = chartingPeriodCenterXPx(
        chart,
        periodIndex,
        ordered,
        seriesOrder,
        baseTimeByPeriodEnd,
        stockFullWidthFixedBars,
      );
      if (centerX == null) return null;
      const barX0 = xs.length > 0 ? Math.min(...xs) - half : centerX - half;
      const barX1 = xs.length > 0 ? Math.max(...xs) + half : centerX + half;
      const hoverExtra = Math.max(20, (barX1 - barX0) * 0.14);
      return { x0: barX0 - hoverExtra, x1: barX1 + hoverExtra };
    }
    return (
      chartingPeriodColumnBoundsPx(
        chart,
        periodIndex,
        ordered,
        seriesOrder,
        baseTimeByPeriodEnd,
        stockFullWidthFixedBars,
      ) ?? { x0, x1 }
    );
  }

  return { x0: x0 - CHARTING_HOVER_BAND_EXTRA_PX, x1: x1 + CHARTING_HOVER_BAND_EXTRA_PX };
}

function pickChartingPeriodAtX(
  chart: IChartApi,
  cx: number,
  ordered: ChartingSeriesPoint[],
  seriesOrder: ChartingMetricId[],
  baseTimeByPeriodEnd: Map<string, number>,
  stockFullWidthFixedBars: boolean,
): { row: ChartingSeriesPoint; index: number } | null {
  let bestIdx = -1;
  let bestDist = Infinity;
  for (let i = 0; i < ordered.length; i++) {
    const coord = chartingPeriodCenterXPx(
      chart,
      i,
      ordered,
      seriesOrder,
      baseTimeByPeriodEnd,
      stockFullWidthFixedBars,
    );
    if (coord == null) continue;
    const d = Math.abs(coord - cx);
    if (d < bestDist) {
      bestDist = d;
      bestIdx = i;
    }
  }
  if (bestIdx < 0) return null;
  const band = chartingPeriodBarHighlightRange(
    chart,
    bestIdx,
    ordered,
    seriesOrder,
    baseTimeByPeriodEnd,
    stockFullWidthFixedBars,
    "periodColumn",
  );
  const threshold = band ? Math.max(20, (band.x1 - band.x0) / 2) : 120;
  if (bestDist > threshold) return null;
  return { row: ordered[bestIdx]!, index: bestIdx };
}

function chartingLinePeriodTimeSec(
  row: ChartingSeriesPoint,
  ordered: ChartingSeriesPoint[],
): number | null {
  const index = ordered.findIndex((r) => r.periodEnd === row.periodEnd);
  if (index >= 0) return chartingRowPlotTimeSec(ordered, index);
  const ms = Date.parse(row.periodEnd.includes("T") ? row.periodEnd : `${row.periodEnd}T12:00:00.000Z`);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}

function chartingLinePeriodXCoords(
  chart: IChartApi,
  ordered: ChartingSeriesPoint[],
): Array<{ index: number; x: number }> {
  const ts = chart.timeScale();
  const coords: Array<{ index: number; x: number }> = [];
  for (let i = 0; i < ordered.length; i++) {
    const timeSec = chartingRowPlotTimeSec(ordered, i);
    if (timeSec == null) continue;
    const x = ts.timeToCoordinate(timeSec as UTCTimestamp);
    if (x == null || !Number.isFinite(x)) continue;
    coords.push({ index: i, x });
  }
  return coords;
}

/** Snap line hover to the nearest period dot (x), not free movement along segments. */
function pickChartingLinePeriodAtX(
  chart: IChartApi,
  cx: number,
  ordered: ChartingSeriesPoint[],
): { row: ChartingSeriesPoint; index: number; snapX: number } | null {
  const coords = chartingLinePeriodXCoords(chart, ordered);
  if (!coords.length) return null;

  let best = coords[0]!;
  let bestDist = Math.abs(best.x - cx);
  for (let k = 1; k < coords.length; k++) {
    const c = coords[k]!;
    const d = Math.abs(c.x - cx);
    if (d < bestDist) {
      bestDist = d;
      best = c;
    }
  }

  const idxInCoords = coords.findIndex((c) => c.index === best.index);
  let halfSpan = 48;
  if (idxInCoords > 0) {
    const prevX = coords[idxInCoords - 1]!.x;
    halfSpan = Math.min(halfSpan, Math.abs(best.x - prevX) / 2);
  }
  if (idxInCoords < coords.length - 1) {
    const nextX = coords[idxInCoords + 1]!.x;
    halfSpan = Math.min(halfSpan, Math.abs(nextX - best.x) / 2);
  }
  const threshold = Math.max(12, halfSpan * 0.55);
  if (bestDist > threshold) return null;

  return { row: ordered[best.index]!, index: best.index, snapX: best.x };
}

function chartingLineHoverDotAtPeriod(
  row: ChartingSeriesPoint,
  seriesOrder: ChartingMetricId[],
  seriesByMetric: Map<ChartingMetricId, ISeriesApi<"Line"> | ISeriesApi<"Histogram">>,
  snapX: number,
  pointerY: number,
): { leftPx: number; topPx: number } | null {
  let bestTop: number | null = null;
  let bestDist = Infinity;
  for (const id of seriesOrder) {
    const series = seriesByMetric.get(id);
    if (!series) continue;
    const v = rowValue(row, id);
    if (v == null || !Number.isFinite(v)) continue;
    const plotV = chartingPlotValueForKind(CHARTING_METRIC_KIND[id], v);
    const y = series.priceToCoordinate(plotV);
    if (y == null || !Number.isFinite(y)) continue;
    const d = Math.abs(y - pointerY);
    if (d < bestDist) {
      bestDist = d;
      bestTop = y;
    }
  }
  if (bestTop == null) return null;
  return { leftPx: snapX, topPx: bestTop };
}

type Props = {
  ticker: string;
  metricParam: string | null;
  initialAnnualPoints?: ChartingSeriesPoint[];
  initialQuarterlyPoints?: ChartingSeriesPoint[];
  initialTtmPoint?: ChartingSeriesPoint | null;
  /** Optional allowlist (e.g. derived from Key Stats availability). */
  allowedMetricIds?: readonly ChartingMetricId[];
  /** Figma 8479:70857 — unit dropdown, export/refresh; chart is always single `ticker`. */
  toolbarLayout?: "default" | "figma70857";
  /** Full-page Charting only: company chip row (after metric chips and + Add Metric). */
  fullPageCompanyChipSlot?: ReactNode;
  /** Full-page Charting only: + Add Company (shown when ≥1 metric selected). */
  fullPageCompanyAddSlot?: ReactNode;
  /** Full-page Charting: imperative open for company rail + button. */
  companyPickerControlsRef?: RefObject<CompanyPickerOpenControls | null>;
  /** Asset-page tab: remove/add metrics in the chart legend instead of the toolbar. */
  metricControlsPlacement?: "toolbar" | "legend";
  /** Asset Charting tab: legend chips show metric name only (Data table keeps ticker). */
  omitTickerInLegend?: boolean;
  pathRoute?: StandaloneChartRoute;
  workspaceTitle?: string;
  /** Defaults to {@link DEFAULT_CHART_TIME_RANGE_ORDER}; standalone `/charting` passes {@link STANDALONE_CHARTING_TIME_RANGE_ORDER}. */
  timeRangeOrder?: ChartTimeRange[];
  /**
   * Stock tab only: uniform period spacing + layout that stretches barSpacing to the plot width
   * (32px side gutters) on resize.
   */
  histogramLayout?: "default" | "stockFullWidthFixedBars";
  /** Grow histogram bars from $0 on appear (stock Charting tab / Key Stats metrics). */
  animateBarsOnAppear?: boolean;
  /** Stock Charting tab: show download button that opens the screenshot builder modal. */
  enableScreenshotDownload?: boolean;
  /** Stock Charting tab: title, controls, chart and legend in one elevated card; data table below it. */
  chartCard?: boolean;
  /** Read-only chart preview inside the download modal — hides controls and editing UI. */
  screenshotPreviewMode?: boolean;
  previewLockedState?: {
    periodMode: "annual" | "quarterly";
    timeRange: ChartTimeRange;
    chartType: ChartType;
    selectedMetrics: ChartingMetricId[];
  };
  /** Fixed chart block height for screenshot export frame (plot + x-axis). */
  screenshotChartBlockHeightPx?: number;
  /** Stock tab: company name/logo for the screenshot export header. */
  assetDisplayName?: string | null;
  assetLogoUrl?: string | null;
  /** Screenshot builder: bar values, y-axis, and metric legend visibility. */
  screenshotDisplayOptions?: {
    showValues: boolean;
    showVerticalLegend: boolean;
    showHorizontalLegend: boolean;
  };
  /**
   * Stock tab keep-alive: only the visible Charting tab should own the company rail.
   * Defaults to true (standalone `/charting` / first paint).
   */
  isActive?: boolean;
  /**
   * Notify parent when legend / picker changes selection (Financials checkboxes stay in sync).
   * Does not make selection fully controlled — parent should update `metricParam` to match.
   */
  onSelectedMetricsChange?: (next: ChartingMetricId[]) => void;
  /** Hide + Add Metric (e.g. Financials table checkboxes own selection). */
  hideMetricPicker?: boolean;
  /** Hide the fundamentals data table under the chart (Financials already has its statement table). */
  hideDataTable?: boolean;
  /** Hide legend chips under the plot (Financials uses {@link showSelectedMetricsTable} instead). */
  hideLegendChips?: boolean;
  /** Metrics-as-rows table with settings + remove after each name (Financials embed). */
  showSelectedMetricsTable?: boolean;
  /**
   * Financials embed: parent owns Annual/Quarterly + range range (shared with the statement table).
   * Hides those toggles in the chart toolbar; keeps chart type + download.
   */
  hidePeriodTimeRangeControls?: boolean;
  /** Hide the entire chart header toolbar (Financials puts controls on one shared row). */
  hideToolbar?: boolean;
  /** When set, chart period follows the parent (Financials toolbar). */
  controlledPeriodMode?: "annual" | "quarterly";
  /** When set, chart time range follows the parent (Financials toolbar). */
  controlledTimeRange?: ChartTimeRange;
  /** When set, chart type follows the parent (Financials toolbar). */
  controlledChartType?: ChartType;
  /** Imperative download trigger for an external toolbar button. */
  chartDownloadRef?: RefObject<{ openDownload: () => void } | null>;
};

const PERIOD_TAB_OPTIONS = [
  { value: "annual" as const, label: "Annual" },
  { value: "quarterly" as const, label: "Quarterly" },
];

function chartLegendMetricLabel(
  ticker: string,
  id: ChartingMetricId,
  omitTickerInLegend: boolean,
): string {
  const name = CHARTING_METRIC_LABEL[id];
  return omitTickerInLegend ? name : `${ticker.trim().toUpperCase()} ${name}`;
}

function timeRangeTabOptionsFor(order: ChartTimeRange[]): TabSwitcherOption<ChartTimeRange>[] {
  return order.map((r) => ({ value: r, label: TIME_RANGE_LABELS[r] }));
}

export const CHARTING_HEIGHT_PX = 332;
/** Annual x-axis row — tight under the $0 baseline. */
export const CHARTING_AXIS_ROW_PX_ANNUAL = 34;
/** Quarterly slanted labels need more vertical room. */
export const CHARTING_AXIS_ROW_PX_QUARTERLY = 44;

export function chartingUsesHorizontalPeriodAxisLabels(
  periodMode: "annual" | "quarterly",
  timeRange: ChartTimeRange,
): boolean {
  return (
    periodMode === "annual" ||
    timeRange === "1Y" ||
    timeRange === "2Y" ||
    timeRange === "3Y"
  );
}

/** 1Y–3Y horizontal labels — extra gap below the $0 baseline. */
export function chartingUsesSpacedHorizontalPeriodAxis(timeRange: ChartTimeRange): boolean {
  return timeRange === "1Y" || timeRange === "2Y" || timeRange === "3Y";
}

export const CHARTING_AXIS_ROW_PX_SHORT_RANGE_HORIZONTAL = 42;

export function chartingAxisRowPx(
  periodMode: "annual" | "quarterly",
  timeRange?: ChartTimeRange,
): number {
  if (timeRange != null && chartingUsesSpacedHorizontalPeriodAxis(timeRange)) {
    return CHARTING_AXIS_ROW_PX_SHORT_RANGE_HORIZONTAL;
  }
  if (timeRange != null && chartingUsesHorizontalPeriodAxisLabels(periodMode, timeRange)) {
    return CHARTING_AXIS_ROW_PX_ANNUAL;
  }
  return periodMode === "annual" ? CHARTING_AXIS_ROW_PX_ANNUAL : CHARTING_AXIS_ROW_PX_QUARTERLY;
}

export function chartingPlotHeightPx(
  periodMode: "annual" | "quarterly",
  timeRange?: ChartTimeRange,
): number {
  return CHARTING_HEIGHT_PX - chartingAxisRowPx(periodMode, timeRange);
}

/** Largest plot band (annual axis row). */
export const CHARTING_PLOT_HEIGHT_PX = chartingPlotHeightPx("annual");

/** Dot-grid band — matches Key Stats / Multicharts (`MultichartFundamentalsBar`). */
export const CHARTING_PLOT_BACKDROP_INSET_CLASS = "top-[8%] bottom-[4%]";

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function chartingPeriodBoundsSec(ordered: ChartingSeriesPoint[]): { lo: number; hi: number } | null {
  const secs: number[] = [];
  for (const row of ordered) {
    const ms = Date.parse(row.periodEnd.includes("T") ? row.periodEnd : `${row.periodEnd}T12:00:00.000Z`);
    if (Number.isFinite(ms)) secs.push(Math.floor(ms / 1000));
  }
  if (!secs.length) return null;
  return { lo: Math.min(...secs), hi: Math.max(...secs) };
}

/**
 * Fixed windows (1Y, 2Y, …) with few periods make `fitContent` stretch histogram bars across the full width.
 * Pad the visible time range so bars stay visually narrower and centered.
 */
export function applySparseHistogramVisiblePadding(
  chart: IChartApi,
  orderedForBounds: ChartingSeriesPoint[],
  chartType: ChartType,
  timeRange: ChartTimeRange,
  periodCount: number,
): void {
  if (chartType !== "bars" || timeRange === "all" || periodCount === 0 || periodCount > 10) return;
  const b = chartingPeriodBoundsSec(orderedForBounds);
  if (!b) return;
  const span = Math.max(b.hi - b.lo, 28 * 86400);
  const pad = Math.max(Math.floor(span * 0.52), 110 * 86400);
  chart.timeScale().applyOptions({ fixLeftEdge: false, fixRightEdge: false });
  chart.timeScale().setVisibleRange({
    from: (b.lo - pad) as UTCTimestamp,
    to: (b.hi + pad) as UTCTimestamp,
  });
}

/** Minimum horizontal inset before first / after last bar group (each side). */
const CHARTING_TIME_SCALE_SIDE_GUTTER_PX = 8;
/**
 * Stock asset Annual 1Y — side inset per edge (2Y uses plotW/4; 1Y uses less inset → wider bar).
 */
const CHARTING_STOCK_SINGLE_PERIOD_SIDE_FRAC = 1 / 6;

/** Equal period-column half-width — same slot model as Multicharts (`plotW / (2n)`). */
function chartingEqualPeriodColumnHalfPx(plotW: number, periodCount: number): number {
  if (plotW <= 0 || periodCount <= 0) return CHARTING_TIME_SCALE_SIDE_GUTTER_PX;
  if (periodCount === 1) {
    return Math.max(
      CHARTING_TIME_SCALE_SIDE_GUTTER_PX,
      Math.floor(plotW * CHARTING_STOCK_SINGLE_PERIOD_SIDE_FRAC),
    );
  }
  return plotW / (2 * periodCount);
}

function chartingTimeScaleSideGutterPx(plotW: number, periodCount?: number): number {
  if (periodCount != null && periodCount > 0) {
    return Math.max(CHARTING_TIME_SCALE_SIDE_GUTTER_PX, chartingEqualPeriodColumnHalfPx(plotW, periodCount));
  }
  return CHARTING_TIME_SCALE_SIDE_GUTTER_PX;
}

/** Stock asset Annual 1Y — one wide bar centered in the plot. */
function applyChartingStockSinglePeriodTimeScale(
  chart: IChartApi,
  plotW: number,
  fixedBarSpacingPx: number,
  resolveCenterLogical: ((chart: IChartApi) => number | null) | undefined,
  fallbackCenterLogical: number,
): void {
  const ts = chart.timeScale();
  const sideGutterPx = chartingTimeScaleSideGutterPx(plotW, 1);
  const plotInner = plotW - 2 * sideGutterPx;
  const spacing = Math.max(2, plotInner);
  const sidePadLogical = sideGutterPx / spacing;

  ts.applyOptions({
    barSpacing: spacing,
    minBarSpacing: 2,
    maxBarSpacing: Math.max(spacing, fixedBarSpacingPx),
  });

  let centerLogical = fallbackCenterLogical;
  if (resolveCenterLogical) {
    const resolved = resolveCenterLogical(chart);
    if (resolved != null && Number.isFinite(resolved)) {
      centerLogical = resolved;
    }
  }

  ts.setVisibleLogicalRange({
    from: centerLogical - 0.5 - sidePadLogical,
    to: centerLogical + 0.5 + sidePadLogical,
  });
}

/** Shift visible logical range so the bar column aligns with the plot midpoint. */
function centerChartingStockSinglePeriodPlot(
  chart: IChartApi,
  readCenterPx: () => number | null,
): void {
  for (let pass = 0; pass < 4; pass++) {
    const centerPx = readCenterPx();
    if (centerPx == null || !Number.isFinite(centerPx)) return;
    const ts = chart.timeScale();
    const plotW = ts.width();
    if (plotW <= 8) return;
    const deltaPx = centerPx - plotW / 2;
    if (Math.abs(deltaPx) < 0.5) return;
    const lr = ts.getVisibleLogicalRange();
    if (!lr) return;
    const span = lr.to - lr.from;
    if (!Number.isFinite(span) || span <= 0) return;
    const shiftLogical = (deltaPx / plotW) * span;
    ts.setVisibleLogicalRange({
      from: lr.from + shiftLogical,
      to: lr.to + shiftLogical,
    });
  }
}

/**
 * Fit bar histogram to container width: stretch or shrink `barSpacing` so bars fill the plot
 * with only a minimal fixed side inset.
 */
type ChartingTimeScaleLayoutOptions = {
  /** Stock tab: stretch `barSpacing` so content fills plot width (minus side gutters). */
  fixedBarSpacingPx?: number;
  /** Stock tab: period count — reserves half-column inset so edge hover bands are not clipped. */
  periodCount?: number;
  /** Stock tab Annual 1Y — resolve grouped bar center logical index after `barSpacing` is set. */
  resolveSinglePeriodCenterLogical?: (chart: IChartApi) => number | null;
  /** Stock tab Annual 1Y — pixel center pass after logical layout. */
  resolveSinglePeriodCenterPx?: (chart: IChartApi) => number | null;
};

export function layoutChartingTimeScale(
  chart: IChartApi,
  containerWidthPx: number,
  layoutAttempt = 0,
  layoutOptions?: ChartingTimeScaleLayoutOptions,
): void {
  const fixedBarSpacingPx = layoutOptions?.fixedBarSpacingPx;
  const periodCount = layoutOptions?.periodCount;
  const resolveSinglePeriodCenterLogical = layoutOptions?.resolveSinglePeriodCenterLogical;
  const resolveSinglePeriodCenterPx = layoutOptions?.resolveSinglePeriodCenterPx;
  const ts = chart.timeScale();
  ts.applyOptions({ fixLeftEdge: false, fixRightEdge: false });

  /** Stock tab bars — fill plot width; side inset = half column width when `periodCount` is set. */
  if (fixedBarSpacingPx != null) {
    const plotFallback = Math.max(120, containerWidthPx);
    ts.fitContent();
    requestAnimationFrame(() => {
      const lr = ts.getVisibleLogicalRange();
      if (lr === null) {
        if (layoutAttempt < 4) {
          layoutChartingTimeScale(chart, containerWidthPx, layoutAttempt + 1, layoutOptions);
        }
        return;
      }
      const contentFrom = lr.from;
      const contentTo = lr.to;
      const contentSpan = Math.max(1, contentTo - contentFrom);
      const measuredPlot = ts.width();
      const plotW = measuredPlot > 8 ? measuredPlot : plotFallback;
      if (plotW < 16 && layoutAttempt < 4) {
        layoutChartingTimeScale(chart, containerWidthPx, layoutAttempt + 1, layoutOptions);
        return;
      }
      if (plotW < 16) return;

      if (periodCount === 1) {
        applyChartingStockSinglePeriodTimeScale(
          chart,
          plotW,
          fixedBarSpacingPx,
          resolveSinglePeriodCenterLogical,
          contentFrom,
        );
        if (resolveSinglePeriodCenterPx) {
          centerChartingStockSinglePeriodPlot(chart, () => resolveSinglePeriodCenterPx(chart));
        }
        requestAnimationFrame(() => {
          const plotW2 = ts.width() > 8 ? ts.width() : plotW;
          if (Math.abs(plotW2 - plotW) > 1) {
            applyChartingStockSinglePeriodTimeScale(
              chart,
              plotW2,
              fixedBarSpacingPx,
              resolveSinglePeriodCenterLogical,
              contentFrom,
            );
          }
          if (resolveSinglePeriodCenterPx) {
            centerChartingStockSinglePeriodPlot(chart, () => resolveSinglePeriodCenterPx(chart));
          }
        });
        return;
      }

      const sideGutterPx = chartingTimeScaleSideGutterPx(plotW, periodCount);
      const plotInner = plotW - 2 * sideGutterPx;
      const spacing = Math.max(2, plotInner / contentSpan);
      ts.applyOptions({
        barSpacing: spacing,
        minBarSpacing: 2,
        maxBarSpacing: Math.max(spacing, fixedBarSpacingPx),
      });

      const sidePadLogical = sideGutterPx / spacing;
      ts.setVisibleLogicalRange({
        from: contentFrom - sidePadLogical,
        to: contentTo + sidePadLogical,
      });

      requestAnimationFrame(() => {
        const plotW2 = ts.width() > 8 ? ts.width() : plotW;
        const sideGutterPx2 = chartingTimeScaleSideGutterPx(plotW2, periodCount);
        const plotInner2 = plotW2 - 2 * sideGutterPx2;
        const refined = Math.max(2, plotInner2 / contentSpan);
        if (Math.abs(refined - spacing) > 0.5) {
          ts.applyOptions({
            barSpacing: refined,
            minBarSpacing: 2,
            maxBarSpacing: Math.max(refined, fixedBarSpacingPx),
          });
        }
        const sidePadLogical2 = sideGutterPx2 / refined;
        ts.setVisibleLogicalRange({
          from: contentFrom - sidePadLogical2,
          to: contentTo + sidePadLogical2,
        });
      });
    });
    return;
  }

  const plotFallback = Math.max(120, containerWidthPx);
  ts.fitContent();
  requestAnimationFrame(() => {
    const lr = ts.getVisibleLogicalRange();
    if (lr === null) {
      if (layoutAttempt < 4) {
        layoutChartingTimeScale(chart, containerWidthPx, layoutAttempt + 1, layoutOptions);
      }
      return;
    }
    const contentFrom = lr.from;
    const contentTo = lr.to;
    const contentSpan = Math.max(1, contentTo - contentFrom);
    const measuredPlot = ts.width();
    const plotW = measuredPlot > 8 ? measuredPlot : plotFallback;
    if (plotW < 16 && layoutAttempt < 4) {
      layoutChartingTimeScale(chart, containerWidthPx, layoutAttempt + 1, layoutOptions);
      return;
    }
    if (plotW < 16) return;

    const plotInner = plotW - 2 * CHARTING_TIME_SCALE_SIDE_GUTTER_PX;
    const spacing = Math.max(2, plotInner / contentSpan);
    ts.applyOptions({
      barSpacing: spacing,
      minBarSpacing: 2,
      maxBarSpacing: Math.max(spacing, fixedBarSpacingPx ?? HISTO_BAR_SPACING_MAX_PX),
    });

    const sidePadLogical = CHARTING_TIME_SCALE_SIDE_GUTTER_PX / spacing;
    ts.setVisibleLogicalRange({
      from: contentFrom - sidePadLogical,
      to: contentTo + sidePadLogical,
    });

    requestAnimationFrame(() => {
      const plotW2 = ts.width() > 8 ? ts.width() : plotW;
      const plotInner2 = plotW2 - 2 * CHARTING_TIME_SCALE_SIDE_GUTTER_PX;
      const refined = Math.max(2, plotInner2 / contentSpan);
      if (Math.abs(refined - spacing) > 0.5) {
        ts.applyOptions({
          barSpacing: refined,
          minBarSpacing: 2,
          maxBarSpacing: Math.max(refined, fixedBarSpacingPx ?? HISTO_BAR_SPACING_MAX_PX),
        });
      }
      const sidePadLogical2 = CHARTING_TIME_SCALE_SIDE_GUTTER_PX / refined;
      ts.setVisibleLogicalRange({
        from: contentFrom - sidePadLogical2,
        to: contentTo + sidePadLogical2,
      });
    });
  });
}

type HoverState = {
  anchorX: number;
  y: number;
  side: "left" | "right";
  periodLabel: string;
  rows: Array<{ id: ChartingMetricId; label: string; value: string; color: string }>;
  bandLeft: number;
  bandWidth: number;
  /** Line mode: soft halo at the crosshair point (Multichart-style). */
  lineHoverDot?: { leftPx: number; topPx: number } | null;
} | null;

const GROUPED_BAR_SHIFT_SEC = 24 * 60 * 60;
/** Calendar-timestamp grouped bars (standalone `/charting`). */
export const CHARTING_GROUPED_BAR_SHIFT_SEC = 36 * 60 * 60;
/** Stock tab: spread grouped bars as a fraction of the uniform period step. */
export const CHARTING_STOCK_GROUPED_BAR_SHIFT_FRAC = 0.18;
/** Gap “slot” after each bar (transparent histogram point) — one day, still well inside the next quarter. */
const BAR_GAP_SLOT_SEC = GROUPED_BAR_SHIFT_SEC;
const HISTO_BAR_SPACING_MAX_PX = 28;
/** Stock full-width bars: uniform period index (not calendar span) so barSpacing can fill the plot on wide screens. */
const CHARTING_STOCK_BAR_INDEX_EPOCH_SEC = Math.floor(Date.parse("2016-01-01T12:00:00.000Z") / 1000);
const CHARTING_STOCK_BAR_PERIOD_STEP_SEC = GROUPED_BAR_SHIFT_SEC * 4;

function chartingStockBarBaseTimeSec(periodIndex: number): number {
  return CHARTING_STOCK_BAR_INDEX_EPOCH_SEC + periodIndex * CHARTING_STOCK_BAR_PERIOD_STEP_SEC;
}

/** Column hover band behind bars — same treatment as Multicharts / Earnings estimates. */
export class ChartingHoverBandPrimitive implements IPanePrimitive {
  private _requestUpdate: (() => void) | null = null;
  private _x0: number | null = null;
  private _x1: number | null = null;
  private _y0: number | null = null;
  private _y1: number | null = null;

  setBand(
    x0: number | null,
    x1: number | null,
    y0: number | null = null,
    y1: number | null = null,
  ): void {
    if (this._x0 === x0 && this._x1 === x1 && this._y0 === y0 && this._y1 === y1) return;
    this._x0 = x0;
    this._x1 = x1;
    this._y0 = y0;
    this._y1 = y1;
    this._requestUpdate?.();
  }

  attached(param: PaneAttachedParameter): void {
    this._requestUpdate = param.requestUpdate;
  }

  detached(): void {
    this._requestUpdate = null;
  }

  paneViews(): readonly IPanePrimitivePaneView[] {
    return [this._paneView];
  }

  private readonly _paneView: IPanePrimitivePaneView = {
    zOrder: () => "bottom",
    renderer: () => this._renderer,
  };

  private readonly _renderer: IPrimitivePaneRenderer = {
    draw: () => {},
    drawBackground: (target: CanvasRenderingTarget2D) => {
      if (this._x0 == null || this._x1 == null) return;
      const left = Math.min(this._x0, this._x1);
      const right = Math.max(this._x0, this._x1);
      const w = right - left;
      if (!Number.isFinite(w) || w <= 0) return;
      target.useMediaCoordinateSpace(({ context, mediaSize }) => {
        const top = this._y0 != null && Number.isFinite(this._y0) ? Math.max(0, this._y0) : 0;
        const bottom =
          this._y1 != null && Number.isFinite(this._y1) ? Math.min(mediaSize.height, this._y1) : mediaSize.height;
        const height = Math.max(0, bottom - top);
        if (height <= 0) return;
        context.fillStyle = FUNDAMENTALS_CHART_HOVER_BAND_BG;
        context.fillRect(left, top, w, height);
      });
    },
  };
}

function groupedBarShiftUnitSec(stockFullWidthFixedBars: boolean): number {
  return stockFullWidthFixedBars
    ? CHARTING_STOCK_BAR_PERIOD_STEP_SEC * CHARTING_STOCK_GROUPED_BAR_SHIFT_FRAC
    : CHARTING_GROUPED_BAR_SHIFT_SEC;
}

function groupedBarShiftSeconds(
  id: ChartingMetricId,
  ids: ChartingMetricId[],
  stockFullWidthFixedBars = false,
): number {
  if (ids.length <= 1) return 0;
  const idx = ids.indexOf(id);
  if (idx < 0) return 0;
  const center = (ids.length - 1) / 2;
  return Math.round((idx - center) * groupedBarShiftUnitSec(stockFullWidthFixedBars));
}

/** Stock asset charting: uniform period times for full-width bars and 1Y lines. */
function chartingStockUsesUniformPeriodTimes(
  stockFullWidthFixedBars: boolean,
  chartType: ChartType,
  timeRange: ChartTimeRange,
): boolean {
  return stockFullWidthFixedBars && (chartType === "bars" || (chartType === "line" && timeRange === "1Y"));
}

function seriesDataUniformPeriodTimes(
  points: ChartingSeriesPoint[],
  id: ChartingMetricId,
  baseTimeByPeriodEnd: Map<string, number>,
  shiftSeconds = 0,
): ChartingBarSeriesPoint[] {
  const out: ChartingBarSeriesPoint[] = [];
  for (let i = 0; i < points.length; i++) {
    const row = points[i]!;
    const v = rowValue(row, id);
    if (v == null || !Number.isFinite(v)) continue;
    const base = baseTimeByPeriodEnd.get(row.periodEnd);
    if (base == null) continue;
    out.push({
      time: (base + shiftSeconds) as UTCTimestamp,
      value: v,
      periodIndex: i,
    });
  }
  return out;
}

export function ChartingWorkspace({
  ticker,
  metricParam,
  initialAnnualPoints,
  initialQuarterlyPoints,
  initialTtmPoint,
  allowedMetricIds,
  toolbarLayout = "default",
  fullPageCompanyChipSlot,
  fullPageCompanyAddSlot,
  companyPickerControlsRef,
  metricControlsPlacement = "toolbar",
  omitTickerInLegend = false,
  pathRoute = "/charting",
  workspaceTitle = "Charting",
  timeRangeOrder = DEFAULT_CHART_TIME_RANGE_ORDER,
  histogramLayout = "default",
  animateBarsOnAppear = false,
  enableScreenshotDownload = false,
  chartCard = false,
  screenshotPreviewMode = false,
  previewLockedState,
  screenshotChartBlockHeightPx,
  assetDisplayName,
  assetLogoUrl,
  screenshotDisplayOptions,
  isActive = true,
  onSelectedMetricsChange,
  hideMetricPicker = false,
  hideDataTable = false,
  hideLegendChips = false,
  showSelectedMetricsTable = false,
  hidePeriodTimeRangeControls = false,
  hideToolbar = false,
  controlledPeriodMode,
  controlledTimeRange,
  controlledChartType,
  chartDownloadRef,
}: Props) {
  const router = useRouter();
  const chartPlotCleanupRef = useRef<(() => void) | null>(null);
  const pickerWrapRef = useRef<HTMLDivElement>(null);
  const pickerButtonRef = useRef<HTMLButtonElement>(null);
  const pickerMenuPortalRef = useRef<HTMLDivElement>(null);
  const pickerInputRef = useRef<HTMLInputElement>(null);

  const isFigmaToolbar = toolbarLayout === "figma70857";
  const metricControlsInLegend = metricControlsPlacement === "legend";
  /** Stock asset Charting tab — metrics start empty; picker lives in the legend / empty state. */
  const stockTabStartsEmptyMetrics =
    metricControlsInLegend && !fullPageCompanyChipSlot && !screenshotPreviewMode;
  const stockFullWidthFixedBars = histogramLayout === "stockFullWidthFixedBars";
  const isFullPageCharting = fullPageCompanyChipSlot != null;
  const { useRailPickers, metricAddAnchorRef } = useChartingRailPickerAnchors();
  /** Standalone `/charting` or stock Charting tab (legend placement) — right Company/Metric card. */
  const useRailMetricPicker =
    useRailPickers &&
    isActive &&
    !screenshotPreviewMode &&
    (isFullPageCharting || metricControlsPlacement === "legend");
  const animateBars = animateBarsOnAppear && !screenshotPreviewMode;
  const timeRangeTabOptions = useMemo(
    () => timeRangeTabOptionsFor(timeRangeOrder),
    [timeRangeOrder],
  );

  const [periodMode, setPeriodMode] = useState<"annual" | "quarterly">(
    screenshotPreviewMode && previewLockedState
      ? previewLockedState.periodMode
      : (controlledPeriodMode ?? "annual"),
  );
  const [timeRange, setTimeRange] = useState<ChartTimeRange>(
    screenshotPreviewMode && previewLockedState
      ? previewLockedState.timeRange
      : (controlledTimeRange ?? DEFAULT_CHART_TIME_RANGE),
  );

  useEffect(() => {
    if (controlledPeriodMode == null) return;
    setPeriodMode(controlledPeriodMode);
  }, [controlledPeriodMode]);

  useEffect(() => {
    if (controlledTimeRange == null) return;
    setTimeRange(controlledTimeRange);
  }, [controlledTimeRange]);
  const [chartType, setChartType] = useState<ChartType>(
    screenshotPreviewMode && previewLockedState
      ? previewLockedState.chartType
      : (controlledChartType ?? "bars"),
  );

  useEffect(() => {
    if (controlledChartType == null) return;
    setChartType(controlledChartType);
  }, [controlledChartType]);
  const [lineDisplayOptions, setLineDisplayOptions] = useState<FundamentalsChartDisplayOptions>(
    () => ({ ...DEFAULT_FUNDAMENTALS_CHART_DISPLAY_OPTIONS }),
  );
  const unitScale: ChartingUnitScale = isFigmaToolbar ? "billions" : "auto";
  const chartHeight =
    screenshotPreviewMode && screenshotChartBlockHeightPx != null
      ? screenshotChartBlockHeightPx
      : CHARTING_HEIGHT_PX;
  const axisRowPx = chartingAxisRowPx(periodMode, timeRange);
  const chartPlotHeight =
    screenshotPreviewMode && screenshotChartBlockHeightPx != null
      ? chartHeight - axisRowPx
      : chartingPlotHeightPx(periodMode, timeRange);
  const horizontalPeriodAxisLabels = chartingUsesHorizontalPeriodAxisLabels(periodMode, timeRange);
  const spacedHorizontalPeriodAxis = chartingUsesSpacedHorizontalPeriodAxis(timeRange);
  const seedPoints = useMemo(() => {
    const src = periodMode === "quarterly" ? initialQuarterlyPoints : initialAnnualPoints;
    return Array.isArray(src) && src.length > 0 ? src : null;
  }, [periodMode, initialAnnualPoints, initialQuarterlyPoints]);
  const seedTtmPoint = useMemo(
    () => (periodMode === "annual" ? parseChartingTtmPoint(initialTtmPoint) : null),
    [periodMode, initialTtmPoint],
  );

  const [points, setPoints] = useState<ChartingSeriesPoint[] | null>(seedPoints);
  const [ttmPoint, setTtmPoint] = useState<ChartingSeriesPoint | null>(seedTtmPoint);
  const [loading, setLoading] = useState(seedPoints == null);
  const [selected, setSelected] = useState<ChartingMetricId[]>(() => {
    if (screenshotPreviewMode && previewLockedState) return previewLockedState.selectedMetrics;
    const parsed = parseChartingMetricsParam(metricParam);
    if (stockTabStartsEmptyMetrics) return parsed;
    return parsed.length ? parsed : [...CHARTING_DEFAULT_METRICS];
  });
  const [downloadOpen, setDownloadOpen] = useState(false);
  const [downloadSnapshot, setDownloadSnapshot] = useState<ChartScreenshotSnapshot | null>(null);
  const [hover, setHover] = useState<HoverState>(null);
  const [lineEndBadges, setLineEndBadges] = useState<LineEndBadge[]>([]);
  const [barValueLabels, setBarValueLabels] = useState<BarValueLabel[]>([]);
  const [linePointMarkers, setLinePointMarkers] = useState<LinePointMarker[]>([]);
  const [periodAxisLabels, setPeriodAxisLabels] = useState<PeriodAxisLabel[]>([]);
  const [yGridTickTopsPx, setYGridTickTopsPx] = useState<number[] | null>(null);
  const [yPercentGridTickTopsPx, setYPercentGridTickTopsPx] = useState<number[] | null>(null);
  const [yValuationGridTickTopsPx, setYValuationGridTickTopsPx] = useState<number[] | null>(null);

  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerQuery, setPickerQuery] = useState("");
  const [showBarValuesByMetric, setShowBarValuesByMetric] = useState<
    Partial<Record<ChartingMetricId, boolean>>
  >({});

  const openMetricPicker = useCallback(() => {
    setPickerOpen(true);
    setPickerQuery("");
  }, []);

  const openCompanyPicker = useCallback(() => {
    companyPickerControlsRef?.current?.open();
  }, [companyPickerControlsRef]);

  const screenshotShowValues = screenshotDisplayOptions?.showValues ?? true;
  const screenshotShowVerticalLegend = screenshotDisplayOptions?.showVerticalLegend ?? true;
  const screenshotShowHorizontalLegend = screenshotDisplayOptions?.showHorizontalLegend ?? true;

  const isBarValuesVisible = useCallback(
    (id: ChartingMetricId) => {
      if (screenshotPreviewMode && !screenshotShowValues) return false;
      return showBarValuesByMetric[id] !== false;
    },
    [screenshotPreviewMode, screenshotShowValues, showBarValuesByMetric],
  );

  const setBarValuesVisibleForMetric = useCallback((id: ChartingMetricId, next: boolean) => {
    setShowBarValuesByMetric((prev) => ({ ...prev, [id]: next }));
  }, []);

  const handleChartTypeChange = useCallback(
    (next: ChartType) => {
      setChartType(next);
      if (next === "line") {
        // Financials embed owns period via the statement toolbar — don't override it.
        if (controlledPeriodMode == null) setPeriodMode("quarterly");
        setLineDisplayOptions((prev) => {
          if (!prev.showAvgLine) return prev;
          return { ...prev, showAvgLine: false };
        });
      }
    },
    [controlledPeriodMode],
  );

  const visibleBarValueLabels = useMemo(
    () => barValueLabels.filter((b) => isBarValuesVisible(b.metricId)),
    [barValueLabels, isBarValuesVisible],
  );

  const visibleBarOnlyValueLabels = useMemo(
    () =>
      visibleBarValueLabels.filter(
        (b) => !isValuationMetricKind(CHARTING_METRIC_KIND[b.metricId]),
      ),
    [visibleBarValueLabels],
  );

  const visibleValuationLineValueLabels = useMemo(
    () =>
      visibleBarValueLabels.filter((b) =>
        isValuationMetricKind(CHARTING_METRIC_KIND[b.metricId]),
      ),
    [visibleBarValueLabels],
  );

  const hasValuationLineOverlays = chartingHasValuationLineOverlays(chartType, selected);

  const visibleLineEndBadges = useMemo(
    () => lineEndBadges.filter((b) => !isBarValuesVisible(b.id)),
    [lineEndBadges, isBarValuesVisible],
  );

  const chartRef = useRef<IChartApi | null>(null);
  const lineChartRevealRef = useRef<HTMLDivElement | null>(null);
  const seriesByMetricRef = useRef<Map<ChartingMetricId, ISeriesApi<"Line"> | ISeriesApi<"Histogram">>>(new Map());
  const hoverBandPrimitiveRef = useRef<ChartingHoverBandPrimitive | null>(null);
  const roundedBarsPrimitiveRef = useRef<FundamentalsRoundedBarsPrimitive | null>(null);
  const hoverRafRef = useRef<number>(0);
  const barSeriesPointsRef = useRef<Map<ChartingMetricId, ChartingBarSeriesPoint[]>>(new Map());
  const barSeriesColorIdxRef = useRef<Map<ChartingMetricId, number>>(new Map());
  const hoveredBarPeriodRef = useRef<number | null>(null);

  // Chart height is fixed (no resize handle).

  useEffect(() => {
    if (timeRangeOrder.includes(timeRange)) return;
    setTimeRange(timeRangeOrder[0] ?? "3Y");
  }, [timeRange, timeRangeOrder]);

  useEffect(() => {
    if (screenshotPreviewMode) return;
    const parsed = parseChartingMetricsParam(metricParam);
    if (fullPageCompanyChipSlot) {
      if (parsed.length) setSelected(parsed);
      else setSelected([...CHARTING_DEFAULT_METRICS]);
      return;
    }
    if (stockTabStartsEmptyMetrics) {
      setSelected(parsed);
      return;
    }
    if (parsed.length) setSelected(parsed);
    else setSelected([...CHARTING_DEFAULT_METRICS]);
  }, [metricParam, fullPageCompanyChipSlot, screenshotPreviewMode, stockTabStartsEmptyMetrics]);

  useEffect(() => {
    let cancelled = false;
    const period = periodMode === "quarterly" ? "quarterly" : "annual";
    const hasSeed = Array.isArray(seedPoints) && seedPoints.length > 0;

    if (hasSeed) {
      setPoints(seedPoints);
      setTtmPoint(seedTtmPoint);
      setLoading(false);
      return () => {
        cancelled = true;
      };
    }

    setLoading(true);

    async function load() {
      try {
        const loaded = await fetchChartingFundamentalsSeriesCached(ticker, period);
        if (cancelled) return;
        if (loaded?.points.length) {
          setPoints(loaded.points);
          setTtmPoint(period === "annual" ? loaded.ttmPoint : null);
        } else {
          setPoints(null);
          setTtmPoint(null);
        }
      } catch {
        if (!cancelled) {
          setPoints(null);
          setTtmPoint(null);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    void load();
    return () => {
      cancelled = true;
    };
  }, [ticker, periodMode, seedPoints, seedTtmPoint]);

  useEffect(() => {
    if (!pickerOpen) return;
    pickerInputRef.current?.focus({ preventScroll: true });
  }, [pickerOpen]);

  useEffect(() => {
    if (!pickerOpen) return;
    function onDocMouseDown(e: MouseEvent) {
      const t = e.target;
      if (!(t instanceof Node)) return;
      const anchor = useRailMetricPicker ? metricAddAnchorRef.current : pickerButtonRef.current;
      if (
        pickerWrapRef.current?.contains(t) ||
        pickerMenuPortalRef.current?.contains(t) ||
        anchor?.contains(t)
      ) {
        return;
      }
      setPickerOpen(false);
      setPickerQuery("");
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        setPickerOpen(false);
        setPickerQuery("");
      }
    }
    document.addEventListener("mousedown", onDocMouseDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocMouseDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [pickerOpen, useRailMetricPicker, metricAddAnchorRef]);

  const fullSeries = useMemo(() => points ?? [], [points]);
  const lineChartPoints = useMemo(() => {
    if (periodMode === "quarterly") return fullSeries;
    const src = initialQuarterlyPoints;
    return Array.isArray(src) && src.length > 0 ? src : fullSeries;
  }, [periodMode, fullSeries, initialQuarterlyPoints]);
  const useFundamentalsLineChart =
    chartType === "line" && chartingMetricsShareLineChartKind(selected);
  const fundamentalsLineTimeRange = useMemo(
    () => chartingFundamentalsLineTimeRange(timeRange),
    [timeRange],
  );

  const ordered = useMemo(() => {
    const ranged = applyTimeRange(fullSeries, periodMode, timeRange);
    if (periodMode !== "annual") return ranged;
    return appendChartingTtmPeriod(ranged, ttmPoint);
  }, [fullSeries, periodMode, timeRange, ttmPoint]);

  const stockUsesUniformPeriodTimes = chartingStockUsesUniformPeriodTimes(
    stockFullWidthFixedBars,
    chartType,
    timeRange,
  );

  const barBaseTimeByPeriodEnd = useMemo(() => {
    if (!stockUsesUniformPeriodTimes) return null;
    const m = new Map<string, number>();
    for (let i = 0; i < ordered.length; i++) {
      const row = ordered[i]!;
      if (stockFullWidthFixedBars) {
        m.set(row.periodEnd, chartingStockBarBaseTimeSec(i));
        continue;
      }
      const ms = Date.parse(row.periodEnd.includes("T") ? row.periodEnd : `${row.periodEnd}T12:00:00.000Z`);
      if (!Number.isFinite(ms)) continue;
      m.set(row.periodEnd, Math.floor(ms / 1000));
    }
    return m;
  }, [stockUsesUniformPeriodTimes, ordered, stockFullWidthFixedBars]);

  const barTimeScaleLayoutOptions = useMemo((): ChartingTimeScaleLayoutOptions | undefined => {
    if (!stockUsesUniformPeriodTimes) return undefined;
    const seriesOrderForLayout =
      chartType === "bars" ? barMetricOrder(chartingBarMetrics(selected, chartType)) : selected;
    const singlePeriod =
      ordered.length === 1 && barBaseTimeByPeriodEnd
        ? {
            resolveSinglePeriodCenterLogical: (chart: IChartApi) =>
              chartingPeriodCenterLogicalIndex(
                chart,
                0,
                ordered,
                seriesOrderForLayout,
                barBaseTimeByPeriodEnd,
                true,
              ),
            resolveSinglePeriodCenterPx: (chart: IChartApi) =>
              chartingPeriodCenterXPx(
                chart,
                0,
                ordered,
                seriesOrderForLayout,
                barBaseTimeByPeriodEnd,
                true,
              ),
          }
        : null;
    if (ordered.length > 0) {
      return {
        fixedBarSpacingPx: HISTO_BAR_SPACING_MAX_PX,
        periodCount: ordered.length,
        resolveSinglePeriodCenterLogical: singlePeriod?.resolveSinglePeriodCenterLogical,
        resolveSinglePeriodCenterPx: singlePeriod?.resolveSinglePeriodCenterPx,
      };
    }
    return { fixedBarSpacingPx: HISTO_BAR_SPACING_MAX_PX };
  }, [stockUsesUniformPeriodTimes, chartType, ordered, selected, barBaseTimeByPeriodEnd]);

  const timeToRow = useMemo(() => {
    const m = new Map<number, ChartingSeriesPoint>();
    for (let i = 0; i < ordered.length; i++) {
      const row = ordered[i]!;
      if (barBaseTimeByPeriodEnd) {
        const base = barBaseTimeByPeriodEnd.get(row.periodEnd);
        if (base == null) continue;
        m.set(base, row);
      } else {
        const t = chartingRowPlotTimeSec(ordered, i);
        if (t == null) continue;
        m.set(t, row);
      }
    }
    return m;
  }, [ordered, barBaseTimeByPeriodEnd]);

  // Grouped-bar mode: map each shifted bar time back to its original period row so tooltips work.
  const groupedTimeToRow = useMemo(() => {
    if (chartType !== "bars" || chartingBarMetrics(selected, chartType).length <= 1) return timeToRow;
    const ids = barMetricOrder(chartingBarMetrics(selected, chartType));
    const m = new Map<number, ChartingSeriesPoint>();
    for (const row of ordered) {
      const base = barBaseTimeByPeriodEnd?.get(row.periodEnd);
      if (base == null) continue;
      for (const id of ids) {
        m.set(base + groupedBarShiftSeconds(id, ids, stockFullWidthFixedBars), row);
      }
    }
    return m;
  }, [chartType, selected, ordered, timeToRow, barBaseTimeByPeriodEnd, stockFullWidthFixedBars]);

  const groupedTickLabelByTime = useMemo(() => {
    if (chartType !== "bars" || chartingBarMetrics(selected, chartType).length <= 1) return null;
    const ids = barMetricOrder(chartingBarMetrics(selected, chartType));
    const m = new Map<number, string>();
    for (const row of ordered) {
      const base = barBaseTimeByPeriodEnd?.get(row.periodEnd);
      if (base == null) continue;
      m.set(base, formatChartingPeriodLabel(row.periodEnd, periodMode));
    }
    return m;
  }, [chartType, selected, ordered, periodMode, barBaseTimeByPeriodEnd]);

  const allowedMetricSet = useMemo(() => {
    if (!allowedMetricIds || allowedMetricIds.length === 0) return null;
    return new Set(allowedMetricIds);
  }, [allowedMetricIds]);

  /** Metrics that have ≥1 value in-range — single pass over rows (avoids O(metrics × points) seriesData calls). */
  const availableInRange = useMemo(() => {
    const seen = new Set<ChartingMetricId>();
    for (const row of ordered) {
      for (const id of CHARTING_METRIC_IDS) {
        if (allowedMetricSet && !allowedMetricSet.has(id)) continue;
        if (seen.has(id)) continue;
        const v = rowValue(row, id);
        if (v != null && Number.isFinite(v)) seen.add(id);
      }
    }
    if (allowedMetricSet) {
      for (const id of PRICE_SERIES_CHARTING_METRIC_IDS) {
        if (allowedMetricSet.has(id)) seen.add(id);
      }
    } else {
      for (const id of PRICE_SERIES_CHARTING_METRIC_IDS) {
        seen.add(id);
      }
    }
    return CHARTING_METRIC_IDS.filter((id) => seen.has(id));
  }, [ordered, allowedMetricSet]);

  useEffect(() => {
    if (screenshotPreviewMode) return;
    if (fullPageCompanyChipSlot) return;
    if (loading || !ordered.length) return;
    setSelected((prev) => {
      if (stockTabStartsEmptyMetrics) {
        if (prev.length === 0) return prev;
        const next = prev.filter(
          (id) =>
            (!allowedMetricSet || allowedMetricSet.has(id)) &&
            (isPriceSeriesChartingMetric(id) || seriesData(ordered, id).length > 0),
        );
        if (next.length === prev.length && next.every((id, i) => id === prev[i])) return prev;
        return next;
      }
      const next = prev.filter(
        (id) =>
          (!allowedMetricSet || allowedMetricSet.has(id)) &&
          (isPriceSeriesChartingMetric(id) || seriesData(ordered, id).length > 0),
      );
      if (next.length === prev.length && next.length > 0) return prev;
      if (next.length >= 1) return next;
      for (const m of parseChartingMetricsParam(metricParam)) {
        if (allowedMetricSet && !allowedMetricSet.has(m)) continue;
        if (isPriceSeriesChartingMetric(m) || seriesData(ordered, m).length > 0) return [m];
      }
      for (const id of CHARTING_DEFAULT_METRICS) {
        if (allowedMetricSet && !allowedMetricSet.has(id)) continue;
        if (isPriceSeriesChartingMetric(id) || seriesData(ordered, id).length > 0) return [id];
      }
      const first = CHARTING_METRIC_IDS.find(
        (id) => isPriceSeriesChartingMetric(id) || seriesData(ordered, id).length > 0,
      );
      return first ? [first] : [];
    });
  }, [
    loading,
    ordered,
    metricParam,
    fullPageCompanyChipSlot,
    allowedMetricSet,
    screenshotPreviewMode,
    stockTabStartsEmptyMetrics,
  ]);

  const handleOpenDownload = useCallback(() => {
    const stockMeta = getStockDetailMetaFromTicker(ticker);
    setDownloadSnapshot({
      ticker,
      companyName: assetDisplayName?.trim() || stockMeta.name,
      logoUrl: assetLogoUrl?.trim() || stockMeta.logoUrl,
      periodMode,
      timeRange,
      chartType,
      selectedMetrics: [...selected],
      fullPoints: fullSeries,
    });
    setDownloadOpen(true);
  }, [ticker, assetDisplayName, assetLogoUrl, periodMode, timeRange, chartType, selected, fullSeries]);

  useEffect(() => {
    if (!chartDownloadRef) return;
    chartDownloadRef.current = { openDownload: handleOpenDownload };
    return () => {
      chartDownloadRef.current = null;
    };
  }, [chartDownloadRef, handleOpenDownload]);

  const removeMetric = useCallback(
    (id: ChartingMetricId) => {
      const next = selected.filter((x) => x !== id);
      if (stockTabStartsEmptyMetrics) {
        setSelected(next);
        onSelectedMetricsChange?.(next);
        return;
      }
      if (!fullPageCompanyChipSlot) {
        if (next.length === 0) return;
        setSelected(next);
        onSelectedMetricsChange?.(next);
        return;
      }
      if (next.length === 0) {
        onSelectedMetricsChange?.([]);
        router.replace(buildStandaloneChartPath(pathRoute, [ticker], []));
        return;
      }
      setSelected(next);
      onSelectedMetricsChange?.(next);
      router.replace(buildStandaloneChartPath(pathRoute, [ticker], next));
    },
    [
      fullPageCompanyChipSlot,
      onSelectedMetricsChange,
      pathRoute,
      router,
      selected,
      stockTabStartsEmptyMetrics,
      ticker,
    ],
  );

  const addMetric = useCallback(
    (id: ChartingMetricId) => {
      if (selected.includes(id)) {
        setPickerOpen(false);
        setPickerQuery("");
        return;
      }
      const next = [...selected, id];
      setSelected(next);
      onSelectedMetricsChange?.(next);
      if (fullPageCompanyChipSlot) {
        router.replace(buildStandaloneChartPath(pathRoute, [ticker], next));
      }
      setPickerOpen(false);
      setPickerQuery("");
    },
    [fullPageCompanyChipSlot, onSelectedMetricsChange, pathRoute, router, selected, ticker],
  );

  const canPlot = useMemo(() => {
    if (selected.length === 1 && selected[0] === "drawdown") return true;
    return selected.some((id) => seriesData(ordered, id).length > 0);
  }, [ordered, selected]);

  const drawdownOnly = selected.length === 1 && selected[0] === "drawdown";

  const chartAxes = useMemo(() => {
    if (!ordered.length || !selected.length) {
      return {
        primary: null as ChartingYAxisConfig | null,
        percent: null as ChartingYAxisConfig | null,
        valuation: null as ChartingYAxisConfig | null,
      };
    }
    const seriesOrder = chartingSeriesRenderOrder(selected, chartType);
    const selectedSet = new Set(selected);

    const primaryIds = seriesOrder.filter(
      (id) =>
        selectedSet.has(id) &&
        CHARTING_METRIC_KIND[id] !== "percent" &&
        !isValuationMetricKind(CHARTING_METRIC_KIND[id]),
    );
    const percentIds = seriesOrder.filter(
      (id) => selectedSet.has(id) && CHARTING_METRIC_KIND[id] === "percent",
    );
    const valuationIds = seriesOrder.filter(
      (id) => selectedSet.has(id) && isValuationMetricKind(CHARTING_METRIC_KIND[id]),
    );

    let primary: ChartingYAxisConfig | null = null;
    if (primaryIds.length > 0) {
      const primaryId =
        primaryIds.find((id) => CHARTING_METRIC_KIND[id] === "usd") ?? primaryIds[0]!;
      const kind = CHARTING_METRIC_KIND[primaryId];
      const metricsOnAxis = primaryIds.filter((id) => CHARTING_METRIC_KIND[id] === kind);
      let rawMax = 0;
      for (const id of metricsOnAxis) {
        for (const row of ordered) {
          const v = rowValue(row, id);
          if (v != null && Number.isFinite(v)) rawMax = Math.max(rawMax, Math.abs(v));
        }
      }
      primary = {
        kind,
        ticks: buildFundamentalsYAxisTicks(rawMax || 1, kind),
      };
    }

    const percent: ChartingYAxisConfig | null =
      percentIds.length > 0
        ? (() => {
            let rawMax = 0;
            for (const id of percentIds) {
              for (const row of ordered) {
                const v = rowValue(row, id);
                if (v != null && Number.isFinite(v)) {
                  rawMax = Math.max(rawMax, Math.abs(chartingPercentPlotValue(v)));
                }
              }
            }
            return {
              kind: "percent",
              ticks: buildChartingPercentYAxisTicks(rawMax || 1),
            };
          })()
        : null;

    const valuation: ChartingYAxisConfig | null =
      valuationIds.length > 0
        ? (() => {
            let rawMax = 0;
            for (const id of valuationIds) {
              for (const row of ordered) {
                const v = rowValue(row, id);
                if (v != null && Number.isFinite(v)) rawMax = Math.max(rawMax, Math.abs(v));
              }
            }
            const kind = CHARTING_METRIC_KIND[valuationIds[0]!]!;
            return {
              kind,
              ticks: buildFundamentalsYAxisTicks(rawMax || 1, kind),
            };
          })()
        : null;

    return { primary, percent, valuation };
  }, [chartType, ordered, selected]);

  const primaryYAxis = chartAxes.primary;
  const percentYAxis = chartAxes.percent;
  const valuationYAxis = chartAxes.valuation;
  const yAxisColumnCount =
    (primaryYAxis ? 1 : 0) + (percentYAxis ? 1 : 0) + (valuationYAxis ? 1 : 0);
  const yAxisColumnsWidthPx = yAxisColumnCount * FUNDAMENTALS_CHART_Y_AXIS_W_PX;

  /** Single primitive dep — avoids React "dependency array changed size" when lists/maps are in deps. */
  const chartMountDepsKey = useMemo(() => {
    const valueSig = ordered
      .map((row) => selected.map((id) => rowValue(row, id) ?? "").join(","))
      .join("|");
    return [
      ordered.map((r) => r.periodEnd).join("|"),
      valueSig,
      selected.join(","),
      canPlot,
      chartType,
      chartPlotHeight,
      periodMode,
      timeRange,
      unitScale,
      stockFullWidthFixedBars,
      isFullPageCharting,
      animateBars,
      screenshotPreviewMode,
      useFundamentalsLineChart,
      chartAxes.primary?.ticks.join(",") ?? "",
      chartAxes.percent?.ticks.join(",") ?? "",
      chartAxes.valuation?.ticks.join(",") ?? "",
    ].join("::");
  }, [
    ordered,
    selected,
    canPlot,
    chartType,
    chartPlotHeight,
    periodMode,
    timeRange,
    unitScale,
    stockFullWidthFixedBars,
    isFullPageCharting,
    animateBars,
    screenshotPreviewMode,
    useFundamentalsLineChart,
    chartAxes,
  ]);

  const chartPlotRef = useCallback(
    (el: HTMLDivElement | null) => {
      chartPlotCleanupRef.current?.();
      chartPlotCleanupRef.current = null;
      if (!el) return;

      if (!ordered.length || !selected.length || !canPlot) {
      setLineEndBadges([]);
      setBarValueLabels([]);
      setLinePointMarkers([]);
      setPeriodAxisLabels([]);
      return;
    }

    if (useFundamentalsLineChart) {
      setLineEndBadges([]);
      setBarValueLabels([]);
      setLinePointMarkers([]);
      setPeriodAxisLabels([]);
      return;
    }

    let cancelled = false;
    let lastPlotWidthPx = el.clientWidth;
    let resizeObserver: ResizeObserver | null = null;
    let onVisibleRangeChange: (() => void) | null = null;
    let cancelBarEnterAnim: (() => void) | null = null;
    let cancelLineEnterAnim: (() => void) | null = null;
    let barEnterElapsedMs = Number.POSITIVE_INFINITY;
    let lineEnterElapsedMs = Number.POSITIVE_INFINITY;

    const mountChart = () => {
      if (cancelled) return;
      if (el.clientWidth < 2) {
        requestAnimationFrame(mountChart);
        return;
      }
      requestAnimationFrame(() => {
        if (cancelled) return;
        requestAnimationFrame(() => {
          if (cancelled) return;

          const nPoints = ordered.length;
          const stockInterGroupGapSlots = chartingStockInterGroupGapSlots(
            stockFullWidthFixedBars,
            periodMode,
            timeRange,
            nPoints,
          );
          const denseQuarterlyBars = chartingIsDenseQuarterlyStockBars(
            stockFullWidthFixedBars,
            periodMode,
            timeRange,
            nPoints,
          );
          const barSpacingRaw =
            chartType === "bars"
              ? stockFullWidthFixedBars
                ? 6
                : timeRange !== "all"
                  ? HISTO_BAR_SPACING_MAX_PX
                  : Math.max(24, Math.min(44, Math.floor(1800 / Math.max(1, nPoints))))
              : 9;
          const barSpacing =
            chartType === "bars" && !stockFullWidthFixedBars
              ? Math.min(barSpacingRaw, HISTO_BAR_SPACING_MAX_PX)
              : barSpacingRaw;

          const chart = createChart(el, {
            width: el.clientWidth,
            height: chartPlotHeight,
            autoSize: false,
            handleScroll: {
              mouseWheel: false,
              pressedMouseMove: false,
              horzTouchDrag: false,
              vertTouchDrag: false,
            },
            handleScale: {
              axisPressedMouseMove: false,
              mouseWheel: false,
              pinch: false,
            },
            layout: {
              background: { type: ColorType.Solid, color: "transparent" },
              textColor: resolveFsColor("--fs-fg-muted"),
              fontSize: 12,
              fontFamily: "Inter, ui-sans-serif, system-ui, sans-serif",
              attributionLogo: false,
            },
            localization: {
              locale: "en-US",
              priceFormatter: (p: number) => formatAxisForUnit(p, unitScale),
              tickmarksPriceFormatter: HIDE_NATIVE_Y_AXIS_TICK_LABELS,
            },
            grid: {
              vertLines: { visible: false },
              horzLines: { visible: false },
            },
            rightPriceScale: {
              visible: false,
              borderVisible: false,
            },
            leftPriceScale: {
              visible: false,
              borderVisible: false,
            },
            timeScale: {
              /** Custom period row below — hide native scale so the plot uses full height ($0 on pane bottom). */
              visible: false,
              borderVisible: false,
              ticksVisible: false,
              fixLeftEdge: false,
              fixRightEdge: false,
              lockVisibleTimeRangeOnResize: !stockFullWidthFixedBars,
              rightOffset: 0,
              barSpacing,
              tickMarkFormatter: () => "",
              minimumHeight: 0,
            },
            crosshair: {
              mode: chartType === "line" ? CrosshairMode.Magnet : CrosshairMode.Normal,
              vertLine: { visible: false, labelVisible: false },
              horzLine: { visible: false, labelVisible: false },
            },
          });

          chartRef.current = chart;
          seriesByMetricRef.current = new Map();

          const hoverBandPrimitive = new ChartingHoverBandPrimitive();
          hoverBandPrimitiveRef.current = hoverBandPrimitive;
          chart.panes()[0]?.attachPrimitive(hoverBandPrimitive);

          if (!screenshotPreviewMode) {
            const roundedBarsPrimitive = new FundamentalsRoundedBarsPrimitive();
            roundedBarsPrimitiveRef.current = roundedBarsPrimitive;
            chart.panes()[0]?.attachPrimitive(roundedBarsPrimitive);
          }

          const usedScales = new Set<string>();

          const seriesOrder = chartingSeriesRenderOrder(selected, chartType);
          const fixedYAutoscaleForKind = (kind: ChartingMetricKind) => {
            if (kind === "percent" && chartAxes.percent) {
              const top = chartAxes.percent.ticks[0];
              if (top != null && Number.isFinite(top) && top > 0) {
                return {
                  autoscaleInfoProvider: () => ({
                    priceRange: { minValue: 0, maxValue: top },
                  }),
                };
              }
            }
            if (isValuationMetricKind(kind) && chartAxes.valuation) {
              const top = chartAxes.valuation.ticks[0];
              if (top != null && Number.isFinite(top) && top > 0) {
                return {
                  autoscaleInfoProvider: () => ({
                    priceRange: { minValue: 0, maxValue: top },
                  }),
                };
              }
            }
            const top = chartAxes.primary?.ticks[0];
            if (kind !== "percent" && !isValuationMetricKind(kind) && top != null && Number.isFinite(top) && top > 0) {
              return {
                autoscaleInfoProvider: () => ({
                  priceRange: { minValue: 0, maxValue: top },
                }),
              };
            }
            return {};
          };
          let seriesColorIdx = 0;
          for (const id of seriesOrder) {
            const kind = CHARTING_METRIC_KIND[id];
            const useLineSeries = chartingMetricUsesLineSeries(id, chartType);
            const barOnlySelected = chartingBarMetrics(selected, chartType);
            const shiftSec =
              !useLineSeries && chartType === "bars" && barOnlySelected.length > 1
                ? groupedBarShiftSeconds(id, barMetricOrder(barOnlySelected), stockFullWidthFixedBars)
                : 0;
            const data =
              useLineSeries && barBaseTimeByPeriodEnd
                ? seriesDataUniformPeriodTimes(ordered, id, barBaseTimeByPeriodEnd, shiftSec)
                : !useLineSeries && chartType === "bars" && barBaseTimeByPeriodEnd
                ? stockFullWidthFixedBars
                  ? seriesDataBarsStockFullWidth(
                      ordered,
                      id,
                      barBaseTimeByPeriodEnd,
                      shiftSec,
                      barMetricOrder(barOnlySelected),
                      stockInterGroupGapSlots,
                    )
                  : seriesDataBarsWithGapSlots(ordered, id, barBaseTimeByPeriodEnd, shiftSec)
                : chartType === "line" && barBaseTimeByPeriodEnd
                  ? seriesDataUniformPeriodTimes(ordered, id, barBaseTimeByPeriodEnd, shiftSec)
                  : seriesData(ordered, id, shiftSec);
            if (!data.length) continue;
            const scaleId = scaleIdForKind(kind);
            usedScales.add(scaleId);
            if (!useLineSeries) {
              const barColor = fundamentalsBarSolidAtIndex(seriesColorIdx);
              const barPoints = chartingPlotBarPointsForKind(data as ChartingBarSeriesPoint[], kind);
              barSeriesPointsRef.current.set(id, barPoints);
              barSeriesColorIdxRef.current.set(id, seriesColorIdx);
              const s = chart.addSeries(HistogramSeries, {
                ...chartingFundamentalsSeriesNoReferenceLines,
                ...fixedYAutoscaleForKind(kind),
                color: barColor,
                priceScaleId: scaleId,
                priceFormat: priceFormatForKind(kind),
                title: CHARTING_METRIC_LABEL[id],
              });
              const shouldAnimateBars =
                animateBars && !prefersReducedFundamentalsBarMotion() && ordered.length > 0;
              const initialBarPoints = shouldAnimateBars
                ? scaleBarPointsForEnter(
                    barPoints,
                    ordered.length,
                    0,
                    isTransparentChartingBarPoint,
                  )
                : barPoints;
              s.setData(
                chartingBarPointsToHistogramData(
                  initialBarPoints,
                  seriesColorIdx,
                  null,
                  screenshotPreviewMode,
                ),
              );
              seriesByMetricRef.current.set(id, s);
            } else {
              const lineColor = fundamentalsBarSolidAtIndex(seriesColorIdx);
              const s = chart.addSeries(LineSeries, {
                ...chartingFundamentalsLineSeriesOptions(lineColor),
                ...fixedYAutoscaleForKind(kind),
                priceScaleId: scaleId,
                priceFormat: priceFormatForKind(kind),
                title: CHARTING_METRIC_LABEL[id],
              });
              s.setData(chartingPlotLinePointsForKind(data as ChartingBarSeriesPoint[], kind));
              seriesByMetricRef.current.set(id, s);
            }
            seriesColorIdx += 1;
          }

          const scaleMarginTop = fundamentalsChartScaleMarginTop(chartType);
          const scaleOpts = {
            borderVisible: false,
            scaleMargins: {
              top: screenshotPreviewMode ? scaleMarginTop * 0.75 : scaleMarginTop,
              bottom:
                chartType === "bars"
                  ? FUNDAMENTALS_CHART_SCALE_MARGIN_BOTTOM_BARS
                  : FUNDAMENTALS_CHART_SCALE_MARGIN_BOTTOM_LINE,
            },
          };
          for (const sid of ["usd", "shares", "eps", "pct", "mult"]) {
            if (usedScales.has(sid)) {
              chart.priceScale(sid).applyOptions({ visible: false, ...scaleOpts });
            }
          }

          if (stockUsesUniformPeriodTimes) {
            layoutChartingTimeScale(chart, el.clientWidth, 0, barTimeScaleLayoutOptions);
          } else {
            chart.timeScale().fitContent();
          }

          const willAnimateBars =
            chartType === "bars" &&
            animateBars &&
            !prefersReducedFundamentalsBarMotion() &&
            ordered.length > 0 &&
            barSeriesPointsRef.current.size > 0;
          const willAnimateLine =
            chartType === "line" &&
            animateBars &&
            !prefersReducedFundamentalsBarMotion() &&
            ordered.length > 0;
          if (willAnimateBars) {
            barEnterElapsedMs = 0;
          }
          if (willAnimateLine) {
            lineEnterElapsedMs = 0;
            applyChartingLineRevealClip(lineChartRevealRef.current, 0);
          }

          const syncRoundedBarHoverPrimitive = () => {
            if (screenshotPreviewMode || chartType !== "bars" || !chartRef.current) return;
            const c = chartRef.current;
            const displayedByMetric = new Map<ChartingMetricId, ChartingBarSeriesPoint[]>();
            for (const [metricId, barPoints] of barSeriesPointsRef.current) {
              const displayed =
                Number.isFinite(barEnterElapsedMs) && barEnterElapsedMs < Number.POSITIVE_INFINITY
                  ? scaleBarPointsForEnter(
                      barPoints,
                      ordered.length,
                      barEnterElapsedMs,
                      isTransparentChartingBarPoint,
                    )
                  : barPoints;
              displayedByMetric.set(metricId, displayed);
            }
            const seriesOrderForBars = barMetricOrder(chartingBarMetrics(selected, chartType));
            roundedBarsPrimitiveRef.current?.setBars(
              computeRoundedBarDrawLayout(
                c,
                seriesByMetricRef.current,
                displayedByMetric,
                barSeriesColorIdxRef.current,
                hoveredBarPeriodRef.current,
              ),
              chartingGroupedHistogramBarWidthPx(
                c,
                ordered,
                seriesOrderForBars,
                barBaseTimeByPeriodEnd,
                stockFullWidthFixedBars,
                denseQuarterlyBars,
              ),
            );
          };

          const syncChartOverlays = () => {
            if (cancelled || !chartRef.current) return;
            const c = chartRef.current;
            const lineValueLabelsReady =
              !willAnimateLine || lineEnterElapsedMs >= Number.POSITIVE_INFINITY;
            if (
              stockFullWidthFixedBars &&
              ordered.length === 1 &&
              barBaseTimeByPeriodEnd
            ) {
              const seriesOrderForCenter =
                chartType === "bars"
                  ? barMetricOrder(chartingBarMetrics(selected, chartType))
                  : selected;
              centerChartingStockSinglePeriodPlot(c, () =>
                chartingPeriodCenterXPx(
                  c,
                  0,
                  ordered,
                  seriesOrderForCenter,
                  barBaseTimeByPeriodEnd,
                  stockFullWidthFixedBars,
                ),
              );
            }
            setPeriodAxisLabels(
              computePeriodAxisLabelsLayout(
                c,
                ordered,
                periodMode,
                chartType,
                selected,
                barBaseTimeByPeriodEnd,
                stockFullWidthFixedBars,
              ),
            );
            const yRefSeries = (() => {
              for (const id of seriesOrder) {
                const kind = CHARTING_METRIC_KIND[id];
                if (kind !== "percent" && !isValuationMetricKind(kind)) {
                  return seriesByMetricRef.current.get(id);
                }
              }
              for (const id of seriesOrder) {
                if (CHARTING_METRIC_KIND[id] === "percent") {
                  return seriesByMetricRef.current.get(id);
                }
              }
              return seriesByMetricRef.current.values().next().value;
            })();
            const yPercentRefSeries = (() => {
              for (const id of seriesOrder) {
                if (CHARTING_METRIC_KIND[id] === "percent") {
                  return seriesByMetricRef.current.get(id);
                }
              }
              return undefined;
            })();
            const yValuationRefSeries = (() => {
              for (const id of seriesOrder) {
                if (isValuationMetricKind(CHARTING_METRIC_KIND[id])) {
                  return seriesByMetricRef.current.get(id);
                }
              }
              return undefined;
            })();
            setYGridTickTopsPx(
              chartAxes.primary
                ? computeYGridTickTopsPx(yRefSeries, chartAxes.primary.ticks)
                : chartAxes.percent
                  ? computeYGridTickTopsPx(yPercentRefSeries, chartAxes.percent.ticks)
                  : null,
            );
            setYPercentGridTickTopsPx(
              chartAxes.percent
                ? computeYGridTickTopsPx(yPercentRefSeries, chartAxes.percent.ticks)
                : null,
            );
            setYValuationGridTickTopsPx(
              chartAxes.valuation
                ? computeYGridTickTopsPx(yValuationRefSeries, chartAxes.valuation.ticks)
                : null,
            );
            if (chartType === "line") {
              roundedBarsPrimitiveRef.current?.setBars([], 0);
              setLinePointMarkers(
                computeLinePointMarkersLayout(
                  c,
                  seriesByMetricRef.current,
                  ordered,
                  selected,
                  barBaseTimeByPeriodEnd,
                  selected,
                  chartType,
                ),
              );
              setBarValueLabels(
                lineValueLabelsReady
                  ? computeLineValueLabelsLayout(
                      c,
                      seriesByMetricRef.current,
                      ordered,
                      selected,
                      barBaseTimeByPeriodEnd,
                      selected,
                      chartType,
                    )
                  : [],
              );
              setLineEndBadges(
                computeLineEndBadgeLayout(
                  chartType,
                  seriesByMetricRef.current,
                  ordered,
                  selected,
                  chartPlotHeight,
                  barBaseTimeByPeriodEnd,
                ),
              );
              return;
            }
            if (chartType === "bars") {
              setLineEndBadges([]);
              syncRoundedBarHoverPrimitive();
              const barValueLabelsReady =
                !animateBars ||
                prefersReducedFundamentalsBarMotion() ||
                barEnterElapsedMs >= Number.POSITIVE_INFINITY;
              const valuationLineMetrics = chartingValuationLineMetrics(selected, chartType);
              const barLabels =
                barValueLabelsReady
                  ? computeBarValueLabelsLayout(
                      c,
                      seriesByMetricRef.current,
                      ordered,
                      selected,
                      barBaseTimeByPeriodEnd,
                      stockFullWidthFixedBars,
                    )
                  : [];
              const valuationLineLabels =
                barValueLabelsReady && valuationLineMetrics.length > 0
                  ? computeLineValueLabelsLayout(
                      c,
                      seriesByMetricRef.current,
                      ordered,
                      valuationLineMetrics,
                      barBaseTimeByPeriodEnd,
                      selected,
                      chartType,
                    )
                  : [];
              setBarValueLabels([...barLabels, ...valuationLineLabels]);
              setLinePointMarkers(
                valuationLineMetrics.length > 0
                  ? computeLinePointMarkersLayout(
                      c,
                      seriesByMetricRef.current,
                      ordered,
                      valuationLineMetrics,
                      barBaseTimeByPeriodEnd,
                      selected,
                      chartType,
                    )
                  : [],
              );
              return;
            }
            setLineEndBadges([]);
            setBarValueLabels([]);
            setLinePointMarkers([]);
          };
          if (willAnimateBars || willAnimateLine) {
            setBarValueLabels([]);
          }

          requestAnimationFrame(() => {
            if (cancelled) return;
            requestAnimationFrame(syncChartOverlays);
          });

          if (willAnimateBars) {
            cancelBarEnterAnim = runFundamentalsBarEnterAnimation({
              periodCount: ordered.length,
              onFrame: (elapsedMs) => {
                if (cancelled) return;
                syncAnimatedHistogramBars(elapsedMs);
              },
              onComplete: () => {
                if (cancelled) return;
                barEnterElapsedMs = Number.POSITIVE_INFINITY;
                applyBarHoverDimming(hoveredBarPeriodRef.current);
                syncChartOverlays();
              },
            });
          }

          if (willAnimateLine) {
            cancelLineEnterAnim = runFundamentalsBarEnterAnimation({
              periodCount: 1,
              onFrame: (elapsedMs) => {
                if (cancelled) return;
                lineEnterElapsedMs = elapsedMs;
                applyChartingLineRevealClip(
                  lineChartRevealRef.current,
                  fundamentalsBarEnterProgress(0, 1, elapsedMs),
                );
              },
              onComplete: () => {
                if (cancelled) return;
                lineEnterElapsedMs = Number.POSITIVE_INFINITY;
                applyChartingLineRevealClip(lineChartRevealRef.current, 1);
                syncChartOverlays();
              },
            });
          }

          onVisibleRangeChange = () => {
            requestAnimationFrame(syncChartOverlays);
          };
          chart.timeScale().subscribeVisibleLogicalRangeChange(onVisibleRangeChange);

          const applyBarHoverDimming = (periodIndex: number | null) => {
            if (chartType !== "bars" || hoveredBarPeriodRef.current === periodIndex) return;
            hoveredBarPeriodRef.current = periodIndex;
            for (const [metricId, barPoints] of barSeriesPointsRef.current) {
              const s = seriesByMetricRef.current.get(metricId);
              if (!s) continue;
              const ci = barSeriesColorIdxRef.current.get(metricId) ?? 0;
              const displayed =
                Number.isFinite(barEnterElapsedMs) && barEnterElapsedMs < Number.POSITIVE_INFINITY
                  ? scaleBarPointsForEnter(
                      barPoints,
                      ordered.length,
                      barEnterElapsedMs,
                      isTransparentChartingBarPoint,
                    )
                  : barPoints;
              s.setData(
                chartingBarPointsToHistogramData(displayed, ci, periodIndex, screenshotPreviewMode),
              );
            }
            syncRoundedBarHoverPrimitive();
          };

          const syncAnimatedHistogramBars = (elapsedMs: number) => {
            if (chartType !== "bars") return;
            barEnterElapsedMs = elapsedMs;
            const hovered = hoveredBarPeriodRef.current;
            for (const [metricId, barPoints] of barSeriesPointsRef.current) {
              const s = seriesByMetricRef.current.get(metricId);
              if (!s) continue;
              const ci = barSeriesColorIdxRef.current.get(metricId) ?? 0;
              const displayed = scaleBarPointsForEnter(
                barPoints,
                ordered.length,
                elapsedMs,
                isTransparentChartingBarPoint,
              );
              s.setData(
                chartingBarPointsToHistogramData(displayed, ci, hovered, screenshotPreviewMode),
              );
            }
            syncChartOverlays();
          };

          const onCrosshairMove = (param: MouseEventParams) => {
            if (!param.point || param.point.x < 0) {
              applyBarHoverDimming(null);
              hoverBandPrimitiveRef.current?.setBand(null, null);
              if (hoverRafRef.current) cancelAnimationFrame(hoverRafRef.current);
              hoverRafRef.current = requestAnimationFrame(() => setHover(null));
              return;
            }

            const x = param.point.x;
            const pointerY = param.point.y ?? 0;

            const seriesOrder = chartType === "bars" ? barMetricOrder(chartingBarMetrics(selected, chartType)) : selected;

            let row: ChartingSeriesPoint | null = null;
            let stockPeriodIndex = -1;
            let lineSnapX: number | null = null;

            if (chartType === "line") {
              if (stockUsesUniformPeriodTimes && barBaseTimeByPeriodEnd) {
                const picked = pickChartingPeriodAtX(
                  chart,
                  x,
                  ordered,
                  seriesOrder,
                  barBaseTimeByPeriodEnd,
                  stockFullWidthFixedBars,
                );
                if (!picked) {
                  applyBarHoverDimming(null);
                  hoverBandPrimitiveRef.current?.setBand(null, null);
                  if (hoverRafRef.current) cancelAnimationFrame(hoverRafRef.current);
                  hoverRafRef.current = requestAnimationFrame(() => setHover(null));
                  return;
                }
                row = picked.row;
                stockPeriodIndex = picked.index;
                lineSnapX =
                  chartingPeriodCenterXPx(
                    chart,
                    picked.index,
                    ordered,
                    seriesOrder,
                    barBaseTimeByPeriodEnd,
                    stockFullWidthFixedBars,
                  ) ?? null;
              } else {
                const picked = pickChartingLinePeriodAtX(chart, x, ordered);
                if (!picked) {
                  applyBarHoverDimming(null);
                  hoverBandPrimitiveRef.current?.setBand(null, null);
                  if (hoverRafRef.current) cancelAnimationFrame(hoverRafRef.current);
                  hoverRafRef.current = requestAnimationFrame(() => setHover(null));
                  return;
                }
                row = picked.row;
                lineSnapX = picked.snapX;
              }
            } else if (param.time === undefined) {
              applyBarHoverDimming(null);
              hoverBandPrimitiveRef.current?.setBand(null, null);
              if (hoverRafRef.current) cancelAnimationFrame(hoverRafRef.current);
              hoverRafRef.current = requestAnimationFrame(() => setHover(null));
              return;
            } else {
              const rawTime = param.time as UTCTimestamp;
              const timeKey = typeof rawTime === "number" && Number.isFinite(rawTime) ? rawTime : null;
              if (timeKey == null) {
                applyBarHoverDimming(null);
                hoverBandPrimitiveRef.current?.setBand(null, null);
                if (hoverRafRef.current) cancelAnimationFrame(hoverRafRef.current);
                hoverRafRef.current = requestAnimationFrame(() => setHover(null));
                return;
              }

            if (chartType === "bars" && stockFullWidthFixedBars && barBaseTimeByPeriodEnd) {
              const picked = pickChartingPeriodAtX(
                chart,
                x,
                ordered,
                seriesOrder,
                barBaseTimeByPeriodEnd,
                stockFullWidthFixedBars,
              );
              if (!picked) {
                applyBarHoverDimming(null);
                hoverBandPrimitiveRef.current?.setBand(null, null);
                if (hoverRafRef.current) cancelAnimationFrame(hoverRafRef.current);
                hoverRafRef.current = requestAnimationFrame(() => setHover(null));
                return;
              }
              row = picked.row;
              stockPeriodIndex = picked.index;
            } else {
              row = groupedTimeToRow.get(timeKey) ?? null;
              if (!row) {
                applyBarHoverDimming(null);
                hoverBandPrimitiveRef.current?.setBand(null, null);
                if (hoverRafRef.current) cancelAnimationFrame(hoverRafRef.current);
                hoverRafRef.current = requestAnimationFrame(() => setHover(null));
                return;
              }
            }
            }

            const timeKey =
              chartType === "line" && row
                ? barBaseTimeByPeriodEnd?.get(row.periodEnd) ??
                  chartingLinePeriodTimeSec(row, ordered)
                : typeof param.time === "number" && Number.isFinite(param.time)
                  ? (param.time as number)
                  : null;
            if (chartType === "bars") {
              let focusPeriodIndex = stockPeriodIndex;
              if (focusPeriodIndex < 0 && row) {
                focusPeriodIndex = ordered.findIndex((r) => r.periodEnd === row.periodEnd);
              }
              applyBarHoverDimming(focusPeriodIndex >= 0 ? focusPeriodIndex : null);
            }
            const periodLabel = row
              ? formatChartingPeriodLabel(row.periodEnd, periodMode)
              : timeKey != null
                ? String(timeKey)
                : "";
            const rows: Array<{ id: ChartingMetricId; label: string; value: string; color: string }> = [];
            for (const id of selected) {
              let v: number | null = null;
              if (row) {
                v = rowValue(row, id);
              } else {
                const series = seriesByMetricRef.current.get(id);
                if (series) {
                  const rawPoint = param.seriesData.get(series);
                  v =
                    rawPoint &&
                    typeof rawPoint === "object" &&
                    rawPoint !== null &&
                    "value" in rawPoint &&
                    typeof (rawPoint as { value: unknown }).value === "number"
                      ? (rawPoint as { value: number }).value
                      : null;
                  // Series data is in plot space (percent points); table formatters take decimal ratios.
                  if (v != null && CHARTING_METRIC_KIND[id] === "percent") v /= 100;
                }
              }
              const ci = seriesOrder.indexOf(id);
              rows.push({
                id,
                label: CHARTING_METRIC_LABEL[id],
                value: formatChartingTableCell(CHARTING_METRIC_KIND[id], v),
                color: fundamentalsBarSolidAtIndex(ci >= 0 ? ci : 0),
              });
            }

            let bandLeft = 0;
            let bandWidth = 0;
            const yRefSeries = seriesByMetricRef.current.values().next().value;
            const hoverVert = chartingHoverBandVerticalRangePx(
              yRefSeries,
              chartAxes.primary?.ticks ?? chartAxes.percent?.ticks,
            );
            const applyHoverBand = (x0: number, x1: number) => {
              hoverBandPrimitiveRef.current?.setBand(x0, x1, hoverVert?.y0 ?? null, hoverVert?.y1 ?? null);
            };
            if (chartType === "line") {
              hoverBandPrimitiveRef.current?.setBand(null, null);
            } else if (chartType === "bars" && stockFullWidthFixedBars && barBaseTimeByPeriodEnd && stockPeriodIndex >= 0) {
              const barBand = chartingPeriodBarHighlightRange(
                chart,
                stockPeriodIndex,
                ordered,
                seriesOrder,
                barBaseTimeByPeriodEnd,
                stockFullWidthFixedBars,
                "periodColumn",
              );
              if (barBand) {
                bandLeft = barBand.x0;
                bandWidth = barBand.x1 - barBand.x0;
                applyHoverBand(barBand.x0, barBand.x1);
              } else {
                hoverBandPrimitiveRef.current?.setBand(null, null);
              }
            } else if (chartType === "bars") {
              const ts = chart.timeScale();
              const barSpacing = ts.options().barSpacing;
              const idsForBars = seriesOrder;
              const baseMs =
                row?.periodEnd
                  ? Date.parse(row.periodEnd.includes("T") ? row.periodEnd : `${row.periodEnd}T12:00:00.000Z`)
                  : NaN;
              const baseSec = Number.isFinite(baseMs) ? Math.floor(baseMs / 1000) : null;
              const barMetricCount = chartingBarMetrics(selected, chartType).length;
              const centerTime =
                chartType === "bars" && barMetricCount > 1 && baseSec != null && row
                  ? (baseSec as UTCTimestamp)
                  : null;
              const centerX = centerTime != null ? ts.timeToCoordinate(centerTime) : null;
              const bandCenterX = Number.isFinite(centerX ?? NaN) ? (centerX as number) : x;
              bandWidth =
                chartType === "bars" && barMetricCount > 1
                  ? Math.max(36, barSpacing * Math.max(1, idsForBars.length))
                  : Math.max(24, barSpacing);
              bandLeft = Math.max(0, bandCenterX - bandWidth / 2);
              applyHoverBand(bandLeft, bandLeft + bandWidth);
            }

            const plotW = Math.max(1, el.clientWidth);
            const hoverAnchorX = lineSnapX ?? x;
            const { anchorX, side } = computeFundamentalsChartTooltipPlacement(hoverAnchorX, plotW);
            const lineHoverDot =
              chartType === "line" && row && lineSnapX != null
                ? chartingLineHoverDotAtPeriod(
                    row,
                    seriesOrder,
                    seriesByMetricRef.current,
                    lineSnapX,
                    pointerY,
                  )
                : null;
            const hoverY = lineHoverDot?.topPx ?? pointerY;

            if (hoverRafRef.current) cancelAnimationFrame(hoverRafRef.current);
            hoverRafRef.current = requestAnimationFrame(() => {
              setHover({
                anchorX,
                y: hoverY,
                side,
                periodLabel,
                rows,
                bandLeft,
                bandWidth,
                lineHoverDot,
              });
            });
          };

          chart.subscribeCrosshairMove(onCrosshairMove);

          resizeObserver = new ResizeObserver(() => {
            const rw = el.clientWidth;
            if (rw <= 0 || !chartRef.current) return;
            if (rw === lastPlotWidthPx) return;
            lastPlotWidthPx = rw;
            chartRef.current.resize(rw, chartPlotHeight);
            const c = chartRef.current;
            if (stockUsesUniformPeriodTimes) {
              layoutChartingTimeScale(c, rw, 0, barTimeScaleLayoutOptions);
              if (chartType === "bars" && !stockFullWidthFixedBars && !isFullPageCharting) {
                applySparseHistogramVisiblePadding(c, ordered, chartType, timeRange, ordered.length);
              }
            } else {
              c.timeScale().fitContent();
            }
            requestAnimationFrame(syncChartOverlays);
          });
          resizeObserver.observe(el);
          chart.resize(el.clientWidth, chartPlotHeight);
          if (stockUsesUniformPeriodTimes) {
            layoutChartingTimeScale(chart, el.clientWidth, 0, barTimeScaleLayoutOptions);
            if (chartType === "bars" && !stockFullWidthFixedBars && !isFullPageCharting) {
              applySparseHistogramVisiblePadding(chart, ordered, chartType, timeRange, ordered.length);
            }
          } else {
            chart.timeScale().fitContent();
          }
        });
      });
    };

      mountChart();

      chartPlotCleanupRef.current = () => {
        cancelled = true;
        cancelBarEnterAnim?.();
        cancelBarEnterAnim = null;
        cancelLineEnterAnim?.();
        cancelLineEnterAnim = null;
        applyChartingLineRevealClip(lineChartRevealRef.current, 1);
        resizeObserver?.disconnect();
        resizeObserver = null;
        if (chartRef.current) {
          if (onVisibleRangeChange) {
            chartRef.current.timeScale().unsubscribeVisibleLogicalRangeChange(onVisibleRangeChange);
          }
          chartRef.current.remove();
          chartRef.current = null;
        }
        seriesByMetricRef.current = new Map();
        barSeriesPointsRef.current = new Map();
        barSeriesColorIdxRef.current = new Map();
        hoveredBarPeriodRef.current = null;
        hoverBandPrimitiveRef.current?.setBand(null, null);
        hoverBandPrimitiveRef.current = null;
        roundedBarsPrimitiveRef.current?.setBars([], 0);
        roundedBarsPrimitiveRef.current = null;
        if (hoverRafRef.current) cancelAnimationFrame(hoverRafRef.current);
        setHover(null);
        setLineEndBadges([]);
        setBarValueLabels([]);
        setLinePointMarkers([]);
        setPeriodAxisLabels([]);
        setYGridTickTopsPx(null);
        setYPercentGridTickTopsPx(null);
        setYValuationGridTickTopsPx(null);
      };
    },
    [chartMountDepsKey],
  );

  useEffect(() => {
    return () => chartPlotCleanupRef.current?.();
  }, []);

  const empty = !loading && !drawdownOnly && (!points || points.length === 0);
  const noMetricData = !loading && !empty && !canPlot && !drawdownOnly;
  const hasMetricSelection = selected.length > 0;
  const showStockTabMetricEmptyState = stockTabStartsEmptyMetrics && !hasMetricSelection;

  const metricChipColorById = useMemo(() => {
    const seriesOrder = chartingSeriesRenderOrder(selected, chartType);
    const m = new Map<ChartingMetricId, string>();
    let idx = 0;
    for (const id of seriesOrder) {
      m.set(id, fundamentalsBarSolidAtIndex(idx));
      idx += 1;
    }
    return m;
  }, [chartType, selected]);

  const removeCompanyFromRail = useCallback(() => {
    router.push(buildStandaloneChartPath(pathRoute, [], selected));
  }, [router, pathRoute, selected]);

  useRegisterChartingCompanyRail(
    {
      openMetricPicker,
      openCompanyPicker,
      metricAddDisabled: false,
      companyAddDisabled: selected.length === 0,
      companies: useRailMetricPicker
        ? [{ ticker, removeDisabled: metricControlsPlacement === "legend" }]
        : undefined,
      metrics: useRailMetricPicker
        ? selected.map((id) => ({
            id,
            label: CHARTING_METRIC_LABEL[id],
            color: metricChipColorById.get(id) ?? resolveFsColor("--fs-accent"),
            showBarValues: isBarValuesVisible(id),
          }))
        : undefined,
      onRemoveCompany:
        useRailMetricPicker && metricControlsPlacement !== "legend"
          ? removeCompanyFromRail
          : undefined,
      onRemoveMetric: useRailMetricPicker
        ? (metricId: string) => removeMetric(metricId as ChartingMetricId)
        : undefined,
      onShowBarValuesChange: useRailMetricPicker
        ? (metricId, next) => setBarValuesVisibleForMetric(metricId as ChartingMetricId, next)
        : undefined,
    },
    useRailMetricPicker,
  );

  const addMetricPicker = hideMetricPicker ? null : (
    <div ref={pickerWrapRef} className={useRailMetricPicker ? "sr-only" : undefined}>
      {!useRailMetricPicker ? (
        <button
          ref={pickerButtonRef}
          type="button"
          onClick={() => {
            setPickerOpen((o) => {
              if (o) setPickerQuery("");
              return !o;
            });
          }}
          className={cn(
            showStockTabMetricEmptyState
              ? secondaryOutlineButtonClassName
              : secondaryFillButtonClassName,
            !showStockTabMetricEmptyState &&
              metricControlsInLegend &&
              "h-6 gap-1.5 rounded-[8px] px-3 text-[12px] font-medium leading-none",
          )}
        >
          <Plus className="h-4 w-4 shrink-0" strokeWidth={2} aria-hidden />
          Add Metric
        </button>
      ) : null}
      {pickerOpen ? (
        <TopbarDropdownPortal
          open={pickerOpen}
          anchorRef={useRailMetricPicker ? metricAddAnchorRef : pickerButtonRef}
          ref={pickerMenuPortalRef}
          align="auto"
          placement={useRailMetricPicker ? "below" : "auto"}
          className="w-[min(calc(100vw-2rem),520px)]"
          onRequestClose={() => {
            setPickerOpen(false);
            setPickerQuery("");
          }}
        >
          <ChartingMetricPickerMenu
            excludeMetricIds={selected}
            allowedMetricIds={availableInRange}
            query={pickerQuery}
            onQueryChange={setPickerQuery}
            onPick={addMetric}
            searchInputRef={pickerInputRef}
            emptySearchMessage="No metrics match"
            emptyDefaultMessage="No additional metrics for this range"
          />
        </TopbarDropdownPortal>
      ) : null}
    </div>
  );

  const companyTable =
    canPlot && !screenshotPreviewMode ? (
      <ChartingIndividualCompanyTable
        ordered={ordered}
        selected={selected}
        periodMode={periodMode}
        timeRange={timeRange}
        ticker={ticker}
        metricColors={metricChipColorById}
        isBarValuesVisible={isBarValuesVisible}
        onShowBarValuesChange={setBarValuesVisibleForMetric}
        hideMetricSettings={useRailMetricPicker || metricControlsInLegend}
      />
    ) : null;

  const wrapChartCard = (node: ReactNode) =>
    chartCard && !screenshotPreviewMode ? (
      <div className={cn("space-y-5 p-4 sm:p-5", MOBILE_ELEVATED_CARD_CLASS)}>{node}</div>
    ) : (
      node
    );

  return (
    <>
      {!screenshotPreviewMode ? (
        <DataFetchTopLoader active={loading && hasMetricSelection} />
      ) : null}
      <div
        className={cn(
          useRailMetricPicker && !screenshotPreviewMode ? "flex flex-col gap-5" : undefined,
        )}
      >
      {useRailMetricPicker && !screenshotPreviewMode ? (
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:gap-2">
          <h2 className="min-w-0 shrink-0 text-2xl font-semibold leading-9 tracking-tight text-fg sm:flex-1">
            {workspaceTitle}
          </h2>
          <div className="flex min-w-0 flex-wrap items-center gap-2 sm:flex-nowrap sm:justify-end sm:overflow-x-auto sm:pb-0.5">
            <div className="flex shrink-0 flex-nowrap items-center gap-2">
              {!hidePeriodTimeRangeControls && chartType !== "line" ? (
                <TabSwitcher
                  size="sm"
                  options={PERIOD_TAB_OPTIONS}
                  value={periodMode}
                  onChange={setPeriodMode}
                  aria-label="Reporting period"
                />
              ) : null}
              <ChartingVisualSwitcher value={chartType} onChange={handleChartTypeChange} />
            </div>
            {!hidePeriodTimeRangeControls ? (
              <div className="shrink-0">
                <TabSwitcher
                  className="inline-flex w-max min-w-0 flex-nowrap"
                  size="sm"
                  options={timeRangeTabOptions}
                  value={timeRange}
                  onChange={(next) => {
                    setTimeRange(next);
                  }}
                  aria-label="Time range"
                />
              </div>
            ) : null}
            {enableScreenshotDownload ? (
              <button
                type="button"
                onClick={handleOpenDownload}
                disabled={loading || empty || noMetricData || showStockTabMetricEmptyState}
                className={cn(topbarSquircleIconClass, "disabled:cursor-not-allowed disabled:opacity-40")}
                aria-label="Download chart"
              >
                <Download className="h-5 w-5" strokeWidth={1.75} aria-hidden />
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => {
                if (metricControlsPlacement === "legend") {
                  setSelected([]);
                  onSelectedMetricsChange?.([]);
                  return;
                }
                router.replace(buildStandaloneChartPath(pathRoute, [], []), { scroll: false });
              }}
              disabled={metricControlsPlacement === "legend" && selected.length === 0}
              className={cn(topbarSquircleIconClass, "disabled:cursor-not-allowed disabled:opacity-40")}
              aria-label="Clear companies and metrics"
            >
              <RefreshCw className="h-5 w-5" strokeWidth={1.75} aria-hidden />
            </button>
          </div>
        </div>
      ) : null}
      <div className={cn(useRailMetricPicker && "flex items-start gap-5")}>
      <div
        className={cn(
          "min-w-0",
          useRailMetricPicker && "flex-1",
          screenshotPreviewMode
            ? "space-y-1"
            : useRailMetricPicker
              ? undefined
              : "space-y-5",
        )}
      >
      {wrapChartCard(
      <>
      {!screenshotPreviewMode ? (
      useRailMetricPicker ? (
        <div className="sr-only">
          {addMetricPicker}
          {selected.length > 0 && fullPageCompanyAddSlot ? fullPageCompanyAddSlot : null}
        </div>
      ) : (
      <div className="flex flex-col gap-5">
        {!hideToolbar ? (
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:gap-2">
          {workspaceTitle.trim() ? (
            <h2 className={cn("min-w-0 shrink-0 sm:flex-1", STOCK_OVERVIEW_SECTION_HEADING_CLASS)}>
              {workspaceTitle}
            </h2>
          ) : (
            <div className="min-w-0 flex-1" aria-hidden />
          )}
          {!showStockTabMetricEmptyState ? (
          <div className="flex min-w-0 flex-wrap items-center gap-2 sm:flex-nowrap sm:justify-end sm:overflow-x-auto sm:pb-0.5">
            <div className="flex shrink-0 flex-nowrap items-center gap-2">
              {!hidePeriodTimeRangeControls && chartType !== "line" ? (
                <TabSwitcher
                  size="sm"
                  options={PERIOD_TAB_OPTIONS}
                  value={periodMode}
                  onChange={setPeriodMode}
                  aria-label="Reporting period"
                />
              ) : null}
              <ChartingVisualSwitcher value={chartType} onChange={handleChartTypeChange} />
            </div>
            {!hidePeriodTimeRangeControls ? (
              <div className="shrink-0">
                <TabSwitcher
                  className="inline-flex w-max min-w-0 flex-nowrap"
                  size="sm"
                  options={timeRangeTabOptions}
                  value={timeRange}
                  onChange={(next) => {
                    setTimeRange(next);
                  }}
                  aria-label="Time range"
                />
              </div>
            ) : null}
            {enableScreenshotDownload ? (
              <button
                type="button"
                onClick={handleOpenDownload}
                disabled={loading || empty || noMetricData || showStockTabMetricEmptyState}
                className={cn(topbarSquircleIconClass, "disabled:cursor-not-allowed disabled:opacity-40")}
                aria-label="Download chart"
              >
                <Download className="h-5 w-5" strokeWidth={1.75} aria-hidden />
              </button>
            ) : null}
            {isFigmaToolbar ? (
              <button
                type="button"
                onClick={() => router.replace(buildStandaloneChartPath(pathRoute, [], []), { scroll: false })}
                className={topbarSquircleIconClass}
                aria-label="Clear companies and metrics"
              >
                <RefreshCw className="h-5 w-5" strokeWidth={1.75} aria-hidden />
              </button>
            ) : null}
          </div>
          ) : null}
        </div>
        ) : null}

        {!metricControlsInLegend || fullPageCompanyChipSlot ? (
          <div className="flex flex-wrap items-center gap-2">
            {!metricControlsInLegend
              ? selected.map((id) => (
                  <div
                    key={id}
                    className={cn("order-1", whiteSurfaceChipShellClass)}
                  >
                    <span className={cn(whiteSurfaceChipLabelClass, whiteSurfaceChipDividerClass)}>
                      <span className="truncate">{CHARTING_METRIC_LABEL[id]}</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => removeMetric(id)}
                      disabled={selected.length <= 1}
                      className={cn(
                        whiteSurfaceChipRemoveClass,
                        "disabled:pointer-events-none disabled:opacity-30",
                      )}
                      aria-label={`Remove ${CHARTING_METRIC_LABEL[id]}`}
                    >
                      <X className="h-5 w-5" strokeWidth={1.5} aria-hidden />
                    </button>
                  </div>
                ))
              : null}
            {!metricControlsInLegend ? <div className="order-2">{addMetricPicker}</div> : null}
            {fullPageCompanyChipSlot ? <div className="order-3">{fullPageCompanyChipSlot}</div> : null}
            {selected.length > 0 && fullPageCompanyAddSlot ? (
              <div className="order-4">{fullPageCompanyAddSlot}</div>
            ) : null}
          </div>
        ) : null}
      </div>
      )
      ) : null}

      <div className={cn(useRailMetricPicker && !screenshotPreviewMode && "space-y-5")}>
      {showStockTabMetricEmptyState ? (
        <Empty variant="plain" className="min-h-[min(50vh,420px)] w-full">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <LineChart className="h-6 w-6" strokeWidth={1.75} aria-hidden />
            </EmptyMedia>
            <EmptyTitle>Add a metric to begin charting</EmptyTitle>
            <EmptyDescription className="max-w-md">
              Choose revenue, net income, or another fundamental to display on the chart.
            </EmptyDescription>
          </EmptyHeader>
          {/* Rail + button owns metric pick on desktop — avoid the legacy centered CTA flash. */}
          {!useRailMetricPicker ? <EmptyContent>{addMetricPicker}</EmptyContent> : null}
        </Empty>
      ) : drawdownOnly ? (
        <StockDrawdownChartPanel ticker={ticker} height={chartHeight} />
      ) : loading ? (
        <ChartLoadingIndicator
          minHeightPx={chartHeight}
          className="min-h-[min(50vh,420px)]"
        />
      ) : empty ? (
        <p className="max-w-md text-[14px] leading-6 text-fg-muted">
          Financial statement data isn&apos;t available for this symbol.
        </p>
      ) : (
        <>
          {noMetricData ? (
            <p className="max-w-md text-[14px] leading-6 text-fg-muted">
              No series data for the selected metrics on this symbol.
            </p>
          ) : useFundamentalsLineChart ? (
            <ChartingFundamentalsLineChart
              metricIds={selected}
              points={lineChartPoints}
              lineTimeRange={fundamentalsLineTimeRange}
              displayOptions={lineDisplayOptions}
              height={chartHeight}
              animateBarsOnAppear={animateBars}
              metricColors={metricChipColorById}
            />
          ) : (
            <div className="w-full min-w-0 overflow-visible" style={{ height: chartHeight }}>
              <div className="flex min-h-0 w-full overflow-visible" style={{ height: chartPlotHeight }}>
                <div
                  className="relative min-h-0 min-w-0 flex-1 overflow-visible"
                  style={{ backgroundColor: "var(--fs-chart-plot-bg)" }}
                >
                  <div className="pointer-events-none absolute inset-0 z-0" aria-hidden>
                    <div className={cn("absolute inset-0", CHART_PLOT_DOTS_PATTERN_CLASS)} />
                    {(() => {
                      // $0 baseline only — tick grids removed (dots backdrop); use full-pane coords
                      // so the line stays aligned with Y-axis labels (not the old inset band).
                      const zeroTop =
                        yGridTickTopsPx != null && yGridTickTopsPx.length > 0
                          ? yGridTickTopsPx[yGridTickTopsPx.length - 1]
                          : null;
                      if (zeroTop == null || !Number.isFinite(zeroTop)) return null;
                      return (
                        <div
                          className="absolute inset-x-0 border-t"
                          style={{
                            top: zeroTop,
                            borderColor: CHART_BASELINE_COLOR,
                          }}
                        />
                      );
                    })()}
                  </div>
                  <div ref={lineChartRevealRef} className="absolute inset-0 z-[2]">
                    <div ref={chartPlotRef} className="h-full w-full" />
                    {chartType === "line" && visibleBarValueLabels.length > 0
                      ? visibleBarValueLabels.map((b) => (
                          <div
                            key={b.key}
                            className="pointer-events-none absolute z-[15] max-w-[5.5rem] -translate-x-1/2 -translate-y-full text-center"
                            style={{
                              left: b.leftPx,
                              top: b.topPx,
                            }}
                            title={b.text}
                          >
                            <span
                              className={cn(
                                "truncate text-[11px] font-semibold leading-none tabular-nums text-fg",
                                !screenshotPreviewMode && "fundamentals-bar-value-label-in",
                              )}
                              style={{
                                animationDelay: screenshotPreviewMode
                                  ? undefined
                                  : `${b.periodIndex * FUNDAMENTALS_BAR_VALUE_LABEL_STAGGER_MS}ms`,
                                textShadow: "var(--fs-chart-value-label-shadow)",
                              }}
                            >
                              {b.text}
                            </span>
                          </div>
                        ))
                      : null}
                    {chartType === "line" && hover?.lineHoverDot ? (
                      <div
                        className="pointer-events-none absolute z-[11] rounded-full"
                        style={{
                          left: hover.lineHoverDot.leftPx,
                          top: hover.lineHoverDot.topPx,
                          width: CHARTING_LINE_HOVER_HALO_RADIUS_PX * 2,
                          height: CHARTING_LINE_HOVER_HALO_RADIUS_PX * 2,
                          backgroundColor: CHARTING_LINE_HOVER_HALO_BG,
                          transform: "translate(-50%, -50%)",
                        }}
                        aria-hidden
                      />
                    ) : null}
                    {chartType === "line" && visibleLineEndBadges.length > 0
                      ? visibleLineEndBadges.map((b) => (
                          <div
                            key={`line-end-${b.id}`}
                            className="pointer-events-none absolute right-2 z-[15] max-w-[min(40%,9rem)] truncate rounded-full px-2.5 py-1 text-[11px] font-semibold tabular-nums leading-none text-white shadow-[0px_1px_2px_0px_rgba(var(--fs-shadow-rgb),var(--fs-shadow-a-12))]"
                            style={{
                              top: b.topPx,
                              transform: "translateY(-50%)",
                              backgroundColor: b.color,
                            }}
                            title={`Latest ${CHARTING_METRIC_LABEL[b.id]}: ${b.text}`}
                          >
                            {b.text}
                          </div>
                        ))
                      : null}
                  </div>
                  {chartType === "bars" && visibleBarOnlyValueLabels.length > 0
                    ? visibleBarOnlyValueLabels.map((b) => (
                        <div
                          key={b.key}
                          className="pointer-events-none absolute z-[15] max-w-[5.5rem] -translate-x-1/2 -translate-y-full text-center"
                          style={{
                            left: b.leftPx,
                            top: b.topPx,
                          }}
                          title={b.text}
                        >
                          <span
                            className={cn(
                              "truncate text-[11px] font-semibold leading-none tabular-nums text-fg",
                              !screenshotPreviewMode && "fundamentals-bar-value-label-in",
                            )}
                            style={{
                              animationDelay: screenshotPreviewMode
                                ? undefined
                                : `${b.periodIndex * FUNDAMENTALS_BAR_VALUE_LABEL_STAGGER_MS}ms`,
                              textShadow: "var(--fs-chart-value-label-shadow)",
                            }}
                          >
                            {b.text}
                          </span>
                        </div>
                      ))
                    : null}
                  {hasValuationLineOverlays && visibleValuationLineValueLabels.length > 0
                    ? visibleValuationLineValueLabels.map((b) => (
                        <div
                          key={b.key}
                          className="pointer-events-none absolute z-[15] max-w-[5.5rem] -translate-x-1/2 -translate-y-full text-center"
                          style={{
                            left: b.leftPx,
                            top: b.topPx,
                          }}
                          title={b.text}
                        >
                          <span
                            className="truncate text-[11px] font-semibold leading-none tabular-nums text-fg"
                            style={{
                              textShadow: "var(--fs-chart-value-label-shadow)",
                            }}
                          >
                            {b.text}
                          </span>
                        </div>
                      ))
                    : null}
                  {hover ? (
                    <>
                      <div
                        className={FUNDAMENTALS_CHART_TOOLTIP_CLASS}
                        style={{
                          left: `clamp(8px, ${hover.anchorX}px, calc(100% - 8px))`,
                          top: hover.y,
                          transform:
                            hover.side === "left"
                              ? "translate(calc(-100% - 10px), -50%)"
                              : "translate(10px, -50%)",
                        }}
                        role="tooltip"
                        aria-label="Chart tooltip"
                      >
                        <p className="text-[12px] font-semibold leading-4 text-fg">{hover.periodLabel}</p>
                        <div className="mt-1.5 space-y-1">
                          {hover.rows.map((r) => (
                            <div key={r.id} className="flex items-baseline justify-between gap-3">
                              <span className="flex min-w-0 items-baseline gap-2">
                                <span
                                  className="h-2.5 w-2.5 shrink-0 rounded-full"
                                  style={{ backgroundColor: r.color }}
                                  aria-hidden
                                />
                                <span className="truncate text-[12px] font-normal leading-4 text-fg-muted">
                                  {r.label}
                                </span>
                              </span>
                              <span className="shrink-0 text-[12px] font-semibold leading-4 tabular-nums text-fg">
                                {r.value}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    </>
                  ) : null}
                </div>
                {yAxisColumnCount > 0 && (!screenshotPreviewMode || screenshotShowVerticalLegend) ? (
                  <div className="flex h-full shrink-0" aria-hidden>
                    {primaryYAxis ? (
                      <div
                        className={cn(
                          "relative h-full text-left font-['Inter'] text-[12px] tabular-nums leading-none text-fg-muted",
                          FUNDAMENTALS_CHART_Y_AXIS_PADDING_CLASS,
                        )}
                        style={{ width: FUNDAMENTALS_CHART_Y_AXIS_W_PX }}
                      >
                        <div className="pointer-events-none absolute inset-0">
                          {primaryYAxis.ticks.map((t, i) => {
                            const topPx = yGridTickTopsPx?.[i];
                            const nt = primaryYAxis.ticks.length;
                            const pct = nt <= 1 ? 0 : i / (nt - 1);
                            const insetSpan = chartType === "bars" ? 0.92 : 0.84;
                            return (
                              <span
                                key={`y-tick-primary-${i}`}
                                className="absolute left-0 z-[1] block -translate-y-1/2 rounded-sm px-1 py-px"
                                style={{
                                  backgroundColor: "var(--fs-chart-plot-bg)",
                                  top:
                                    topPx != null && Number.isFinite(topPx)
                                      ? topPx
                                      : `${(0.08 + pct * insetSpan) * 100}%`,
                                }}
                              >
                                {formatFundamentalsAxisTickLabel(primaryYAxis.kind, t)}
                              </span>
                            );
                          })}
                        </div>
                      </div>
                    ) : null}
                    {percentYAxis ? (
                      <div
                        className={cn(
                          "relative h-full text-left font-['Inter'] text-[12px] tabular-nums leading-none text-fg-muted",
                          FUNDAMENTALS_CHART_Y_AXIS_PADDING_CLASS,
                        )}
                        style={{ width: FUNDAMENTALS_CHART_Y_AXIS_W_PX }}
                      >
                        <div className="pointer-events-none absolute inset-0">
                          {percentYAxis.ticks.map((t, i) => {
                            const topPx = yPercentGridTickTopsPx?.[i];
                            const nt = percentYAxis.ticks.length;
                            const pct = nt <= 1 ? 0 : i / (nt - 1);
                            const insetSpan = chartType === "bars" ? 0.92 : 0.84;
                            return (
                              <span
                                key={`y-tick-percent-${i}`}
                                className="absolute left-0 z-[1] block -translate-y-1/2 rounded-sm px-1 py-px"
                                style={{
                                  backgroundColor: "var(--fs-chart-plot-bg)",
                                  top:
                                    topPx != null && Number.isFinite(topPx)
                                      ? topPx
                                      : `${(0.08 + pct * insetSpan) * 100}%`,
                                }}
                              >
                                {formatFundamentalsAxisTickLabel("percent", t)}
                              </span>
                            );
                          })}
                        </div>
                      </div>
                    ) : null}
                    {valuationYAxis ? (
                      <div
                        className={cn(
                          "relative h-full text-left font-['Inter'] text-[12px] tabular-nums leading-none text-fg-muted",
                          FUNDAMENTALS_CHART_Y_AXIS_PADDING_CLASS,
                        )}
                        style={{ width: FUNDAMENTALS_CHART_Y_AXIS_W_PX }}
                      >
                        <div className="pointer-events-none absolute inset-0">
                          {valuationYAxis.ticks.map((t, i) => {
                            const topPx = yValuationGridTickTopsPx?.[i];
                            const nt = valuationYAxis.ticks.length;
                            const pct = nt <= 1 ? 0 : i / (nt - 1);
                            const insetSpan = chartType === "bars" ? 0.92 : 0.84;
                            return (
                              <span
                                key={`y-tick-valuation-${i}`}
                                className="absolute left-0 z-[1] block -translate-y-1/2 rounded-sm px-1 py-px"
                                style={{
                                  backgroundColor: "var(--fs-chart-plot-bg)",
                                  top:
                                    topPx != null && Number.isFinite(topPx)
                                      ? topPx
                                      : `${(0.08 + pct * insetSpan) * 100}%`,
                                }}
                              >
                                {formatFundamentalsAxisTickLabel(valuationYAxis.kind, t)}
                              </span>
                            );
                          })}
                        </div>
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
              <div
                className={cn(
                  "flex w-full min-w-0 overflow-visible",
                  spacedHorizontalPeriodAxis
                    ? "pt-2.5"
                    : periodMode === "annual"
                      ? screenshotPreviewMode
                        ? "pt-1"
                        : "pt-1.5"
                      : "pt-0",
                )}
                style={{ height: axisRowPx }}
              >
                <div className="relative min-h-0 min-w-0 flex-1 overflow-visible">
                  {periodAxisLabels.map((lab, i) => {
                    if (!fundamentalsPeriodAxisShowsLabel(i, periodAxisLabels.length, periodMode)) {
                      return null;
                    }
                    const axisLabelRotateDeg = horizontalPeriodAxisLabels
                      ? 0
                      : FUNDAMENTALS_CHART_AXIS_LABEL_ROTATE_DEG;
                    return (
                      <span
                        key={lab.key}
                        className={cn(
                          "absolute inline-block whitespace-nowrap font-['Inter'] text-[11px] font-normal tabular-nums leading-none text-fg-muted sm:text-[12px]",
                          horizontalPeriodAxisLabels
                            ? spacedHorizontalPeriodAxis
                              ? "top-3"
                              : "top-1.5"
                            : "bottom-1",
                        )}
                        style={{
                          left: lab.leftPx,
                          transform: horizontalPeriodAxisLabels
                            ? "translateX(-50%)"
                            : `translateX(-50%) rotate(${axisLabelRotateDeg}deg)`,
                          transformOrigin: horizontalPeriodAxisLabels ? undefined : "center bottom",
                        }}
                        title={lab.title}
                      >
                        {lab.axisText}
                      </span>
                    );
                  })}
                </div>
                <div
                  style={{
                    width:
                      !screenshotPreviewMode || screenshotShowVerticalLegend ? yAxisColumnsWidthPx : 0,
                  }}
                  className={cn("shrink-0", FUNDAMENTALS_CHART_Y_AXIS_PADDING_CLASS)}
                  aria-hidden
                />
              </div>
            </div>
          )}
          {hasMetricSelection &&
          !useRailMetricPicker &&
          !hideLegendChips &&
          (!screenshotPreviewMode || screenshotShowHorizontalLegend) ? (
          <div className={cn("flex justify-center", screenshotPreviewMode && "-mt-1")}>
            <div className="flex flex-wrap items-center justify-center gap-2">
              {selected.map((id) =>
                metricControlsInLegend && !screenshotPreviewMode ? (
                  <div
                    key={`chart-legend-${id}`}
                    className="inline-flex h-6 max-w-full min-w-0 items-stretch overflow-hidden rounded-[8px] border border-stroke bg-surface text-[12px] font-medium leading-none text-fg shadow-[0px_1px_2px_0px_rgba(var(--fs-shadow-rgb),var(--fs-shadow-a-04))]"
                  >
                    <span className="flex min-w-0 items-center gap-2 pl-3 pr-1 py-0">
                      <span
                        className="h-2.5 w-2.5 shrink-0 rounded-full"
                        style={{ backgroundColor: metricChipColorById.get(id) ?? resolveFsColor("--fs-accent") }}
                        aria-hidden
                      />
                      <span className="min-w-0 truncate">
                        {chartLegendMetricLabel(ticker, id, omitTickerInLegend)}
                      </span>
                      <ChartingDataTableSettingsMenu
                        variant="badge"
                        showBarValues={isBarValuesVisible(id)}
                        onShowBarValuesChange={(next) => setBarValuesVisibleForMetric(id, next)}
                        metricLabel={CHARTING_METRIC_LABEL[id]}
                      />
                    </span>
                    <button
                      type="button"
                      onClick={() => removeMetric(id)}
                      disabled={!stockTabStartsEmptyMetrics && selected.length <= 1}
                      className="flex w-6 shrink-0 items-center justify-center border-l border-stroke text-fg transition-colors hover:bg-canvas disabled:pointer-events-none disabled:opacity-30"
                      aria-label={`Remove ${CHARTING_METRIC_LABEL[id]}`}
                    >
                      <X className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden />
                    </button>
                  </div>
                ) : (
                  <div
                    key={`chart-legend-${id}`}
                    className="inline-flex h-6 max-w-full min-w-0 items-center gap-2 overflow-hidden rounded-[8px] border border-stroke bg-surface px-3 py-0 text-[12px] font-medium leading-none text-fg shadow-[0px_1px_2px_0px_rgba(var(--fs-shadow-rgb),var(--fs-shadow-a-04))]"
                  >
                    <span
                      className="h-2.5 w-2.5 shrink-0 rounded-full"
                      style={{ backgroundColor: metricChipColorById.get(id) ?? resolveFsColor("--fs-accent") }}
                      aria-hidden
                    />
                    <span className="min-w-0 truncate">
                      {chartLegendMetricLabel(ticker, id, omitTickerInLegend)}
                    </span>
                  </div>
                ),
              )}
              {metricControlsInLegend && !screenshotPreviewMode ? addMetricPicker : null}
            </div>
          </div>
          ) : null}
          {showSelectedMetricsTable &&
          hasMetricSelection &&
          !drawdownOnly &&
          !loading &&
          !empty &&
          !screenshotPreviewMode ? (
            <ChartingSelectedMetricsTable
              ordered={ordered}
              selected={selected}
              periodMode={periodMode}
              metricColors={metricChipColorById}
              isBarValuesVisible={isBarValuesVisible}
              onShowBarValuesChange={setBarValuesVisibleForMetric}
              onRemoveMetric={removeMetric}
              removeDisabledWhenOne={!stockTabStartsEmptyMetrics}
              className="mt-5"
            />
          ) : null}
          {!chartCard && !hideDataTable ? companyTable : null}
        </>
      )}
      </div>
      </>,
      )}
      {chartCard &&
      !hideDataTable &&
      companyTable &&
      !showStockTabMetricEmptyState &&
      !drawdownOnly &&
      !loading &&
      !empty ? (
        <div className="mt-5">{companyTable}</div>
      ) : null}
    </div>
      {useRailMetricPicker ? (
        <CompanyRailCard className="hidden w-[240px] self-start md:block" />
      ) : null}
      </div>
      </div>
      {enableScreenshotDownload && !screenshotPreviewMode ? (
        <ChartScreenshotDownloadModal
          open={downloadOpen}
          onClose={() => setDownloadOpen(false)}
          snapshot={downloadSnapshot}
        />
      ) : null}
    </>
  );
}
