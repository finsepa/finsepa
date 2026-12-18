"use client";

import type { ReactNode } from "react";
import { useEffect, useMemo } from "react";

import { SegmentedControl, type SegmentedControlOption } from "@/components/design-system";
import { topbarSquircleTextButtonClass } from "@/components/design-system/topbar-control-classes";
import { FormListboxSelect, type ListboxOption } from "@/components/ui/form-listbox-select";
import { STOCK_CHART_RANGES, type StockChartRange, type StockChartSeries } from "@/lib/market/stock-chart-types";
import { cn } from "@/lib/utils";

const CHART_SERIES_OPTIONS: readonly ListboxOption<StockChartSeries>[] = [
  { value: "price", label: "Price" },
  { value: "marketCap", label: "Market cap" },
  { value: "return", label: "Return" },
];

const CHART_RANGE_OPTIONS: readonly SegmentedControlOption<StockChartRange>[] = STOCK_CHART_RANGES.map((r) => ({
  value: r,
  label: r,
}));

const MOBILE_CHART_METRIC_TRIGGER_CLASS = cn(
  topbarSquircleTextButtonClass,
  "w-auto bg-surface font-semibold hover:bg-surface-muted",
);

export function ChartControls({
  activeRange,
  onRangeChange,
  onRangeIntent,
  chartSeries,
  onChartSeriesChange,
  compareSlot,
  downloadSlot,
  chartTypeSlot,
  titleSlot,
  seriesSelectDisabled = false,
  rangeLabels,
  availableRanges,
  hideMarketCapSeries = false,
  rangeSlot,
  mobileRangeSlot,
  children,
}: {
  activeRange: StockChartRange;
  onRangeChange: (range: StockChartRange) => void;
  /** Hover/focus intent — warm a single range without idle multi-prefetch. */
  onRangeIntent?: (range: StockChartRange) => void;
  /** Per-range display label overrides (e.g. crypto shows `24H` instead of `1D`). */
  rangeLabels?: Partial<Record<StockChartRange, string>>;
  /** When set, only these ranges appear (e.g. index EOD-only: no 1D/5D). */
  availableRanges?: readonly StockChartRange[];
  /** Hide market-cap metric (indices / non-equity charts). */
  hideMarketCapSeries?: boolean;
  /** Replaces the range tabs (e.g. crypto candle intervals). */
  rangeSlot?: ReactNode;
  /** Mobile counterpart of {@link rangeSlot} (full-width row under the chart). */
  mobileRangeSlot?: ReactNode;
  /** When set (stock overview), show metric toggle instead of a static title. */
  chartSeries?: StockChartSeries;
  onChartSeriesChange?: (s: StockChartSeries) => void;
  /** Stock overview: “Compare” picker placed just left of the range control. */
  compareSlot?: ReactNode;
  /** Stock overview: download button beside the range control. */
  downloadSlot?: ReactNode;
  /** Stock overview: line / candles toggle beside the download button. */
  chartTypeSlot?: ReactNode;
  /** Holdings: replace the default "Price" title (e.g. with portfolio switcher). */
  titleSlot?: ReactNode;
  /** When comparing symbols, metric is fixed to return — disable toggle. */
  seriesSelectDisabled?: boolean;
  /** Chart body — on mobile, metric/actions above chart; range below. */
  children?: ReactNode;
}) {
  const showSeriesToggle = chartSeries != null && onChartSeriesChange != null;
  const chartSeriesSegmentOptions = hideMarketCapSeries
    ? CHART_SERIES_OPTIONS.filter((o) => o.value !== "marketCap")
    : CHART_SERIES_OPTIONS;
  const chartBodyLayout = children != null;

  const rangeOptions = useMemo<readonly SegmentedControlOption<StockChartRange>[]>(() => {
    const base = availableRanges?.length
      ? CHART_RANGE_OPTIONS.filter((option) => availableRanges.includes(option.value))
      : CHART_RANGE_OPTIONS;
    return rangeLabels
      ? base.map((option) => ({
          ...option,
          label: rangeLabels[option.value] ?? option.label,
        }))
      : base;
  }, [availableRanges, rangeLabels]);

  /** Mobile range row omits YTD to save horizontal space. */
  const mobileRangeOptions = useMemo(
    () => rangeOptions.filter((option) => option.value !== "YTD"),
    [rangeOptions],
  );

  useEffect(() => {
    const mq = window.matchMedia("(max-width: 639px)");
    const syncMobileRange = () => {
      if (mq.matches && activeRange === "YTD") {
        onRangeChange("6M");
      }
    };
    syncMobileRange();
    mq.addEventListener("change", syncMobileRange);
    return () => mq.removeEventListener("change", syncMobileRange);
  }, [activeRange, onRangeChange]);

  const mobileRangeControl = (
    <div
      className={cn(
        "w-full min-w-0 sm:hidden",
        chartBodyLayout ? "mt-3 pt-0.5" : "pb-0.5 max-sm:mb-3",
      )}
    >
      <div className="flex items-center gap-2">
        {mobileRangeSlot ?? (
          <SegmentedControl
            options={mobileRangeOptions}
            value={activeRange === "YTD" ? "6M" : activeRange}
            onChange={onRangeChange}
            onOptionIntent={onRangeIntent}
            size="sm"
            fullWidth
            aria-label="Chart time range"
            className="min-w-0 flex-1"
          />
        )}
        {!chartBodyLayout && downloadSlot ? <div className="shrink-0">{downloadSlot}</div> : null}
      </div>
    </div>
  );

  const showMobileTopToolbar =
    showSeriesToggle || titleSlot != null || compareSlot != null || downloadSlot != null;

  const mobileTopToolbar =
    showMobileTopToolbar ?
      <div
        className={cn(
          "flex w-full min-w-0 items-center gap-2 sm:hidden",
          chartBodyLayout && "mb-2",
          (compareSlot || downloadSlot) && !(showSeriesToggle || titleSlot) ?
            "justify-end"
          : "justify-between",
        )}
      >
        {showSeriesToggle ?
          <FormListboxSelect
            compact
            fitTrigger
            className="w-auto shrink-0"
            listboxClassName="w-auto"
            triggerClassName={MOBILE_CHART_METRIC_TRIGGER_CLASS}
            value={chartSeries}
            onChange={onChartSeriesChange}
            options={chartSeriesSegmentOptions}
            disabled={seriesSelectDisabled}
            aria-label="Chart metric"
          />
        : titleSlot ?
          <div className="min-w-0 shrink overflow-hidden">{titleSlot}</div>
        : compareSlot || downloadSlot ?
          null
        : <h2 className="shrink-0 text-[14px] font-semibold leading-5 text-fg">Price</h2>}
        {compareSlot || downloadSlot || chartTypeSlot ?
          <div className="flex shrink-0 items-center gap-2">
            {compareSlot ? <div className="shrink-0">{compareSlot}</div> : null}
            {downloadSlot ? <div className="shrink-0">{downloadSlot}</div> : null}
            {chartTypeSlot ? <div className="shrink-0">{chartTypeSlot}</div> : null}
          </div>
        : null}
      </div>
    : null;

  const desktopControls = (
    <div className="hidden flex-col gap-3 sm:flex sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:gap-3">
      {showSeriesToggle ? (
        <div className="min-w-0 shrink-0 overflow-x-auto pb-0.5 sm:overflow-visible sm:pb-0">
          <SegmentedControl
            options={chartSeriesSegmentOptions.map((option) => ({
              ...option,
              disabled: seriesSelectDisabled,
            }))}
            value={chartSeries}
            onChange={onChartSeriesChange}
            size="sm"
            aria-label="Chart metric"
            className="min-w-min flex-nowrap"
          />
        </div>
      ) : titleSlot ? (
        <div className="min-w-0 w-full max-w-full shrink-0 sm:w-auto">{titleSlot}</div>
      ) : (
        <h2 className="text-[18px] font-semibold leading-7 text-fg">Price</h2>
      )}

      <div className="flex w-full min-w-0 flex-col gap-2 sm:w-auto sm:flex-row sm:flex-nowrap sm:items-center sm:justify-end sm:gap-2">
        {compareSlot ? (
          <div className="min-w-0 w-full shrink-0 sm:w-auto sm:max-w-[min(560px,calc(100vw-12rem))]">
            {compareSlot}
          </div>
        ) : null}
        {downloadSlot ? <div className="hidden shrink-0 sm:block">{downloadSlot}</div> : null}
        {chartTypeSlot ? <div className="hidden shrink-0 sm:block">{chartTypeSlot}</div> : null}
        <div className="shrink-0 overflow-x-auto pb-0.5 sm:overflow-visible sm:pb-0">
          {rangeSlot ?? (
            <SegmentedControl
              options={rangeOptions}
              value={activeRange}
              onChange={onRangeChange}
              onOptionIntent={onRangeIntent}
              size="sm"
              aria-label="Chart time range"
              className="min-w-min flex-nowrap"
            />
          )}
        </div>
      </div>
    </div>
  );

  if (!chartBodyLayout) {
    return (
      <div className="relative z-10 mb-4">
        {mobileRangeControl}
        {mobileTopToolbar}
        {desktopControls}
      </div>
    );
  }

  return (
    <div className="relative z-10 mb-0">
      {mobileTopToolbar}
      <div className="mb-0 hidden sm:mb-4 sm:block">{desktopControls}</div>
      {children}
      {mobileRangeControl}
    </div>
  );
}
