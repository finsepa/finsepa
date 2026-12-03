import "server-only";

import { fetchEodhdIntraday } from "@/lib/market/eodhd-intraday";
import {
  STOCK_DISPLAY_TZ,
  usSessionWallClockUnix,
  usSessionYmdFromUnixSeconds,
} from "@/lib/market/chart-timestamp-format";
import type { StockChartPoint } from "@/lib/market/stock-chart-types";
import {
  buildStock1DMultiSessionPointsOrLastCompleted,
  isStock1DMultiSessionShowingCompletedDay,
  resolveStock1DMultiSessionDisplayYmd,
  stock1DMultiSessionWallClockBounds,
  usesStock1DMultiSessionChart,
  type Stock1DMultiSessionBar,
} from "@/lib/market/stock-1d-multi-session";
import { getLiveEquity1dBars } from "@/lib/market/live-equity-tip-provider";
import { resolveLiveTipProvider } from "@/lib/market/live-tip-provider";
import { usesMassiveLiveStockSpot } from "@/lib/market/massive-live-tickers";
import { resolveStockDataTicker, stockFeelTestApproach } from "@/lib/market/stock-feel-test-aliases";
import { fetchStockSessionMinuteBarsFromDb } from "@/lib/market/stock-session-minute-bar-store";
import { usesTiingoLiveStockSpot } from "@/lib/market/tiingo-live-tickers";
import { getUsEquityMarketSession } from "@/lib/market/us-equity-market-session";
import { usesYahooLiveIndexSpot } from "@/lib/market/yahoo-live-indices";
import { usesYahooLiveStockSpot } from "@/lib/market/yahoo-live-tickers";

function positive(n: unknown): number | null {
  const v = typeof n === "string" || typeof n === "number" ? Number(n) : NaN;
  return Number.isFinite(v) && v > 0 ? v : null;
}

/** Shared-cache Yahoo 1m includePrePost (see {@link getLiveEquity1dBars}). */
async function fetchYahoo1mPrePostBars(symbol: string): Promise<Stock1DMultiSessionBar[]> {
  return getLiveEquity1dBars(symbol);
}

/** EODHD REST 1m across the display day's 12a–8p window (prior day when closed overnight). */
async function fetchEodhd1mMultiSessionBars(
  symbol: string,
  now: Date,
): Promise<Stock1DMultiSessionBar[]> {
  const nowSec = Math.floor(now.getTime() / 1000);
  const displayYmd = resolveStock1DMultiSessionDisplayYmd(now);
  const { start, end } = stock1DMultiSessionWallClockBounds(displayYmd);
  const completed = isStock1DMultiSessionShowingCompletedDay(now);
  const to = completed ? end : Math.min(nowSec, end);
  const bars = await fetchEodhdIntraday(symbol, start, to, "1m");
  if (!bars?.length) return [];
  const out: Stock1DMultiSessionBar[] = [];
  for (const b of bars) {
    const value = positive(b.close);
    if (value == null || !Number.isFinite(b.timestamp)) continue;
    out.push({ time: Math.floor(b.timestamp), value });
  }
  return out;
}

/**
 * Overlay denser/fresher RTH WS minute-store bars onto extended-hours history.
 * WS wins on overlapping buckets so the open feels live while pre/AH stay from REST.
 * Skipped when the chart is showing a completed prior day overnight.
 */
async function mergeWsRegularBarsOntoMultiSession(
  symbol: string,
  bars: Stock1DMultiSessionBar[],
  now: Date,
): Promise<Stock1DMultiSessionBar[]> {
  if (isStock1DMultiSessionShowingCompletedDay(now)) return bars;
  const nowSec = Math.floor(now.getTime() / 1000);
  const displayYmd = resolveStock1DMultiSessionDisplayYmd(now);
  const wall = getUsEquityMarketSession(now);
  if (wall !== "regular" && wall !== "post") return bars;

  try {
    const wsRows = await fetchStockSessionMinuteBarsFromDb(symbol, displayYmd);
    if (!wsRows.length) return bars;
    const byTime = new Map<number, number>();
    for (const b of bars) byTime.set(b.time, b.value);
    for (const row of wsRows) {
      const t = Math.floor(row.time);
      const v = positive(row.value);
      if (v == null || t > nowSec) continue;
      byTime.set(t, v);
    }
    return [...byTime.entries()]
      .map(([time, value]) => ({ time, value }))
      .sort((a, b) => a.time - b.time);
  } catch {
    return bars;
  }
}

/** True when bars cover the display day's pre/overnight enough for a Yahoo-like 12a–8p. */
function hasUsableDisplayDayExtendedCoverage(
  bars: readonly Stock1DMultiSessionBar[],
  now: Date,
): boolean {
  if (bars.length < 2) return false;
  const nowSec = Math.floor(now.getTime() / 1000);
  const displayYmd = resolveStock1DMultiSessionDisplayYmd(now);
  const completed = isStock1DMultiSessionShowingCompletedDay(now);
  const { start, end } = stock1DMultiSessionWallClockBounds(displayYmd);
  const preOpen = usSessionWallClockUnix(displayYmd, 4, 0, STOCK_DISPLAY_TZ);
  const rthOpen = usSessionWallClockUnix(displayYmd, 9, 30, STOCK_DISPLAY_TZ);
  let preOrOvernight = 0;
  let inWindow = 0;
  for (const b of bars) {
    if (b.time < start || b.time > end) continue;
    if (!completed && b.time > nowSec) continue;
    if (usSessionYmdFromUnixSeconds(b.time) !== displayYmd) continue;
    inWindow++;
    if (b.time < rthOpen) preOrOvernight++;
  }
  // Completed prior day: enough prints anywhere in the 12a–8p window.
  if (completed) return inWindow >= 30 || preOrOvernight >= 5;
  // Forming-session EODHD REST often returns only prior days — require some pre/overnight prints.
  // Before 4 AM ET on a forming day, overnight coverage isn't expected yet.
  if (nowSec < preOpen) return bars.some((b) => usSessionYmdFromUnixSeconds(b.time) === displayYmd);
  return preOrOvernight >= 5;
}

/**
 * WS feel-test history: prefer EODHD REST (has pre/AH when caught up); if today's forming
 * session is still empty/lagging, fall back to Yahoo 1m includePrePost so the 12a–8p shape
 * stays comparable to `*_YAHOO` / `*_MASSIVE`.
 */
async function fetchWebsocketMultiSessionBars(
  symbol: string,
  now: Date,
): Promise<Stock1DMultiSessionBar[]> {
  const eodhd = await fetchEodhd1mMultiSessionBars(symbol, now);
  if (hasUsableDisplayDayExtendedCoverage(eodhd, now)) return eodhd;
  if (process.env.NODE_ENV === "development") {
    console.info("[multi-session 1D] WS feel-test: EODHD extended thin — Yahoo backfill", {
      symbol,
      displayYmd: resolveStock1DMultiSessionDisplayYmd(now),
      eodhdBars: eodhd.length,
    });
  }
  const yahoo = await fetchYahoo1mPrePostBars(symbol);
  // Prefer Yahoo when it has the display day's extended; otherwise keep whatever EODHD returned.
  if (hasUsableDisplayDayExtendedCoverage(yahoo, now) || yahoo.length > eodhd.length) return yahoo;
  return eodhd;
}

export { buildStock1DMultiSessionPoints } from "@/lib/market/stock-1d-multi-session";

/**
 * Multi-session 1D points for feel-test / tip allowlists / plain TSLA·JPM overnight test.
 * - Yahoo + Massive aliases (or env tip allowlists) → Yahoo 1m includePrePost
 * - Tiingo alias → Tiingo 1m afterHours bars
 * - WebSocket alias + plain multi-session underlyings → EODHD REST + WS RTH overlay
 */
export async function loadStock1DMultiSessionChartPoints(
  ticker: string,
  now: Date = new Date(),
): Promise<StockChartPoint[]> {
  if (!usesStock1DMultiSessionChart(ticker)) return [];
  const dataTicker = resolveStockDataTicker(ticker);
  const approach = stockFeelTestApproach(ticker);
  const tipProvider = resolveLiveTipProvider(ticker);
  if (approach === "tiingo" || tipProvider === "tiingo" || usesTiingoLiveStockSpot(ticker)) {
    // Pass route ticker so feel-test suffix / provider routing stays intact.
    const bars = await fetchYahoo1mPrePostBars(ticker);
    return buildStock1DMultiSessionPointsOrLastCompleted(bars, now);
  }
  // Tiingo already returned above; remaining tip providers use Yahoo 1m (or WS path).
  const useYahooBars =
    approach === "yahoo" ||
    approach === "massive" ||
    (approach == null &&
      (usesYahooLiveStockSpot(ticker) ||
        usesMassiveLiveStockSpot(ticker) ||
        usesYahooLiveIndexSpot(dataTicker) ||
        usesYahooLiveIndexSpot(ticker)));

  if (!useYahooBars) {
    let bars = await fetchWebsocketMultiSessionBars(dataTicker, now);
    bars = await mergeWsRegularBarsOntoMultiSession(dataTicker, bars, now);
    return buildStock1DMultiSessionPointsOrLastCompleted(bars, now);
  }

  const bars = await fetchYahoo1mPrePostBars(dataTicker);
  return buildStock1DMultiSessionPointsOrLastCompleted(bars, now);
}

/**
 * Live-minute allowlist outside RTH (pre / AH / closed) — Yahoo 1m includePrePost
 * even when `YAHOO_LIVE_STOCKS` tip list is off. Mobile + web share this for pre charts.
 * Falls back to EODHD 1m across the multi-session window.
 */
export async function loadStock1DMultiSessionChartPointsForLiveMinuteAllowlist(
  ticker: string,
  now: Date = new Date(),
): Promise<StockChartPoint[]> {
  const dataTicker = resolveStockDataTicker(ticker);
  // Tip=tiingo routes through getLiveEquity1dBars → Tiingo 1m (no Yahoo chart HTTP).
  if (resolveLiveTipProvider(ticker) === "tiingo" || usesTiingoLiveStockSpot(ticker)) {
    const bars = await fetchYahoo1mPrePostBars(ticker);
    if (bars.length >= 2) {
      const points = buildStock1DMultiSessionPointsOrLastCompleted(bars, now);
      if (points.length >= 2) return points;
    }
  } else {
    const yahoo = await fetchYahoo1mPrePostBars(dataTicker);
    if (yahoo.length >= 2) {
      const points = buildStock1DMultiSessionPointsOrLastCompleted(yahoo, now);
      if (points.length >= 2) return points;
    }
  }
  const eodhd = await fetchEodhd1mMultiSessionBars(dataTicker, now);
  return buildStock1DMultiSessionPointsOrLastCompleted(eodhd, now);
}

export { usesStock1DMultiSessionChart } from "@/lib/market/stock-1d-multi-session";
