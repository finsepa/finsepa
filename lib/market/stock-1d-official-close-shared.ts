/**
 * Client-safe helpers for pinning a completed RTH 1D line tip to the official close.
 * Server async resolution lives in `stock-1d-official-close.ts`.
 */

import { usSessionWallClockUnix } from "@/lib/market/chart-timestamp-format";
import type { StockChartPoint } from "@/lib/market/stock-chart-types";

/** Bars ending earlier than this before 16:00 (half days, sparse feeds) are left untouched. */
export const STOCK_1D_OFFICIAL_CLOSE_MAX_LAST_BAR_GAP_SEC = 15 * 60;

/**
 * Pure pin: when a completed RTH session's last intraday bar is near 16:00 but misses the
 * closing auction, append/replace the 16:00 point with the authoritative official close.
 * Does not fabricate mid-session candles or overwrite bars far from the close.
 */
export function pinCompletedSession1DOfficialClose(
  points: readonly StockChartPoint[],
  officialCloseUsd: number,
  now: Date = new Date(),
): StockChartPoint[] {
  const last = points[points.length - 1];
  const ymd = last?.sessionDate;
  if (!last || !ymd) return [...points];
  if (!(officialCloseUsd > 0) || !Number.isFinite(officialCloseUsd)) return [...points];

  const closeSec = usSessionWallClockUnix(ymd, 16, 0);
  if (now.getTime() / 1000 < closeSec + 60) return [...points];
  // Leave post-market tails alone, and sparse/half-day sessions whose last bar is nowhere near 16:00.
  if (
    last.time > closeSec ||
    last.time < closeSec - STOCK_1D_OFFICIAL_CLOSE_MAX_LAST_BAR_GAP_SEC
  ) {
    return [...points];
  }
  if (Math.abs(officialCloseUsd - last.value) < 1e-9) return [...points];

  if (last.time === closeSec) {
    return [...points.slice(0, -1), { ...last, value: officialCloseUsd }];
  }
  return [...points, { ...last, time: closeSec, value: officialCloseUsd }];
}
