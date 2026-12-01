import type { StockChartPoint } from "@/lib/market/stock-chart-types";

/** First/last valued bar times — used to gate hover to the plotted span (Robinhood-style). */
export function chartDataTimeExtent(
  points: readonly StockChartPoint[],
): { first: number; last: number } | null {
  let first: number | null = null;
  let last: number | null = null;
  for (const p of points) {
    if (typeof p.time !== "number" || !Number.isFinite(p.time)) continue;
    if (typeof p.value !== "number" || !Number.isFinite(p.value)) continue;
    if (first == null || p.time < first) first = p.time;
    if (last == null || p.time > last) last = p.time;
  }
  if (first == null || last == null) return null;
  return { first, last };
}

/**
 * True when `pointerX` sits over the drawn line (not empty axis to the right/left).
 * Magnet mode still snaps to the tip in whitespace — callers should clear hover there.
 */
export function isPointerOverChartDataX(
  pointerX: number,
  firstBarX: number,
  lastBarX: number,
  slackPx = 6,
): boolean {
  if (!Number.isFinite(pointerX) || !Number.isFinite(firstBarX) || !Number.isFinite(lastBarX)) {
    return false;
  }
  const lo = Math.min(firstBarX, lastBarX) - slackPx;
  const hi = Math.max(firstBarX, lastBarX) + slackPx;
  return pointerX >= lo && pointerX <= hi;
}

export function nearestPointByTime(points: StockChartPoint[], unixSec: number): StockChartPoint | null {
  if (!points.length) return null;
  let lo = 0;
  let hi = points.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid]!.time < unixSec) lo = mid + 1;
    else hi = mid;
  }
  const i = lo;
  const cur = points[i]!;
  const prev = i > 0 ? points[i - 1]! : null;
  if (!prev) return cur;
  return Math.abs(cur.time - unixSec) <= Math.abs(prev.time - unixSec) ? cur : prev;
}

/** Nearest bar by pixel distance when `coordinateToTime` has no hit (sparse 5Y/ALL). */
export function nearestPointByChartX(
  points: StockChartPoint[],
  x: number,
  timeToX: (time: number) => number | null,
): StockChartPoint | null {
  let best: StockChartPoint | null = null;
  let bestDist = Infinity;
  for (const p of points) {
    if (!Number.isFinite(p.time)) continue;
    const cx = timeToX(p.time);
    if (cx == null || !Number.isFinite(cx)) continue;
    const d = Math.abs(cx - x);
    if (d < bestDist) {
      bestDist = d;
      best = p;
    }
  }
  return best;
}
