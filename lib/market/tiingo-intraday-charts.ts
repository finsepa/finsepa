/**
 * Tiingo-backed 1D/5D line + candle builders when LIVE_TIP_PROVIDER=tiingo.
 * Shares {@link fetchTiingo1mBars} soft cache with the tip multi-session path.
 */
import "server-only";

import { resolveLiveTipProvider } from "@/lib/market/live-tip-provider";
import {
  buildStock1DMultiSessionPoints,
  isStock1DMultiSessionShowingCompletedDay,
  resolveStock1DMultiSessionDisplayYmd,
  stock1DMultiSessionWallClockBounds,
  STOCK_1D_MULTI_SESSION_AXIS_END_HOUR,
  STOCK_1D_MULTI_SESSION_PRE_START_HOUR,
} from "@/lib/market/stock-1d-multi-session";
import {
  STOCK_DISPLAY_TZ,
  usSessionYmdFromUnixSeconds,
} from "@/lib/market/chart-timestamp-format";
import { resolveStockDataTicker } from "@/lib/market/stock-feel-test-aliases";
import type { StockChartPoint } from "@/lib/market/stock-chart-types";
import { tiingoSymbolForEquity } from "@/lib/market/tiingo-equity-symbol";
import { fetchTiingo1mBars, type Tiingo1mBar } from "@/lib/market/tiingo-http";
import {
  getUsEquityMarketSession,
  usEquityCalendarLookbackDaysForTradingSessions,
  usEquityTodayRegularSessionComplete,
} from "@/lib/market/us-equity-market-session";

export type TiingoOhlcBar = {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
};

const US_REGULAR_OPEN_MIN = 9 * 60 + 30;
const US_REGULAR_CLOSE_MIN = 16 * 60;
const MULTI_SESSION_OPEN_MIN = STOCK_1D_MULTI_SESSION_PRE_START_HOUR * 60;
const MULTI_SESSION_CLOSE_MIN = STOCK_1D_MULTI_SESSION_AXIS_END_HOUR * 60;

const nyFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function nyYmdAndMinutes(sec: number): { ymd: string; minutes: number } {
  const parts = nyFormatter.formatToParts(new Date(sec * 1000));
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? "00";
  return {
    ymd: `${get("year")}-${get("month")}-${get("day")}`,
    minutes: Number(get("hour")) * 60 + Number(get("minute")),
  };
}

/** True when tip provider is Tiingo and the symbol maps to a Tiingo equity (not cash index). */
export function shouldUseTiingoIntradayCharts(ticker: string): boolean {
  if (resolveLiveTipProvider(ticker) !== "tiingo") return false;
  const data = resolveStockDataTicker(ticker);
  // Unscoped map — crypto-catalog bare tickers are not equity chart candidates.
  return Boolean(tiingoSymbolForEquity(data));
}

async function loadSharedTiingo1mBars(
  ticker: string,
  rangeDays: number,
): Promise<Tiingo1mBar[]> {
  const data = resolveStockDataTicker(ticker);
  const { bars } = await fetchTiingo1mBars(data, { rangeDays: Math.max(1, Math.floor(rangeDays)) });
  return bars;
}

function barsToClosePoints(bars: readonly Tiingo1mBar[]): StockChartPoint[] {
  const out: StockChartPoint[] = [];
  for (const b of bars) {
    if (!(b.close > 0) || !Number.isFinite(b.time)) continue;
    out.push({ time: b.time, value: b.close });
  }
  return out;
}

function completeOhlc(b: Tiingo1mBar): TiingoOhlcBar | null {
  const close = b.close;
  if (!(close > 0)) return null;
  const open = b.open != null && b.open > 0 ? b.open : close;
  const high = b.high != null && b.high > 0 ? Math.max(b.high, open, close) : Math.max(open, close);
  const low = b.low != null && b.low > 0 ? Math.min(b.low, open, close) : Math.min(open, close);
  return {
    time: b.time,
    open,
    high,
    low,
    close,
    volume: b.volume != null && b.volume >= 0 ? b.volume : undefined,
  };
}

function aggregateOhlcBy<T extends TiingoOhlcBar>(
  bars: readonly T[],
  keyOf: (bar: T) => string,
): TiingoOhlcBar[] {
  const out: TiingoOhlcBar[] = [];
  let currentKey: string | null = null;
  for (const bar of bars) {
    const key = keyOf(bar);
    const last = out[out.length - 1];
    if (key === currentKey && last) {
      last.high = Math.max(last.high, bar.high);
      last.low = Math.min(last.low, bar.low);
      last.close = bar.close;
      if (bar.volume != null) last.volume = (last.volume ?? 0) + bar.volume;
    } else {
      out.push({
        time: bar.time,
        open: bar.open,
        high: bar.high,
        low: bar.low,
        close: bar.close,
        volume: bar.volume,
      });
      currentKey = key;
    }
  }
  return out;
}

/** Robinhood-style 1D line from shared Tiingo 1m closes. */
export async function loadTiingo1DLinePoints(
  ticker: string,
  now: Date = new Date(),
): Promise<StockChartPoint[]> {
  const bars = await loadSharedTiingo1mBars(ticker, 5);
  if (bars.length < 2) return [];
  return buildStock1DMultiSessionPoints(
    bars.map((b) => ({ time: b.time, value: b.close })),
    now,
  );
}

/**
 * RTH-only 1D line (9:30→16:00 ET) from shared Tiingo 1m closes.
 * Used when multi-session chart is off: live tip=tiingo must still paint today's session.
 */
export async function loadTiingo1DRegularSessionLinePoints(
  ticker: string,
  now: Date = new Date(),
): Promise<StockChartPoint[]> {
  const bars = await loadSharedTiingo1mBars(ticker, 5);
  if (!bars.length) return [];

  const nowSec = Math.floor(now.getTime() / 1000);
  const todayYmd = usSessionYmdFromUnixSeconds(nowSec);
  const byDay = new Map<string, StockChartPoint[]>();

  for (const b of bars) {
    if (!(b.close > 0) || !Number.isFinite(b.time) || b.time > nowSec) continue;
    const { ymd, minutes } = nyYmdAndMinutes(b.time);
    if (minutes < US_REGULAR_OPEN_MIN || minutes > US_REGULAR_CLOSE_MIN) continue;
    const pt: StockChartPoint = {
      time: b.time,
      value: b.close,
      sessionDate: ymd,
      timeZone: STOCK_DISPLAY_TZ,
    };
    const list = byDay.get(ymd);
    if (list) list.push(pt);
    else byDay.set(ymd, [pt]);
  }

  const wall = getUsEquityMarketSession(now);
  if (wall === "regular") {
    const today = byDay.get(todayYmd) ?? [];
    // Prefer today's session even when sparse — never fall back to yesterday mid-RTH.
    if (today.length >= 1) return today.sort((a, b) => a.time - b.time);
  }

  // Post / overnight (after RTH): today's completed regular session stays on the 1D chart.
  if (usEquityTodayRegularSessionComplete(now)) {
    const today = byDay.get(todayYmd) ?? [];
    if (today.length >= 2) return today.sort((a, b) => a.time - b.time);
  }

  // Pre / overnight-before-04:00 / weekend / holiday: last completed RTH day before today.
  const days = [...byDay.keys()].sort();
  for (let i = days.length - 1; i >= 0; i--) {
    const ymd = days[i]!;
    if (ymd === todayYmd) continue;
    const dayPts = byDay.get(ymd) ?? [];
    if (dayPts.length >= 2) return dayPts.sort((a, b) => a.time - b.time);
  }

  return [];
}

/**
 * 5D line: 1m closes spanning ≥5 US trading sessions (calendar lookback expands
 * for weekends/holidays). Caller applies RTH trim + last-5-session downsample.
 */
export async function loadTiingo5DLinePoints(
  ticker: string,
  now: Date = new Date(),
): Promise<StockChartPoint[]> {
  const lookbackDays = usEquityCalendarLookbackDaysForTradingSessions(5, now);
  const bars = await loadSharedTiingo1mBars(ticker, lookbackDays);
  return barsToClosePoints(bars);
}

/** 1D multi-session 5m candles from shared Tiingo OHLCV (pre→AH). */
export async function loadTiingo1DMultiSessionCandles(
  ticker: string,
  now: Date = new Date(),
): Promise<TiingoOhlcBar[]> {
  const bars = await loadSharedTiingo1mBars(ticker, 5);
  const displayYmd = resolveStock1DMultiSessionDisplayYmd(now);
  const completed = isStock1DMultiSessionShowingCompletedDay(now);
  const { start, end } = stock1DMultiSessionWallClockBounds(displayYmd, STOCK_DISPLAY_TZ, {
    fromPreMarket: true,
    now,
  });
  const nowSec = Math.floor(now.getTime() / 1000);
  const to = completed ? end : Math.min(nowSec, end);

  const rows: (TiingoOhlcBar & { ymd: string; bucket: number })[] = [];
  for (const raw of bars) {
    if (raw.time < start || raw.time > to) continue;
    const { ymd, minutes } = nyYmdAndMinutes(raw.time);
    if (ymd !== displayYmd) continue;
    if (minutes < MULTI_SESSION_OPEN_MIN || minutes > MULTI_SESSION_CLOSE_MIN) continue;
    const ohlc = completeOhlc(raw);
    if (!ohlc) continue;
    const bucket = Math.floor(minutes / 5) * 5;
    rows.push({
      ...ohlc,
      ymd,
      bucket,
      time: raw.time - (minutes - bucket) * 60,
    });
  }
  rows.sort((a, b) => a.time - b.time);
  return aggregateOhlcBy(rows, (r) => `${r.ymd}-${r.bucket}`);
}

/** RTH 5m (1D) or 30m (5D) candles from shared Tiingo OHLCV. */
export async function loadTiingoRegularSessionCandles(
  ticker: string,
  range: "1D" | "5D",
  now: Date = new Date(),
): Promise<TiingoOhlcBar[]> {
  const lookbackDays =
    range === "5D" ? usEquityCalendarLookbackDaysForTradingSessions(5, now) : 5;
  const bars = await loadSharedTiingo1mBars(ticker, lookbackDays);
  const nowSec = Math.floor(now.getTime() / 1000);
  const byDay = new Map<string, TiingoOhlcBar[]>();

  for (const raw of bars) {
    const { ymd, minutes } = nyYmdAndMinutes(raw.time);
    if (minutes < US_REGULAR_OPEN_MIN || minutes >= US_REGULAR_CLOSE_MIN) continue;
    if (raw.time > nowSec) continue;
    const ohlc = completeOhlc(raw);
    if (!ohlc) continue;
    const list = byDay.get(ymd);
    if (list) list.push(ohlc);
    else byDay.set(ymd, [ohlc]);
  }

  const days = [...byDay.keys()].sort().slice(range === "1D" ? -1 : -5);
  if (range === "1D") {
    const day = days[0];
    if (!day) return [];
    const dayBars = byDay.get(day)!;
    return aggregateOhlcBy(dayBars, (b) => {
      const { minutes } = nyYmdAndMinutes(b.time);
      const bucket = Math.floor(minutes / 5) * 5;
      return `${day}-${bucket}`;
    }).map((b) => {
      const { minutes } = nyYmdAndMinutes(b.time);
      const bucket = Math.floor(minutes / 5) * 5;
      return { ...b, time: b.time - (minutes - bucket) * 60 };
    });
  }

  const out: TiingoOhlcBar[] = [];
  for (const day of days) {
    const dayBars = byDay.get(day)!;
    const agg = aggregateOhlcBy(
      dayBars.map((b) => {
        const { minutes } = nyYmdAndMinutes(b.time);
        const bucket = US_REGULAR_OPEN_MIN + Math.floor((minutes - US_REGULAR_OPEN_MIN) / 30) * 30;
        return { ...b, time: b.time - (minutes - bucket) * 60 };
      }),
      (b) => {
        const { minutes } = nyYmdAndMinutes(b.time);
        const bucket = US_REGULAR_OPEN_MIN + Math.floor((minutes - US_REGULAR_OPEN_MIN) / 30) * 30;
        return `${day}-${bucket}`;
      },
    );
    out.push(...agg);
  }
  return out;
}
