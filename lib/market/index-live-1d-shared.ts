import {
  STOCK_DISPLAY_TZ,
  usSessionWallClockUnix,
  usSessionYmdFromUnixSeconds,
} from "@/lib/market/chart-timestamp-format";
import { usEquityRegularCloseHourMinute } from "@/lib/market/us-equity-exchange-holidays";
import { getUsEquityMarketSession } from "@/lib/market/us-equity-market-session";
import type { StockChartPoint } from "@/lib/market/stock-chart-types";
import type { StockPerformance } from "@/lib/market/stock-performance-types";

/**
 * US cash indices eligible for the Yahoo 1m live 1D chart during RTH.
 * VIX is listed but Yahoo `^VIX` is typically ~15m delayed — {@link INDEX_LIVE_1D_MAX_LAG_SEC}
 * rejects it at runtime so it keeps the EODHD path until Yahoo prints are current.
 * IWM.US (ETF proxy) and non-US venues are intentionally excluded.
 */
export const US_CASH_INDEX_LIVE_1D_SYMBOLS = ["GSPC.INDX", "NDX.INDX", "DJI.INDX", "VIX.INDX"] as const;

/** Newest Yahoo print older than this (vs now) is treated as delayed, not live. */
export const INDEX_LIVE_1D_MAX_LAG_SEC = 180;

export function isUsCashIndexLive1DCandidate(symbol: string): boolean {
  const s = symbol.trim().toUpperCase();
  return (US_CASH_INDEX_LIVE_1D_SYMBOLS as readonly string[]).includes(s);
}

export type IndexLive1DBar = { time: number; value: number };

export type IndexLive1DBuild =
  | { ok: true; points: StockChartPoint[]; sessionYmd: string; lastPrintSec: number; lastValue: number }
  | { ok: false; reason: "not_regular" | "no_session_bars" | "delayed" };

/** Today's regular-session window `[open, min(now, close)]` in unix seconds (holiday early close aware). */
export function usRegularSessionWindow(now: Date): { sessionYmd: string; openSec: number; endSec: number } {
  const nowSec = Math.floor(now.getTime() / 1000);
  const sessionYmd = usSessionYmdFromUnixSeconds(nowSec);
  const openSec = usSessionWallClockUnix(sessionYmd, 9, 30, STOCK_DISPLAY_TZ);
  const { hour, minute } = usEquityRegularCloseHourMinute(sessionYmd);
  const closeSec = usSessionWallClockUnix(sessionYmd, hour, minute, STOCK_DISPLAY_TZ);
  return { sessionYmd, openSec, endSec: Math.min(nowSec, closeSec) };
}

/**
 * Filter Yahoo 1m bars to today's RTH only, one point per minute (latest print in a minute wins,
 * stamped at the minute start). No gap filling and no prior-session points. Returns `delayed`
 * when the newest print lags `now` by more than `maxLagSec`.
 */
export function buildUsCashIndexLive1DPoints(
  bars: readonly IndexLive1DBar[],
  now: Date,
  maxLagSec: number = INDEX_LIVE_1D_MAX_LAG_SEC,
): IndexLive1DBuild {
  if (getUsEquityMarketSession(now) !== "regular") return { ok: false, reason: "not_regular" };
  const nowSec = Math.floor(now.getTime() / 1000);
  const { sessionYmd, openSec, endSec } = usRegularSessionWindow(now);

  const byMinute = new Map<number, { raw: number; value: number }>();
  for (const b of bars) {
    const t = Math.floor(Number(b.time));
    const v = Number(b.value);
    if (!Number.isFinite(t) || !Number.isFinite(v) || v <= 0) continue;
    if (t < openSec || t > endSec) continue;
    if (usSessionYmdFromUnixSeconds(t) !== sessionYmd) continue;
    const minute = t - (t % 60);
    const prev = byMinute.get(minute);
    if (!prev || t >= prev.raw) byMinute.set(minute, { raw: t, value: v });
  }
  if (!byMinute.size) return { ok: false, reason: "no_session_bars" };

  const sorted = [...byMinute.entries()].sort((a, b) => a[0] - b[0]);
  const last = sorted[sorted.length - 1]![1];
  if (nowSec - last.raw > maxLagSec) return { ok: false, reason: "delayed" };

  return {
    ok: true,
    points: sorted.map(([time, { value }]) => ({ time, value, sessionDate: sessionYmd })),
    sessionYmd,
    lastPrintSec: last.raw,
    lastValue: last.value,
  };
}

/** Prior regular-session close: newest daily close strictly before `sessionYmd`. */
export function priorCloseBeforeSession(
  recentDailyCloses: readonly { date: string; close: number }[] | undefined,
  sessionYmd: string,
): number | null {
  if (!recentDailyCloses?.length) return null;
  let best: { date: string; close: number } | null = null;
  for (const b of recentDailyCloses) {
    if (!(b.date < sessionYmd) || !Number.isFinite(b.close) || b.close <= 0) continue;
    if (!best || b.date > best.date) best = b;
  }
  return best?.close ?? null;
}

/** Header price/d1 aligned to the live chart's last print; other horizons untouched. */
export function overlayPerformanceWithLivePrice(
  performance: StockPerformance,
  livePrice: number,
  priorClose: number | null,
): StockPerformance {
  if (!Number.isFinite(livePrice) || livePrice <= 0) return performance;
  if (priorClose == null || !Number.isFinite(priorClose) || priorClose <= 0) return performance;
  return {
    ...performance,
    price: livePrice,
    d1: ((livePrice - priorClose) / priorClose) * 100,
  };
}
