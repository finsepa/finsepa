"use client";

import type { IChartApi, UTCTimestamp } from "lightweight-charts";
import {
  resolveStock1DLiveSessionYmd,
  resolveStock1DMultiSessionYmd,
  liveSessionTimeToPlotLeftPx,
  stock1DLiveSessionExtendedWallClockBounds,
  stock1DLiveSessionWallClockBounds,
} from "@/lib/chart/stock-1d-live-session-chart";
import { shouldHideMobileYAxisLabels } from "@/lib/chart/mobile-plot-horizontal-gutter";
import { usSessionWallClockUnix } from "@/lib/market/chart-timestamp-format";
import {
  stock1DMultiSessionAxisSlots,
  stock1DMultiSessionWallClockBounds,
} from "@/lib/market/stock-1d-multi-session";
import type { StockChartRange, StockChartPoint } from "@/lib/market/stock-chart-types";

function isFiniteNumber(n: unknown): n is number {
  return typeof n === "number" && Number.isFinite(n);
}

/** Custom x-axis row below plot (overview charts — matches portfolio overview). */
export const CHART_AXIS_ROW_PX = 44;

/** Mobile: tighter gap between plot and period labels. */
export const CHART_AXIS_ROW_MOBILE_PX = 22;

export function overviewChartAxisRowPx(containerWidthPx: number): number {
  return shouldHideMobileYAxisLabels(containerWidthPx) ? CHART_AXIS_ROW_MOBILE_PX : CHART_AXIS_ROW_PX;
}

/** Plot-area backdrop — oval mask vignette (see `.chart-plot-dots` in `app/globals.css`). */
export const CHART_PLOT_DOTS_PATTERN_CLASS = "chart-plot-dots";

/** html-to-image safe — panel overlay vignette (no CSS mask). */
export const CHART_PLOT_DOTS_PATTERN_EXPORT_CLASS = "chart-plot-dots--export";

export type OverviewAxisLabel = { key: string; leftPx: number; label: string };

export type PeriodAxisLabelAnchor = "left" | "center";

const PERIOD_AXIS_LEFT_EDGE_PX = 0;
const PERIOD_AXIS_RIGHT_EDGE_PX = 8;

/** A centered label closer than this to the left edge would be clipped (~half a `2026` / `12PM`). */
const PERIOD_AXIS_CENTER_MIN_LEFT_PX = 20;

/**
 * Left-align the first tick only when it sits at the plot's left edge (a centered label would clip).
 * Further in, it centers on its tick like every other label so it marks its real time.
 */
export function resolvePeriodAxisLabelAnchor(
  leftPx: number,
  options: { isLeftmost?: boolean },
): PeriodAxisLabelAnchor {
  if (options.isLeftmost && leftPx < PERIOD_AXIS_CENTER_MIN_LEFT_PX) return "left";
  if (leftPx <= PERIOD_AXIS_LEFT_EDGE_PX + 2) return "left";
  return "center";
}

export function periodAxisLabelLayoutStyle(
  leftPx: number,
  anchor: PeriodAxisLabelAnchor,
  plotWidthPx = 0,
): { left: string } {
  if (anchor === "left") {
    return { left: `${Math.max(PERIOD_AXIS_LEFT_EDGE_PX, leftPx)}px` };
  }
  if (plotWidthPx > 0) {
    const clamped = Math.min(
      Math.max(PERIOD_AXIS_LEFT_EDGE_PX, leftPx),
      Math.max(PERIOD_AXIS_RIGHT_EDGE_PX, plotWidthPx - PERIOD_AXIS_RIGHT_EDGE_PX),
    );
    return { left: `${clamped}px` };
  }
  return {
    left: `clamp(${PERIOD_AXIS_LEFT_EDGE_PX}px, ${leftPx}px, calc(100% - ${PERIOD_AXIS_RIGHT_EDGE_PX}px))`,
  };
}

export function periodAxisLabelTransformClass(anchor: PeriodAxisLabelAnchor): string {
  return anchor === "left" ? "" : "-translate-x-1/2";
}

export function periodAxisLabelMaxWidthClass(_anchor: PeriodAxisLabelAnchor): string {
  return "";
}

export function overviewAxisLabelsEqual(a: readonly OverviewAxisLabel[], b: readonly OverviewAxisLabel[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i]!;
    const y = b[i]!;
    if (x.key !== y.key || x.leftPx !== y.leftPx || x.label !== y.label) return false;
  }
  return true;
}

export type OverviewBottomAxisMode =
  | "hour"
  | "weekday"
  | "weekly"
  | "monthly"
  | "triMonthly"
  | "yearly"
  | "allYears"
  | "calendar";

const ALL_AXIS_YEAR_LABEL_GAP = 8;
/** ~`2026` tick width for ALL idle axis thinning on narrow plots. */
const ALL_AXIS_YEAR_LABEL_MIN_PX = 44;

function countDistinctSessionYears(data: readonly StockChartPoint[], timeZone: string): number {
  const years = new Set<string>();
  for (const p of data) {
    const y = sessionYearBucketKey(p.time, timeZone);
    if (y) years.add(y);
  }
  return years.size;
}

/**
 * ALL range: show every calendar year when they fit; otherwise keep ~8-year spacing
 * (long histories like AAPL). Short IPO histories (e.g. PYPL) get all years on desktop.
 */
function resolveAllAxisYearLabelGap(distinctYears: number, plotWidthPx: number): number {
  if (distinctYears <= 1) return 1;
  const plotW = plotWidthPx > 0 ? plotWidthPx : 800;
  const maxComfortable = Math.max(4, Math.floor(plotW / ALL_AXIS_YEAR_LABEL_MIN_PX));
  if (distinctYears <= maxComfortable) return 1;
  return ALL_AXIS_YEAR_LABEL_GAP;
}

function chartPointsHaveSubHourBars(points: readonly StockChartPoint[]): boolean {
  const sorted = points.filter((p) => isFiniteNumber(p.time)).sort((a, b) => a.time - b.time);
  if (sorted.length < 3) return false;
  let subHourGaps = 0;
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i]!.time - sorted[i - 1]!.time <= 3600) subHourGaps++;
  }
  return subHourGaps >= 2;
}

export function isTwoSlotDayOverviewRange(range: StockChartRange): boolean {
  return range === "6M" || range === "YTD" || range === "1Y";
}

export function resolveOverviewBottomAxisMode(
  range: StockChartRange,
  points: readonly StockChartPoint[],
): OverviewBottomAxisMode {
  if (range === "1D" && chartPointsHaveSubHourBars(points)) return "hour";
  if (range === "5D" && points.length > 0) return "weekday";
  if (range === "1M") return "weekly";
  if (range === "6M" || range === "YTD") return "monthly";
  if (range === "1Y") return "triMonthly";
  if (range === "5Y") return "yearly";
  if (range === "ALL") return "allYears";
  return "calendar";
}

function overviewAxisUsesRawPointTime(mode: OverviewBottomAxisMode): boolean {
  return (
    mode === "hour" ||
    mode === "weekday" ||
    mode === "weekly" ||
    mode === "monthly" ||
    mode === "triMonthly" ||
    mode === "yearly" ||
    mode === "allYears"
  );
}

export function overviewCrosshairShowsDateTime(range: StockChartRange): boolean {
  return (
    range === "1D" ||
    range === "5D" ||
    range === "1M" ||
    range === "5Y" ||
    range === "ALL" ||
    isTwoSlotDayOverviewRange(range)
  );
}

/** `Intl.DateTimeFormat` construction is slow; per-bar callers run over hundreds of points. */
const cachedDateFormatters = new Map<string, Intl.DateTimeFormat>();

function cachedIntlDateFormat(locale: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${locale}|${JSON.stringify(options)}`;
  let f = cachedDateFormatters.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat(locale, options);
    cachedDateFormatters.set(key, f);
  }
  return f;
}

function cachedDateFormatter(
  locale: string,
  timeZone: string,
  options: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat {
  return cachedIntlDateFormat(locale, { ...options, timeZone });
}

function sessionDayKeyForPoint(p: StockChartPoint, timeZone: string): string {
  const sd = p.sessionDate?.trim();
  if (sd) return sd;
  return cachedDateFormatter("en-CA", timeZone, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(p.time * 1000));
}

function formatOverviewAxisWeekdayLabel(p: StockChartPoint, timeZone: string): string {
  const sd = p.sessionDate?.trim();
  const d =
    sd && /^\d{4}-\d{2}-\d{2}$/.test(sd) ?
      new Date(Date.parse(`${sd}T12:00:00.000Z`))
    : new Date(p.time * 1000);
  if (!Number.isFinite(d.getTime())) return "";
  return cachedIntlDateFormat("en-US", { weekday: "short", timeZone }).format(d);
}

/**
 * 5D: one label at the first bar of each day. The last bar shares its day's label (no repeat), and a
 * partial first day (a rolling 24/7 window starts mid-day) gets none — its tick would sit beside the next.
 */
function overviewAxisShows5DWeekdayLabel(
  index: number,
  total: number,
  data: readonly StockChartPoint[],
  timeZone: string,
  firstDayPartial: boolean,
): boolean {
  if (total <= 1) return true;
  if (index === 0) return !firstDayPartial;
  return sessionDayKeyForPoint(data[index]!, timeZone) !== sessionDayKeyForPoint(data[index - 1]!, timeZone);
}

/**
 * First day covers well under a typical day's time span (a rolling window starts mid-day).
 * Spans, not bar counts: provider gaps make counts uneven, and a stock's first session spans the
 * same ~6.5h as the others.
 */
function firstSessionDayIsPartial(data: readonly StockChartPoint[], timeZone: string): boolean {
  const spans: { start: number; end: number }[] = [];
  let prevKey: string | null = null;
  for (const p of data) {
    const key = sessionDayKeyForPoint(p, timeZone);
    if (key !== prevKey) {
      spans.push({ start: p.time, end: p.time });
      prevKey = key;
    } else {
      spans[spans.length - 1]!.end = p.time;
    }
  }
  if (spans.length < 3) return false;
  const full = spans
    .slice(1, -1)
    .map((s) => s.end - s.start)
    .sort((a, b) => a - b);
  const median = full[Math.floor(full.length / 2)]!;
  return spans[0]!.end - spans[0]!.start < median * 0.85;
}

const MOBILE_5D_WEEKDAY_LABEL_MAX = 5;

/** Mobile 5D: weekday names in range order (e.g. Fri Mon Tue Wed Thu). */
function collectMobileWeekdayLabels(
  data: readonly StockChartPoint[],
  timeZone: string,
  maxLabels: number,
): string[] {
  const labels: string[] = [];
  const seenWeekdays = new Set<string>();
  for (let i = 0; i < data.length; i++) {
    if (i > 0 && sessionDayKeyForPoint(data[i]!, timeZone) === sessionDayKeyForPoint(data[i - 1]!, timeZone)) {
      continue;
    }
    const label = formatOverviewAxisWeekdayLabel(data[i]!, timeZone);
    if (!label || seenWeekdays.has(label)) continue;
    seenWeekdays.add(label);
    labels.push(label);
    if (labels.length >= maxLabels) break;
  }
  return labels;
}

/** @deprecated Use collectMobileWeekdayLabels with maxLabels=5 */
function collectMobile5DWeekdayLabels(data: readonly StockChartPoint[], timeZone: string): string[] {
  return collectMobileWeekdayLabels(data, timeZone, MOBILE_5D_WEEKDAY_LABEL_MAX);
}

/** Mobile 5D: spread weekday labels evenly across the plot (same as mobile 1D hour row). */
function buildMobileWeekdayAxisLabels(
  chart: IChartApi,
  data: readonly StockChartPoint[],
  timeZone: string,
  plotWidthPx: number,
  weekdayLabelMax: number,
): OverviewAxisLabel[] {
  const weekdayLabels = collectMobileWeekdayLabels(data, timeZone, weekdayLabelMax);
  if (!weekdayLabels.length) return [];
  const plotW = plotWidthPx > 0 ? plotWidthPx : chart.paneSize(0).width;
  if (plotW <= 0) return [];
  const inner = Math.max(plotW - 2 * MOBILE_ONE_D_AXIS_EDGE_PAD_PX, 1);
  const n = weekdayLabels.length;
  const out: OverviewAxisLabel[] = [];
  for (let i = 0; i < n; i++) {
    const leftPx =
      n <= 1 ? plotW / 2 : MOBILE_ONE_D_AXIS_EDGE_PAD_PX + (inner * i) / (n - 1);
    out.push({
      key: `mobile-wd-${weekdayLabels[i]}-${i}`,
      leftPx,
      label: weekdayLabels[i]!,
    });
  }
  return out;
}

function buildMobile5DWeekdayAxisLabels(
  chart: IChartApi,
  data: readonly StockChartPoint[],
  timeZone: string,
  plotWidthPx: number,
): OverviewAxisLabel[] {
  return buildMobileWeekdayAxisLabels(chart, data, timeZone, plotWidthPx, MOBILE_5D_WEEKDAY_LABEL_MAX);
}

/** Mobile 6M / YTD: at most six month ticks (e.g. Dec–May), evenly spaced — no Nov/Dec overlap. */
const MOBILE_MONTHLY_LABEL_MAX = 6;

/** Mobile 1Y: five ticks (e.g. Jun Sep Nov Feb Apr), evenly spaced. */
const MOBILE_1Y_AXIS_LABEL_MAX = 5;

function collectUniqueMonthLabelsInOrder(data: readonly StockChartPoint[], timeZone: string): string[] {
  const labels: string[] = [];
  const seenMonths = new Set<string>();
  for (let i = 0; i < data.length; i++) {
    const key = sessionMonthBucketKey(data[i]!.time, timeZone);
    if (seenMonths.has(key)) continue;
    seenMonths.add(key);
    const label = formatOverviewAxisMonthlyLabel(data[i]!.time, timeZone);
    if (label) labels.push(label);
  }
  return labels;
}

function pickEvenlySpacedMonthLabels(months: readonly string[], count: number): string[] {
  const n = months.length;
  if (n <= count) return [...months];
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    const idx = Math.round((i * (n - 1)) / (count - 1));
    const label = months[idx]!;
    if (!out.includes(label)) out.push(label);
  }
  return out;
}

function collectMobileMonthlyLabels(data: readonly StockChartPoint[], timeZone: string): string[] {
  const labels = collectUniqueMonthLabelsInOrder(data, timeZone);
  if (labels.length <= MOBILE_MONTHLY_LABEL_MAX) return labels;
  return labels.slice(-MOBILE_MONTHLY_LABEL_MAX);
}

function collectMobile1YAxisLabels(data: readonly StockChartPoint[], timeZone: string): string[] {
  const months = collectUniqueMonthLabelsInOrder(data, timeZone);
  if (!months.length) return [];
  let span = months;
  if (span.length > MOBILE_1Y_AXIS_LABEL_MAX + 1) {
    span = span.slice(1, -1);
  } else if (span.length > MOBILE_1Y_AXIS_LABEL_MAX) {
    span = span.slice(1);
  }
  return pickEvenlySpacedMonthLabels(span, MOBILE_1Y_AXIS_LABEL_MAX);
}

function buildMobileMonthlyAxisLabels(
  chart: IChartApi,
  data: readonly StockChartPoint[],
  timeZone: string,
  plotWidthPx: number,
): OverviewAxisLabel[] {
  const monthLabels = collectMobileMonthlyLabels(data, timeZone);
  if (!monthLabels.length) return [];
  const plotW = plotWidthPx > 0 ? plotWidthPx : chart.paneSize(0).width;
  if (plotW <= 0) return [];
  const inner = Math.max(plotW - 2 * MOBILE_ONE_D_AXIS_EDGE_PAD_PX, 1);
  const n = monthLabels.length;
  const out: OverviewAxisLabel[] = [];
  for (let i = 0; i < n; i++) {
    const leftPx =
      n <= 1 ? plotW / 2 : MOBILE_ONE_D_AXIS_EDGE_PAD_PX + (inner * i) / (n - 1);
    out.push({
      key: `mobile-mon-${monthLabels[i]}-${i}`,
      leftPx,
      label: monthLabels[i]!,
    });
  }
  return out;
}

function buildMobile1YAxisLabels(
  chart: IChartApi,
  data: readonly StockChartPoint[],
  timeZone: string,
  plotWidthPx: number,
): OverviewAxisLabel[] {
  const monthLabels = collectMobile1YAxisLabels(data, timeZone);
  if (!monthLabels.length) return [];
  const plotW = plotWidthPx > 0 ? plotWidthPx : chart.paneSize(0).width;
  if (plotW <= 0) return [];
  const inner = Math.max(plotW - 2 * MOBILE_ONE_D_AXIS_EDGE_PAD_PX, 1);
  const n = monthLabels.length;
  const out: OverviewAxisLabel[] = [];
  for (let i = 0; i < n; i++) {
    const leftPx =
      n <= 1 ? plotW / 2 : MOBILE_ONE_D_AXIS_EDGE_PAD_PX + (inner * i) / (n - 1);
    out.push({
      key: `mobile-1y-${monthLabels[i]}-${i}`,
      leftPx,
      label: monthLabels[i]!,
    });
  }
  return out;
}

/** Monday session-date key in the display timezone (1M idle axis — one label per week). */
function sessionWeekBucketKey(unix: number, timeZone: string): string {
  const ymd = sessionDayKeyForPoint({ time: unix, value: 0 }, timeZone);
  const [y, m, d] = ymd.split("-").map((x) => Number(x));
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) return ymd;
  const anchorMs = Date.UTC(y, m - 1, d, 12, 0, 0);
  const wd = cachedIntlDateFormat("en-US", { timeZone, weekday: "short" }).format(new Date(anchorMs));
  const dow =
    wd.startsWith("Mon") ? 1
    : wd.startsWith("Tue") ? 2
    : wd.startsWith("Wed") ? 3
    : wd.startsWith("Thu") ? 4
    : wd.startsWith("Fri") ? 5
    : wd.startsWith("Sat") ? 6
    : 0;
  const mondayMs = anchorMs - ((dow + 6) % 7) * 86400_000;
  return cachedIntlDateFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(mondayMs));
}

function overviewAxisShows1MWeeklyLabel(
  index: number,
  total: number,
  data: readonly StockChartPoint[],
  timeZone: string,
): boolean {
  if (total <= 1) return true;
  if (index === 0 || index === total - 1) return true;
  const cur = data[index]!;
  const prev = data[index - 1]!;
  return sessionWeekBucketKey(cur.time, timeZone) !== sessionWeekBucketKey(prev.time, timeZone);
}

function formatOverviewAxisWeeklyLabel(unix: number, timeZone: string): string {
  const d = new Date(unix * 1000);
  if (!Number.isFinite(d.getTime())) return "";
  return cachedIntlDateFormat("en-US", {
    month: "short",
    day: "numeric",
    timeZone,
  }).format(d);
}

/** `YYYY-MM` in the chart display timezone (6M / YTD idle axis — one label per month). */
function sessionMonthBucketKey(unix: number, timeZone: string): string {
  const parts = cachedIntlDateFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
  }).formatToParts(new Date(unix * 1000));
  const year = parts.find((p) => p.type === "year")?.value ?? "";
  const month = parts.find((p) => p.type === "month")?.value ?? "";
  return `${year}-${month}`;
}

function overviewAxisShowsMonthlySlotLabel(
  index: number,
  total: number,
  data: readonly StockChartPoint[],
  timeZone: string,
): boolean {
  if (total <= 1) return true;
  if (index === 0 || index === total - 1) return true;
  const cur = data[index]!;
  const prev = data[index - 1]!;
  return sessionMonthBucketKey(cur.time, timeZone) !== sessionMonthBucketKey(prev.time, timeZone);
}

function formatOverviewAxisMonthlyLabel(unix: number, timeZone: string): string {
  const d = new Date(unix * 1000);
  if (!Number.isFinite(d.getTime())) return "";
  return cachedIntlDateFormat("en-US", { month: "short", timeZone }).format(d);
}

function sessionYearBucketKey(unix: number, timeZone: string): string {
  const parts = cachedIntlDateFormat("en-US", {
    timeZone,
    year: "numeric",
  }).formatToParts(new Date(unix * 1000));
  return parts.find((p) => p.type === "year")?.value ?? "";
}

function overviewAxisShowsYearlyLabel(
  index: number,
  total: number,
  data: readonly StockChartPoint[],
  timeZone: string,
): boolean {
  if (total <= 1) return true;
  if (index === 0 || index === total - 1) return true;
  const cur = data[index]!;
  const prev = data[index - 1]!;
  return sessionYearBucketKey(cur.time, timeZone) !== sessionYearBucketKey(prev.time, timeZone);
}

function formatOverviewAxisYearLabel(unix: number, timeZone: string): string {
  const y = sessionYearBucketKey(unix, timeZone);
  return y || "";
}

function collectUniqueYearLabelsInOrder(data: readonly StockChartPoint[], timeZone: string): string[] {
  const labels: string[] = [];
  const seenYears = new Set<string>();
  for (let i = 0; i < data.length; i++) {
    const key = sessionYearBucketKey(data[i]!.time, timeZone);
    if (seenYears.has(key)) continue;
    seenYears.add(key);
    const label = formatOverviewAxisYearLabel(data[i]!.time, timeZone);
    if (label) labels.push(label);
  }
  return labels;
}

/** Mobile 5Y: one label per calendar year, evenly spaced (no duplicate end year). */
function buildMobileYearlyAxisLabels(
  chart: IChartApi,
  data: readonly StockChartPoint[],
  timeZone: string,
  plotWidthPx: number,
): OverviewAxisLabel[] {
  const yearLabels = collectUniqueYearLabelsInOrder(data, timeZone);
  if (!yearLabels.length) return [];
  const plotW = plotWidthPx > 0 ? plotWidthPx : chart.paneSize(0).width;
  if (plotW <= 0) return [];
  const inner = Math.max(plotW - 2 * MOBILE_ONE_D_AXIS_EDGE_PAD_PX, 1);
  const n = yearLabels.length;
  const out: OverviewAxisLabel[] = [];
  for (let i = 0; i < n; i++) {
    const leftPx =
      n <= 1 ? plotW / 2 : MOBILE_ONE_D_AXIS_EDGE_PAD_PX + (inner * i) / (n - 1);
    out.push({
      key: `mobile-5y-${yearLabels[i]}-${i}`,
      leftPx,
      label: yearLabels[i]!,
    });
  }
  return out;
}

/** 5Y / ALL: session date at 12:00 AM for crosshair copy. */
export function formatSessionDateMidnightCrosshairLabelForPoint(
  point: StockChartPoint,
  timeZone: string,
): string {
  const ymd = point.sessionDate?.trim() || sessionDayKeyForPoint(point, timeZone);
  const displayUnix = usSessionWallClockUnix(ymd, 0, 0, timeZone);
  return formatOverviewCrosshairBottomDateAtTime(displayUnix, timeZone);
}

export function usesSessionDateMidnightCrosshairLabel(
  range: StockChartRange,
  axisMode: OverviewBottomAxisMode,
): boolean {
  return range === "5Y" || range === "ALL" || axisMode === "yearly" || axisMode === "allYears";
}

/** First bar index for ALL idle axis — year labels every N calendar years (adaptive). */
function buildAllAxisYearLabelIndices(
  data: readonly StockChartPoint[],
  timeZone: string,
  yearGap: number,
): Set<number> {
  const n = data.length;
  if (!n) return new Set();

  const yearAt = (i: number) => sessionYearBucketKey(data[i]!.time, timeZone);
  const labeledYears = new Set<string>();
  const out = new Set<number>();

  const tryAddYearBoundary = (i: number): boolean => {
    const y = yearAt(i);
    if (!y || labeledYears.has(y)) return false;
    labeledYears.add(y);
    out.add(i);
    return true;
  };

  if (yearGap <= 1) {
    tryAddYearBoundary(0);
    for (let i = 1; i < n; i++) {
      if (yearAt(i) !== yearAt(i - 1)) tryAddYearBoundary(i);
    }
    return out;
  }

  tryAddYearBoundary(0);

  let lastLabeledYearNum: number | null = null;
  for (let i = 0; i < n; i++) {
    const y = Number(yearAt(i));
    if (!Number.isFinite(y)) continue;
    if (i > 0 && y === Number(yearAt(i - 1))) continue;
    if (lastLabeledYearNum == null) {
      tryAddYearBoundary(i);
      lastLabeledYearNum = y;
      continue;
    }
    if (y - lastLabeledYearNum >= yearGap) {
      if (tryAddYearBoundary(i)) lastLabeledYearNum = y;
    }
  }

  if (n > 1) tryAddYearBoundary(n - 1);

  return out;
}

/** First bar index per month bucket for 1Y tri-month axis thinning. */
function buildTriMonthlyAxisLabelIndices(
  data: readonly StockChartPoint[],
  timeZone: string,
): Set<number> {
  const out = new Set<number>();
  const n = data.length;
  if (!n) return out;
  out.add(0);
  if (n > 1) out.add(n - 1);

  let lastLabeledOrdinal: number | null = null;
  for (let i = 0; i < n; i++) {
    const key = sessionMonthBucketKey(data[i]!.time, timeZone);
    if (i > 0 && key === sessionMonthBucketKey(data[i - 1]!.time, timeZone)) continue;
    const [y, m] = key.split("-").map((x) => Number(x));
    if (!Number.isFinite(y) || !Number.isFinite(m)) continue;
    const ord = y * 12 + m;
    if (lastLabeledOrdinal == null) {
      out.add(i);
      lastLabeledOrdinal = ord;
      continue;
    }
    if (ord - lastLabeledOrdinal >= 3) {
      out.add(i);
      lastLabeledOrdinal = ord;
    }
  }
  return out;
}

/** Hour bucket in the chart display timezone (1D idle axis — one label per hour). */
function sessionHourBucketKey(unix: number, timeZone: string): string {
  const parts = cachedIntlDateFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hour12: false,
  }).formatToParts(new Date(unix * 1000));
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}-${get("hour")}`;
}

/** ~`10AM` width for 1D idle axis thinning on narrow screens. */
const ONE_D_AXIS_LABEL_MIN_PX = 40;

function hourFromSessionBucketKey(key: string): number {
  const h = Number(key.split("-").pop());
  return Number.isFinite(h) ? h : 0;
}

function countDistinctSessionHours(data: readonly StockChartPoint[], timeZone: string): number {
  const keys = new Set<string>();
  for (const p of data) keys.add(sessionHourBucketKey(p.time, timeZone));
  return keys.size;
}

/** Mobile 1D idle axis: six labels (10AM–3PM) spaced across the full plot width. */
const MOBILE_ONE_D_AXIS_HOURS = [10, 11, 12, 13, 14, 15] as const;
const MOBILE_ONE_D_AXIS_EDGE_PAD_PX = 0;

/** Live 1D session (regular hours) — Yahoo-style ticks on a 9:30–16:00 axis. */
const STOCK_1D_LIVE_SESSION_AXIS_SLOTS = [
  { hour: 10, minute: 0 },
  { hour: 12, minute: 0 },
  { hour: 14, minute: 0 },
  { hour: 16, minute: 0 },
] as const;

/** Live 1D session with after-hours — Google Finance-style ticks on a 9:30–20:00 axis. */
const STOCK_1D_LIVE_SESSION_EXTENDED_AXIS_SLOTS = [
  { hour: 13, minute: 0 },
  { hour: 16, minute: 0 },
  { hour: 19, minute: 0 },
] as const;

export function buildStock1DLiveSessionExtendedAxisLabels(
  chart: IChartApi,
  sessionYmd: string,
  timeZone: string,
  _plotWidthPx = 0,
): OverviewAxisLabel[] {
  const { open, extendedClose } = stock1DLiveSessionExtendedWallClockBounds(sessionYmd, timeZone);
  const out: OverviewAxisLabel[] = [];
  for (const slot of STOCK_1D_LIVE_SESSION_EXTENDED_AXIS_SLOTS) {
    const unix = usSessionWallClockUnix(sessionYmd, slot.hour, slot.minute, timeZone);
    const leftPx = liveSessionTimeToPlotLeftPx(chart, unix, open, extendedClose);
    if (leftPx == null || !Number.isFinite(leftPx)) continue;
    out.push({
      key: `live-1d-ext-${slot.hour}-${slot.minute}`,
      leftPx,
      label: formatOverviewAxisHourTickLabel(unix, timeZone),
    });
  }
  return out;
}

export function buildStock1DLiveSessionAxisLabels(
  chart: IChartApi,
  sessionYmd: string,
  timeZone: string,
  _plotWidthPx = 0,
): OverviewAxisLabel[] {
  const { open, close } = stock1DLiveSessionWallClockBounds(sessionYmd, timeZone);
  const out: OverviewAxisLabel[] = [];
  for (const slot of STOCK_1D_LIVE_SESSION_AXIS_SLOTS) {
    const unix = usSessionWallClockUnix(sessionYmd, slot.hour, slot.minute, timeZone);
    const leftPx = liveSessionTimeToPlotLeftPx(chart, unix, open, close);
    if (leftPx == null || !Number.isFinite(leftPx)) continue;
    out.push({
      key: `live-1d-${slot.hour}-${slot.minute}`,
      leftPx,
      label: formatOverviewAxisHourTickLabel(unix, timeZone),
    });
  }
  return out;
}

/** Multi-session 1D axis: 4a–8p while live or on a completed day (no overnight gutter). */
export function buildStock1DMultiSessionAxisLabels(
  chart: IChartApi,
  sessionYmd: string,
  timeZone: string,
  _plotWidthPx = 0,
): OverviewAxisLabel[] {
  const now = new Date();
  const { start, end } = stock1DMultiSessionWallClockBounds(sessionYmd, timeZone, { now });
  const out: OverviewAxisLabel[] = [];
  for (const slot of stock1DMultiSessionAxisSlots({ now })) {
    const unix = usSessionWallClockUnix(sessionYmd, slot.hour, slot.minute, timeZone);
    const leftPx = liveSessionTimeToPlotLeftPx(chart, unix, start, end);
    if (leftPx == null || !Number.isFinite(leftPx)) continue;
    out.push({
      key: `multi-1d-${slot.hour}-${slot.minute}`,
      leftPx,
      label: formatOverviewAxisHourTickLabel(unix, timeZone),
    });
  }
  return out;
}

function buildMobile1DHourAxisLabels(
  chart: IChartApi,
  data: readonly StockChartPoint[],
  timeZone: string,
  plotWidthPx: number,
): OverviewAxisLabel[] {
  if (!data.length) return [];
  const sessionYmd = sessionDayKeyForPoint(data[data.length - 1]!, timeZone);
  const plotW = plotWidthPx > 0 ? plotWidthPx : chart.paneSize(0).width;
  if (plotW <= 0) return [];
  const inner = Math.max(plotW - 2 * MOBILE_ONE_D_AXIS_EDGE_PAD_PX, 1);
  const n = MOBILE_ONE_D_AXIS_HOURS.length;
  const out: OverviewAxisLabel[] = [];
  for (let i = 0; i < n; i++) {
    const hour = MOBILE_ONE_D_AXIS_HOURS[i]!;
    const unix = usSessionWallClockUnix(sessionYmd, hour, 0, timeZone);
    const leftPx =
      n <= 1 ? plotW / 2 : MOBILE_ONE_D_AXIS_EDGE_PAD_PX + (inner * i) / (n - 1);
    out.push({
      key: `mobile-1d-h${hour}`,
      leftPx,
      label: formatOverviewAxisHourTickLabel(unix, timeZone),
    });
  }
  return out;
}

/** 1h labels by default; 2h / 3h when the plot is too narrow (legend only). */
function oneDayAxisHourStep(plotWidthPx: number, distinctHours: number): 1 | 2 | 3 {
  if (plotWidthPx <= 0 || distinctHours <= 0) return 1;
  const maxComfortable = Math.max(3, Math.floor(plotWidthPx / ONE_D_AXIS_LABEL_MIN_PX));
  if (distinctHours <= maxComfortable) return 1;
  if (Math.ceil(distinctHours / 2) <= maxComfortable) return 2;
  return 3;
}

function overviewAxisShows1DHourLabel(
  index: number,
  total: number,
  data: readonly StockChartPoint[],
  timeZone: string,
  hourStep: 1 | 2 | 3,
): boolean {
  if (total <= 1) return true;
  if (index === 0 || index === total - 1) return true;
  const cur = data[index]!;
  const prev = data[index - 1]!;
  if (sessionHourBucketKey(cur.time, timeZone) === sessionHourBucketKey(prev.time, timeZone)) {
    return false;
  }
  if (hourStep === 1) return true;
  const hour = hourFromSessionBucketKey(sessionHourBucketKey(cur.time, timeZone));
  return hour % hourStep === 0;
}

/**
 * Live 24/7 crypto 1D (BTC): Google-Finance-style rolling-24h hour axis.
 *
 * Ticks land on real clock hours inside the visible range (never forced to midnight) at a
 * "nice" interval (1/2/3/4/6/12h) chosen from the plot width, so labels stay evenly spaced,
 * responsive, and never crowd — e.g. `2PM 4PM 6PM … 12AM … 8AM`.
 */
const CRYPTO_1D_AXIS_STEPS_HOURS = [1, 2, 3, 4, 6, 12] as const;

/** Min gap between adjacent compact hour ticks (e.g. `12AM`) so they never overlap. */
const CRYPTO_1D_AXIS_MIN_LABEL_PX = 88;

function cryptoLive1DAxisHourStep(
  plotWidthPx: number,
  spanHours: number,
  minHourStep = 1,
): number {
  const plotW = plotWidthPx > 0 ? plotWidthPx : 800;
  const maxComfortable = Math.max(2, Math.floor(plotW / CRYPTO_1D_AXIS_MIN_LABEL_PX));
  for (const step of CRYPTO_1D_AXIS_STEPS_HOURS) {
    if (step < minHourStep) continue;
    if (Math.ceil(spanHours / step) <= maxComfortable) return step;
  }
  return 12;
}

/** An hour tick needs a bar this close to the top of the hour, so the label matches the hover time. */
const CRYPTO_1D_TICK_MAX_OFFSET_SEC = 5 * 60;

function secondsIntoHour(unix: number, timeZone: string): number {
  const parts = cachedIntlDateFormat("en-US", {
    timeZone,
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(unix * 1000));
  const minute = Number(parts.find((p) => p.type === "minute")?.value ?? 0);
  const second = Number(parts.find((p) => p.type === "second")?.value ?? 0);
  return minute * 60 + second;
}

export function buildCryptoLive1DAxisLabels(
  chart: IChartApi,
  data: readonly StockChartPoint[],
  timeZone: string,
  plotWidthPx = 0,
  minHourStep = 1,
): OverviewAxisLabel[] {
  const pts = data.filter((p) => isFiniteNumber(p.time)).sort((a, b) => a.time - b.time);
  const n = pts.length;
  if (!n) return [];
  const spanHours = Math.max(1, (pts[n - 1]!.time - pts[0]!.time) / 3600);
  const plotW = plotWidthPx > 0 ? plotWidthPx : chart.paneSize(0).width;
  const step = cryptoLive1DAxisHourStep(plotW, spanHours, minHourStep);

  const out: OverviewAxisLabel[] = [];
  let lastHourKey: string | null = null;
  for (let i = 0; i < n; i++) {
    const p = pts[i]!;
    const hourKey = sessionHourBucketKey(p.time, timeZone);
    if (hourKey === lastHourKey) continue; // one tick per clock hour — first bar inside it
    lastHourKey = hourKey;
    const hour = hourFromSessionBucketKey(hourKey);
    if (hour % step !== 0) continue;
    // The rolling 24h window starts mid-hour (e.g. 12:18): its first bar is not "12PM".
    if (secondsIntoHour(p.time, timeZone) > CRYPTO_1D_TICK_MAX_OFFSET_SEC) continue;
    const x = chart.timeScale().timeToCoordinate(p.time as UTCTimestamp);
    if (x == null || !Number.isFinite(x)) continue;
    out.push({
      key: `crypto-1d-${hourKey}`,
      leftPx: x,
      // Day boundary (midnight) is labelled with the date (e.g. `Jul 7`) instead of `12AM`.
      label:
        hour === 0
          ? formatOverviewAxisWeeklyLabel(p.time, timeZone)
          : formatOverviewAxisHourTickLabel(p.time, timeZone),
    });
  }
  return out;
}

/** Idle 1D axis: compact hour ticks like `10AM`, `12PM` (position = first bar in that hour). */
function formatOverviewAxisHourTickLabel(unix: number, timeZone: string): string {
  const parts = cachedIntlDateFormat("en-US", {
    timeZone,
    hour: "numeric",
    hour12: true,
  }).formatToParts(new Date(unix * 1000));
  const hour = parts.find((p) => p.type === "hour")?.value ?? "";
  const dayPeriod = parts.find((p) => p.type === "dayPeriod")?.value ?? "";
  if (!hour) return "";
  return dayPeriod ? `${hour}${dayPeriod.toUpperCase()}` : hour;
}

function overviewAxisShowsLabel(index: number, total: number): boolean {
  if (total <= 12) return true;
  const last = total - 1;
  if (index === 0 || index === last) return true;
  if (total > 80) return index % 6 === 0;
  if (total > 40) return index % 4 === 0;
  if (total > 20) return index % 2 === 0;
  return true;
}

/** Use US session calendar day for daily EOD bars (midnight UTC would show the prior evening in ET). */
export function chartPointDisplayUnix(p: StockChartPoint, axisMode: OverviewBottomAxisMode): number {
  if (!overviewAxisUsesRawPointTime(axisMode)) {
    const sd = p.sessionDate?.trim();
    if (sd) {
      const ms = Date.parse(`${sd}T12:00:00.000Z`);
      if (Number.isFinite(ms)) return Math.floor(ms / 1000);
    }
  }
  return p.time;
}

function formatOverviewAxisIdleLabel(
  unix: number,
  prevUnix: number | null,
  timeZone: string,
  axisMode: OverviewBottomAxisMode,
  point?: StockChartPoint,
): string {
  const d = new Date(unix * 1000);
  if (!Number.isFinite(d.getTime())) return "";
  if (axisMode === "hour") {
    return formatOverviewAxisHourTickLabel(unix, timeZone);
  }
  if (axisMode === "weekday" && point) {
    return formatOverviewAxisWeekdayLabel(point, timeZone);
  }
  if (axisMode === "weekly") {
    return formatOverviewAxisWeeklyLabel(unix, timeZone);
  }
  if (axisMode === "monthly" || axisMode === "triMonthly") {
    return formatOverviewAxisMonthlyLabel(unix, timeZone);
  }
  if (axisMode === "yearly" || axisMode === "allYears") {
    return formatOverviewAxisYearLabel(unix, timeZone);
  }
  const prev = prevUnix != null ? new Date(prevUnix * 1000) : null;
  if (!prev || !Number.isFinite(prev.getTime()) || d.getFullYear() !== prev.getFullYear()) {
    return String(d.getFullYear());
  }
  if (d.getMonth() !== prev.getMonth() || d.getDate() === 1) {
    return cachedIntlDateFormat("en-US", { month: "short", timeZone }).format(d);
  }
  return String(d.getDate());
}

function formatOverviewCrosshairBottomDateAtTime(unix: number, timeZone: string): string {
  const d = new Date(unix * 1000);
  if (!Number.isFinite(d.getTime())) return "";
  const dateStr = cachedDateFormatter("en-US", timeZone, {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(d);
  const timeStr = cachedDateFormatter("en-US", timeZone, {
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(d);
  return `${dateStr} at ${timeStr}`;
}

export function formatOverviewCrosshairBottomDate(unix: number, timeZone: string, range: StockChartRange): string {
  if (overviewCrosshairShowsDateTime(range)) {
    return formatOverviewCrosshairBottomDateAtTime(unix, timeZone);
  }
  const d = new Date(unix * 1000);
  if (!Number.isFinite(d.getTime())) return "";
  return cachedIntlDateFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone,
  }).format(d);
}

export function formatTwoSlotDayCrosshairLabelForPoint(
  point: StockChartPoint,
  points: readonly StockChartPoint[],
  timeZone: string,
  range: StockChartRange,
): string {
  const dayKey = sessionDayKeyForPoint(point, timeZone);
  let first = Infinity;
  let last = -Infinity;
  let count = 0;
  for (const p of points) {
    if (!isFiniteNumber(p.time) || sessionDayKeyForPoint(p, timeZone) !== dayKey) continue;
    count++;
    if (p.time < first) first = p.time;
    if (p.time > last) last = p.time;
  }
  return twoSlotDayCrosshairLabel(point, dayKey, { first, last, count }, timeZone);
}

type SessionDaySpan = { first: number; last: number; count: number };

function twoSlotDayCrosshairLabel(
  point: StockChartPoint,
  dayKey: string,
  span: SessionDaySpan,
  timeZone: string,
): string {
  const ymd = point.sessionDate?.trim() || dayKey;
  const afternoon = span.count >= 2 && point.time === span.last && point.time !== span.first;
  const displayUnix = afternoon
    ? usSessionWallClockUnix(ymd, 13, 30, timeZone)
    : usSessionWallClockUnix(ymd, 9, 30, timeZone);
  return formatOverviewCrosshairBottomDateAtTime(displayUnix, timeZone);
}

/** Precompute 6M / YTD / 1Y hover labels once per series (two slots per session day). */
export function buildTwoSlotDayCrosshairLabelByBarTime(
  points: readonly StockChartPoint[],
  timeZone: string,
  _range: StockChartRange,
): Map<number, string> {
  const valid = points.filter((p) => isFiniteNumber(p.time));
  const dayKeys = valid.map((p) => sessionDayKeyForPoint(p, timeZone));
  const spans = new Map<string, SessionDaySpan>();
  valid.forEach((p, i) => {
    const key = dayKeys[i]!;
    const span = spans.get(key);
    if (!span) {
      spans.set(key, { first: p.time, last: p.time, count: 1 });
    } else {
      span.count++;
      if (p.time < span.first) span.first = p.time;
      if (p.time > span.last) span.last = p.time;
    }
  });
  const out = new Map<number, string>();
  valid.forEach((p, i) => {
    const key = dayKeys[i]!;
    out.set(p.time, twoSlotDayCrosshairLabel(p, key, spans.get(key)!, timeZone));
  });
  return out;
}

export function usesTwoSlotDayCrosshairLabel(range: StockChartRange, axisMode: OverviewBottomAxisMode): boolean {
  return isTwoSlotDayOverviewRange(range) || axisMode === "triMonthly";
}

export type OverviewPeriodAxisSyncOptions = {
  /** Pin 1D axis to full regular session while the US market is open. */
  stock1DLiveSession?: boolean;
  /** Extend 1D axis through post-market (9:30–20:00 ET). */
  stock1DLiveSessionExtended?: boolean;
  /** Robinhood-style fixed 12 AM–8 PM ET multi-session 1D (JPM/TSLA). */
  stock1DMultiSession?: boolean;
  /** False on US holidays — axis pins to the last completed session in the payload. */
  liveSessionMinute?: boolean;
  /** Live 24/7 crypto 1D (BTC): rolling-24h nice-interval hour axis (Google-Finance style). */
  cryptoLive1D?: boolean;
  /** Floor for {@link cryptoLive1D} step (portfolio 1D uses 3 so ticks stay `3AM 6AM 9AM`). */
  cryptoLive1DMinHourStep?: number;
  /** Weekday rows for 5D (stock / crypto / portfolio). Default 5. */
  weekdayLabelMax?: number;
};

export function syncOverviewPeriodAxisLabels(
  chart: IChartApi,
  points: readonly StockChartPoint[],
  timeZone: string,
  axisMode: OverviewBottomAxisMode,
  plotWidthPx = 0,
  options?: OverviewPeriodAxisSyncOptions,
): OverviewAxisLabel[] {
  const data = points.filter((p) => isFiniteNumber(p.time));
  const n = data.length;
  if (!n) return [];
  if (options?.cryptoLive1D) {
    return buildCryptoLive1DAxisLabels(
      chart,
      data,
      timeZone,
      plotWidthPx,
      options.cryptoLive1DMinHourStep ?? 1,
    );
  }
  if (options?.stock1DMultiSession) {
    const sessionYmd = resolveStock1DMultiSessionYmd(data);
    return buildStock1DMultiSessionAxisLabels(chart, sessionYmd, timeZone, plotWidthPx);
  }
  if (options?.stock1DLiveSessionExtended) {
    const sessionYmd =
      resolveStock1DLiveSessionYmd(data, timeZone, new Date(), {
        liveSessionMinute: options.liveSessionMinute,
      }) ??
      sessionDayKeyForPoint(data[data.length - 1]!, timeZone);
    return buildStock1DLiveSessionExtendedAxisLabels(chart, sessionYmd, timeZone, plotWidthPx);
  }
  if (options?.stock1DLiveSession) {
    const sessionYmd =
      resolveStock1DLiveSessionYmd(data, timeZone, new Date(), {
        liveSessionMinute: options.liveSessionMinute,
      }) ??
      sessionDayKeyForPoint(data[data.length - 1]!, timeZone);
    return buildStock1DLiveSessionAxisLabels(chart, sessionYmd, timeZone, plotWidthPx);
  }
  const mobileOneDayAxis = axisMode === "hour" && shouldHideMobileYAxisLabels(plotWidthPx);
  if (mobileOneDayAxis) {
    return buildMobile1DHourAxisLabels(chart, data, timeZone, plotWidthPx);
  }
  const mobile5DWeekdayAxis = axisMode === "weekday" && shouldHideMobileYAxisLabels(plotWidthPx);
  if (mobile5DWeekdayAxis) {
    const weekdayLabelMax = options?.weekdayLabelMax ?? MOBILE_5D_WEEKDAY_LABEL_MAX;
    return buildMobileWeekdayAxisLabels(chart, data, timeZone, plotWidthPx, weekdayLabelMax);
  }
  const mobileMonthlyAxis = axisMode === "monthly" && shouldHideMobileYAxisLabels(plotWidthPx);
  if (mobileMonthlyAxis) {
    return buildMobileMonthlyAxisLabels(chart, data, timeZone, plotWidthPx);
  }
  const mobile1YAxis = axisMode === "triMonthly" && shouldHideMobileYAxisLabels(plotWidthPx);
  if (mobile1YAxis) {
    return buildMobile1YAxisLabels(chart, data, timeZone, plotWidthPx);
  }
  const mobileYearlyAxis = axisMode === "yearly" && shouldHideMobileYAxisLabels(plotWidthPx);
  if (mobileYearlyAxis) {
    return buildMobileYearlyAxisLabels(chart, data, timeZone, plotWidthPx);
  }
  const hourStep =
    axisMode === "hour" && !mobileOneDayAxis
      ? oneDayAxisHourStep(plotWidthPx, countDistinctSessionHours(data, timeZone))
      : 1;
  const weekdayFirstDayPartial = axisMode === "weekday" && firstSessionDayIsPartial(data, timeZone);
  const triMonthlyLabelIndices =
    axisMode === "triMonthly" ? buildTriMonthlyAxisLabelIndices(data, timeZone) : null;
  const allYearLabelIndices =
    axisMode === "allYears"
      ? buildAllAxisYearLabelIndices(
          data,
          timeZone,
          resolveAllAxisYearLabelGap(countDistinctSessionYears(data, timeZone), plotWidthPx),
        )
      : null;
  const out: OverviewAxisLabel[] = [];
  const outIsEdge: boolean[] = [];
  for (let i = 0; i < n; i++) {
    if (axisMode === "hour") {
      if (!overviewAxisShows1DHourLabel(i, n, data, timeZone, hourStep)) continue;
    } else if (axisMode === "weekday") {
      if (!overviewAxisShows5DWeekdayLabel(i, n, data, timeZone, weekdayFirstDayPartial)) continue;
    } else if (axisMode === "weekly") {
      if (!overviewAxisShows1MWeeklyLabel(i, n, data, timeZone)) continue;
    } else if (axisMode === "monthly") {
      if (!overviewAxisShowsMonthlySlotLabel(i, n, data, timeZone)) continue;
    } else if (axisMode === "triMonthly") {
      if (!triMonthlyLabelIndices?.has(i)) continue;
    } else if (axisMode === "yearly") {
      if (!overviewAxisShowsYearlyLabel(i, n, data, timeZone)) continue;
    } else if (axisMode === "allYears") {
      if (!allYearLabelIndices?.has(i)) continue;
    } else if (!overviewAxisShowsLabel(i, n)) {
      continue;
    }
    const p = data[i]!;
    const x = chart.timeScale().timeToCoordinate(p.time as UTCTimestamp);
    if (x == null || !Number.isFinite(x)) continue;
    const displayUnix = chartPointDisplayUnix(p, axisMode);
    const prevDisplayUnix = i > 0 ? chartPointDisplayUnix(data[i - 1]!, axisMode) : null;
    out.push({
      key: `${p.time}-${i}`,
      leftPx: x,
      label: formatOverviewAxisIdleLabel(displayUnix, prevDisplayUnix, timeZone, axisMode, p),
    });
    outIsEdge.push(i === 0 || i === n - 1);
  }
  return dropCollidingEdgeAxisLabels(out, outIsEdge);
}

let axisLabelMeasureCtx: CanvasRenderingContext2D | null | undefined;

/** Idle-label width at the 12px Inter axis font (canvas-measured; char estimate off the DOM). */
function approxAxisLabelWidthPx(label: string): number {
  if (axisLabelMeasureCtx === undefined) {
    axisLabelMeasureCtx =
      typeof document !== "undefined" ? document.createElement("canvas").getContext("2d") : null;
    if (axisLabelMeasureCtx) {
      axisLabelMeasureCtx.font = "400 12px Inter, ui-sans-serif, system-ui, sans-serif";
    }
  }
  return axisLabelMeasureCtx ? axisLabelMeasureCtx.measureText(label).width : label.length * 7.5;
}

/**
 * First/last-bar labels mark a partial period (5Y starting in November, 1Y ending mid-month).
 * When one lands on a neighbouring boundary label or repeats its text, drop the edge label.
 */
function dropCollidingEdgeAxisLabels(
  labels: readonly OverviewAxisLabel[],
  isEdge: readonly boolean[],
): OverviewAxisLabel[] {
  const kept: { label: OverviewAxisLabel; edge: boolean; start: number; end: number }[] = [];
  labels.forEach((label, i) => {
    const edge = isEdge[i] ?? false;
    const w = approxAxisLabelWidthPx(label.label);
    const anchor = resolvePeriodAxisLabelAnchor(label.leftPx, { isLeftmost: kept.length === 0 });
    const start =
      anchor === "left" ? Math.max(PERIOD_AXIS_LEFT_EDGE_PX, label.leftPx) : label.leftPx - w / 2;
    const end = start + w;
    const prev = kept.at(-1);
    if (prev) {
      const collides = start < prev.end + 6 || label.label === prev.label.label;
      if (collides && edge) return;
      if (collides && prev.edge) kept.pop();
    }
    kept.push({ label, edge, start, end });
  });
  return kept.map((k) => k.label);
}

/** Precompute bottom-axis hover copy once per series (avoids Intl work on every crosshair move). */
export function buildOverviewCrosshairLabelByBarTime(
  points: readonly StockChartPoint[],
  timeZone: string,
  range: StockChartRange,
  axisMode: OverviewBottomAxisMode,
): Map<number, string> {
  if (usesTwoSlotDayCrosshairLabel(range, axisMode)) {
    return buildTwoSlotDayCrosshairLabelByBarTime(points, timeZone, range);
  }
  const out = new Map<number, string>();
  for (const p of points) {
    if (!isFiniteNumber(p.time)) continue;
    if (usesSessionDateMidnightCrosshairLabel(range, axisMode)) {
      out.set(p.time, formatSessionDateMidnightCrosshairLabelForPoint(p, timeZone));
      continue;
    }
    const labelUnix = overviewCrosshairShowsDateTime(range) ? p.time : chartPointDisplayUnix(p, axisMode);
    out.set(p.time, formatOverviewCrosshairBottomDate(labelUnix, timeZone, range));
  }
  return out;
}

export function formatOverviewCrosshairBottomLabel(
  range: StockChartRange,
  axisMode: OverviewBottomAxisMode,
  nearBar: StockChartPoint,
  allPoints: readonly StockChartPoint[],
  timeZone: string,
  twoSlotLabels: Map<number, string> | null,
  labelUnixFallback: number,
): string {
  if (usesTwoSlotDayCrosshairLabel(range, axisMode)) {
    if (twoSlotLabels) {
      const cached = twoSlotLabels.get(nearBar.time);
      if (cached) return cached;
    }
    return formatTwoSlotDayCrosshairLabelForPoint(nearBar, allPoints, timeZone, range);
  }
  if (usesSessionDateMidnightCrosshairLabel(range, axisMode)) {
    return formatSessionDateMidnightCrosshairLabelForPoint(nearBar, timeZone);
  }
  let labelUnix = labelUnixFallback;
  if (overviewCrosshairShowsDateTime(range) && isFiniteNumber(nearBar.time)) {
    labelUnix = nearBar.time;
  }
  return formatOverviewCrosshairBottomDate(labelUnix, timeZone, range);
}
