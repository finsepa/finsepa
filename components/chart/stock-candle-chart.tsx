"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  LineStyle,
  TickMarkType,
  createChart,
  type IChartApi,
  type ISeriesApi,
  type Time,
  type UTCTimestamp,
} from "lightweight-charts";

import { CHART_PLOT_DOTS_PATTERN_CLASS } from "@/components/chart/overview-bottom-axis";
import { CandleChartSkeleton } from "@/components/ui/chart-skeleton";
import {
  fetchChartJsonCached,
  prefetchChartJsonWhenIdle,
  primeChartJsonCache,
} from "@/lib/chart/client-chart-json-cache";
import { CHART_PLOT_BACKGROUND_CLASS } from "@/lib/chart/fundamentals-chart-surface";
import type { StockCandleInterval, StockCandlesResponse } from "@/lib/market/stock-candles";
import type { StockChartRange } from "@/lib/market/stock-chart-types";
import {
  STOCK_VOLUME_HISTOGRAM_SCALE_MARGINS,
  STOCK_VOLUME_PRICE_SCALE_BOTTOM,
  stockVolumeBarColor,
} from "@/lib/chart/stock-volume-wash";
import { resolveFsColor, resolveFsColorWithAlpha } from "@/lib/theme/resolve-fs-color";
import { cn } from "@/lib/utils";

type Candle = StockCandlesResponse["candles"][number];

/** Match crypto candle refresh: faster while live so forming candles keep up with the header. */
const STOCK_CANDLE_PREFETCH_RANGES: readonly StockChartRange[] = ["1D", "5D", "1M", "6M", "YTD", "1Y", "5Y", "ALL"];

function stockCandlesApiPath(ticker: string, range: StockChartRange): string {
  // `v=3` after feel-test alias tickers (`TSLA_YAHOO`) were wrongly 400'd by the candles route.
  return `/api/stocks/${encodeURIComponent(ticker)}/candles?range=${encodeURIComponent(range)}&v=3`;
}

/** Client reuse window — intraday candles go stale faster than daily/weekly. */
function stockCandlesCacheTtlMs(range: StockChartRange): number {
  return range === "1D" || range === "5D" ? 30_000 : 5 * 60_000;
}

/** Older candles may paint instantly; live refreshes replace intraday data within seconds. */
function stockCandlesCacheStaleMs(range: StockChartRange): number {
  return range === "1D" || range === "5D" ? 2 * 60_000 : 30 * 60_000;
}

function liveRefreshMs(interval: StockCandleInterval, live: boolean): number {
  if (!live) return 5 * 60_000;
  return interval === "5m" ? 15_000 : 30_000;
}

function candleBucketStart(sec: number, interval: StockCandleInterval): number {
  if (interval === "5m") return Math.floor(sec / 300) * 300;
  if (interval === "30m") return Math.floor(sec / 1800) * 1800;
  return Math.floor(sec / 86_400) * 86_400;
}

/** Neutral axis pill for crosshair price/time labels — readable on light and dark panels. */
/** Bump when volume chrome changes so Fast Refresh remounts the LW chart. */
const VOLUME_STYLE_KEY = `wash-v6-${STOCK_VOLUME_PRICE_SCALE_BOTTOM}`;

const FONT_FAMILY = "Inter, ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif";

function isIntraday(interval: StockCandleInterval): boolean {
  return interval === "5m" || interval === "30m";
}

function formatTime(sec: number, interval: StockCandleInterval, opts: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat("en-US", {
    ...opts,
    timeZone: isIntraday(interval) ? "America/New_York" : "UTC",
  }).format(new Date(sec * 1000));
}

function legendTime(sec: number, interval: StockCandleInterval): string {
  if (isIntraday(interval)) {
    return formatTime(sec, interval, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  }
  if (interval === "1mo") return formatTime(sec, interval, { month: "short", year: "numeric" });
  return formatTime(sec, interval, { month: "short", day: "numeric", year: "numeric" });
}

const US_SESSION_CLOSE_MIN = 16 * 60;
/** Multi-session 1D axis end (8:00 PM ET) — matches the Robinhood-style line chart. */
const MULTI_SESSION_CLOSE_MIN = 20 * 60;
const FIVE_MIN_SEC = 5 * 60;

function nyMinutesOfDay(sec: number): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    hour: "numeric",
    minute: "numeric",
    hourCycle: "h23",
  }).formatToParts(new Date(sec * 1000));
  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? 0);
  const minute = Number(parts.find((p) => p.type === "minute")?.value ?? 0);
  return hour * 60 + minute;
}

/**
 * Empty 5m slots from the last candle to the session close, so a forming session keeps the full-day time axis
 * (like the 1D line chart) instead of stretching a handful of candles across the plot.
 */
function sessionWhitespaceAfter(
  lastSec: number,
  closeMin: number = US_SESSION_CLOSE_MIN,
): { time: UTCTimestamp }[] {
  const mins = nyMinutesOfDay(lastSec);
  if (mins >= closeMin) return [];
  const closeSec = lastSec + (closeMin - mins) * 60;
  const out: { time: UTCTimestamp }[] = [];
  for (let t = lastSec + FIVE_MIN_SEC; t < closeSec; t += FIVE_MIN_SEC) out.push({ time: t as UTCTimestamp });
  return out;
}

function formatPrice(v: number): string {
  return v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: v < 1 ? 4 : 2 });
}

const volumeFormatter = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 2 });

function CandleLegend({ candle, interval }: { candle: Candle; interval: StockCandleInterval }) {
  const up = candle.close >= candle.open;
  const changePct = ((candle.close - candle.open) / candle.open) * 100;
  const tone = up ? "text-[var(--fs-up)]" : "text-[var(--fs-down)]";
  const cell = (label: string, value: number) => (
    <span className="whitespace-nowrap">
      <span className="text-fg-muted">{label}</span> <span className={cn("tabular-nums", tone)}>{formatPrice(value)}</span>
    </span>
  );
  return (
    <div className="pointer-events-none absolute left-0 top-0 z-[1] flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[12px] leading-4">
      <span className="text-fg-muted">{legendTime(candle.time, interval)}</span>
      {cell("O", candle.open)}
      {cell("H", candle.high)}
      {cell("L", candle.low)}
      {cell("C", candle.close)}
      <span className={cn("tabular-nums", tone)}>
        {changePct >= 0 ? "+" : ""}
        {changePct.toFixed(2)}%
      </span>
      {candle.volume != null ? (
        <span className="whitespace-nowrap">
          <span className="text-fg-muted">Vol</span>{" "}
          <span className="tabular-nums text-fg">{volumeFormatter.format(candle.volume)}</span>
        </span>
      ) : null}
    </div>
  );
}

export function StockCandleChart({
  ticker,
  range,
  height = 422,
  liveSpotUsd = null,
  liveQuotedAtSec = null,
}: {
  ticker: string;
  range: StockChartRange;
  height?: number;
  /** Header live spot — patches the forming candle like crypto. */
  liveSpotUsd?: number | null;
  liveQuotedAtSec?: number | null;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const volumeRef = useRef<ISeriesApi<"Histogram"> | null>(null);
  /** Fit once per ticker/range/chart instance so live refreshes keep the user's zoom and pan. */
  const fittedKeyRef = useRef<string | null>(null);
  const requestKey = `${ticker}|${range}`;
  const [loaded, setLoaded] = useState<{ key: string; data: StockCandlesResponse | null } | null>(null);
  const [hoveredTime, setHoveredTime] = useState<number | null>(null);

  useEffect(() => {
    const ctrl = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const scheduleRefresh = (interval: StockCandleInterval, live: boolean) => {
      timer = setTimeout(() => void load(true), liveRefreshMs(interval, live));
    };
    const path = stockCandlesApiPath(ticker, range);
    const request = (isRefresh: boolean): Promise<StockCandlesResponse | null> => {
      if (!isRefresh) {
        return fetchChartJsonCached<StockCandlesResponse>(
          path,
          stockCandlesCacheTtlMs(range),
          stockCandlesCacheStaleMs(range),
        );
      }
      return fetch(path, { credentials: "include", signal: ctrl.signal })
        .then((r) => (r.ok ? (r.json() as Promise<StockCandlesResponse>) : null))
        .then((json) => {
          if (json) primeChartJsonCache(path, json);
          return json;
        });
    };
    const load = (isRefresh: boolean): Promise<void> =>
      request(isRefresh)
        .then((json) => {
          if (ctrl.signal.aborted) return;
          if (json || !isRefresh) setLoaded({ key: requestKey, data: json });
          if (json?.live || (isRefresh && !json)) {
            scheduleRefresh(json?.interval ?? "5m", Boolean(json?.live));
          }
        })
        .catch(() => {
          if (ctrl.signal.aborted) return;
          if (isRefresh) scheduleRefresh("5m", true);
          else setLoaded({ key: requestKey, data: null });
        });
    void load(false);
    return () => {
      ctrl.abort();
      if (timer) clearTimeout(timer);
    };
  }, [ticker, range, requestKey]);

  const loading = loaded?.key !== requestKey;
  const data = loading ? null : loaded.data;
  const interval = data?.interval ?? "1d";
  const live = data?.live ?? false;

  // Warm the other ranges once candles are on screen so range switches are near-instant.
  useEffect(() => {
    if (loading) return;
    const paths = STOCK_CANDLE_PREFETCH_RANGES.filter((r) => r !== range).map((r) =>
      stockCandlesApiPath(ticker, r),
    );
    return prefetchChartJsonWhenIdle(paths, 60_000);
  }, [loading, ticker, range]);

  /** Server candles with the forming candle patched from the header live price (crypto-style). */
  const candles = useMemo(() => {
    const base = data?.candles ?? [];
    if (
      !live ||
      liveSpotUsd == null ||
      !Number.isFinite(liveSpotUsd) ||
      liveSpotUsd <= 0 ||
      base.length === 0
    ) {
      return base;
    }
    const last = base[base.length - 1]!;
    const nowBucket =
      liveQuotedAtSec != null && Number.isFinite(liveQuotedAtSec)
        ? candleBucketStart(liveQuotedAtSec, interval)
        : last.time;
    if (nowBucket < last.time) return base;
    if (nowBucket === last.time) {
      return [
        ...base.slice(0, -1),
        {
          ...last,
          close: liveSpotUsd,
          high: Math.max(last.high, liveSpotUsd),
          low: Math.min(last.low, liveSpotUsd),
        },
      ];
    }
    return [
      ...base,
      {
        time: nowBucket,
        open: last.close,
        high: Math.max(last.close, liveSpotUsd),
        low: Math.min(last.close, liveSpotUsd),
        close: liveSpotUsd,
      },
    ];
  }, [data, live, liveSpotUsd, liveQuotedAtSec, interval]);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;

    // Match overview PriceChart chrome: muted dashed crosshair, surface-muted axis pills.
    const crosshairLine = resolveFsColorWithAlpha("--fs-fg-muted", 0.55);
    const axisLabelBg = resolveFsColor("--fs-surface-muted");
    const chart = createChart(el, {
      width: Math.max(2, el.clientWidth),
      height,
      layout: {
        background: { type: ColorType.Solid, color: "#00000000" },
        textColor: resolveFsColor("--fs-fg-muted"),
        fontSize: 11,
        fontFamily: FONT_FAMILY,
        attributionLogo: false,
      },
      // Match overview PriceChart / sparkline: no stroke grid; dots live in CSS chrome.
      grid: {
        vertLines: { visible: false },
        horzLines: { visible: false },
      },
      rightPriceScale: {
        borderVisible: false,
        scaleMargins: { top: 0.12, bottom: STOCK_VOLUME_PRICE_SCALE_BOTTOM },
      },
      timeScale: {
        borderVisible: false,
        rightOffset: 2,
        fixLeftEdge: true,
        fixRightEdge: true,
        timeVisible: isIntraday(interval),
        secondsVisible: false,
        tickMarkFormatter: (time: Time, type: TickMarkType) => {
          const sec = time as number;
          if (type === TickMarkType.Year) return formatTime(sec, interval, { year: "numeric" });
          if (type === TickMarkType.Month) return formatTime(sec, interval, { month: "short" });
          if (type === TickMarkType.DayOfMonth) return formatTime(sec, interval, { month: "short", day: "numeric" });
          return formatTime(sec, interval, { hour: "numeric", minute: "2-digit" });
        },
      },
      localization: {
        timeFormatter: (time: Time) => legendTime(time as number, interval),
        priceFormatter: formatPrice,
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: {
          color: crosshairLine,
          style: LineStyle.Dashed,
          width: 1,
          labelVisible: true,
          labelBackgroundColor: axisLabelBg,
        },
        horzLine: {
          color: crosshairLine,
          style: LineStyle.Dashed,
          width: 1,
          labelVisible: true,
          labelBackgroundColor: axisLabelBg,
        },
      },
      handleScroll: { mouseWheel: false, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: false },
      handleScale: {
        mouseWheel: true,
        pinch: true,
        axisPressedMouseMove: { time: true, price: true },
        axisDoubleClickReset: { time: true, price: true },
      },
    });

    const up = resolveFsColor("--fs-up");
    const down = resolveFsColor("--fs-down");
    const series = chart.addSeries(CandlestickSeries, {
      upColor: up,
      downColor: down,
      borderUpColor: up,
      borderDownColor: down,
      wickUpColor: up,
      wickDownColor: down,
      priceLineVisible: false,
      lastValueVisible: true,
    });

    const volumeColor = stockVolumeBarColor();
    const volume = chart.addSeries(HistogramSeries, {
      priceScaleId: "volume",
      priceFormat: { type: "volume" },
      priceLineVisible: false,
      lastValueVisible: false,
      color: volumeColor,
    });
    chart.priceScale("volume").applyOptions({ ...STOCK_VOLUME_HISTOGRAM_SCALE_MARGINS, visible: false });

    chart.subscribeCrosshairMove((param) => {
      setHoveredTime(param.time != null && param.seriesData.get(series) ? (param.time as number) : null);
    });

    const ro = new ResizeObserver(() => chart.applyOptions({ width: Math.max(2, el.clientWidth) }));
    ro.observe(el);

    chartRef.current = chart;
    seriesRef.current = series;
    volumeRef.current = volume;
    return () => {
      setHoveredTime(null);
      ro.disconnect();
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
      volumeRef.current = null;
      fittedKeyRef.current = null;
    };
  }, [height, interval, VOLUME_STYLE_KEY]);

  useEffect(() => {
    const series = seriesRef.current;
    const volume = volumeRef.current;
    if (!series || !volume) return;
    const lastTime = candles[candles.length - 1]?.time;
    const closeMin = data?.multiSession ? MULTI_SESSION_CLOSE_MIN : US_SESSION_CLOSE_MIN;
    const sessionPadding =
      interval === "5m" && lastTime != null ? sessionWhitespaceAfter(lastTime, closeMin) : [];
    series.setData([
      ...candles.map((c) => ({
        time: c.time as UTCTimestamp,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
      })),
      ...sessionPadding,
    ]);
    const volumeColor = stockVolumeBarColor();
    volume.applyOptions({ color: volumeColor });
    volume.setData(
      candles.map((c) =>
        c.volume != null
          ? { time: c.time as UTCTimestamp, value: c.volume, color: volumeColor }
          : { time: c.time as UTCTimestamp },
      ),
    );
    // `fixRightEdge` clamps to the last real candle and would drag the forming session back to the right edge.
    chartRef.current?.applyOptions({ timeScale: { fixRightEdge: sessionPadding.length === 0 } });
    const fitKey = `${requestKey}|${interval}|${data?.multiSession ? "ms" : "rth"}|${VOLUME_STYLE_KEY}`;
    if (candles.length && fittedKeyRef.current !== fitKey) {
      chartRef.current?.timeScale().fitContent();
      fittedKeyRef.current = fitKey;
    }
  }, [candles, interval, requestKey, data?.multiSession, VOLUME_STYLE_KEY]);

  const hovered = hoveredTime != null ? candles.find((c) => c.time === hoveredTime) : undefined;
  const legendCandle = hovered ?? candles[candles.length - 1] ?? null;

  return (
    <div className="relative w-full" style={{ height: height + 20 }}>
      {legendCandle && !loading ? <CandleLegend candle={legendCandle} interval={interval} /> : null}
      <div className={cn("pointer-events-none absolute inset-x-0 bottom-0 z-0", CHART_PLOT_BACKGROUND_CLASS)} style={{ height }} aria-hidden />
      <div
        className={cn("pointer-events-none absolute inset-x-0 bottom-0 z-[1]", CHART_PLOT_DOTS_PATTERN_CLASS)}
        style={{ height }}
        aria-hidden
      />
      <div ref={wrapRef} className="absolute inset-x-0 bottom-0 z-10" style={{ height }} />
      {loading ? (
        <div className="absolute inset-0 z-10">
          <CandleChartSkeleton heightPx={height + 20} className="h-full" />
        </div>
      ) : candles.length === 0 ? (
        <div className="absolute inset-0 z-10 flex items-center justify-center text-sm text-fg-muted">
          No candle data for this range.
        </div>
      ) : null}
    </div>
  );
}
