import type { StockPerformance } from "@/lib/market/stock-performance-types";

export type PriorSessionDayChange = {
  closePrice: number;
  changeAbs: number;
  changePct: number;
};

function positiveUsd(n: unknown): n is number {
  return typeof n === "number" && Number.isFinite(n) && n > 0;
}

/**
 * Day move from an already-resolved cash close + prior close (Yahoo / Delta parity).
 * Prefer this over {@link priorSessionDayChangeFromPerformance} when the EH header
 * has authoritative close/prior — performance EOD can lag a session overnight.
 */
export function priorSessionDayChangeFromCloseAndPrior(
  closePrice: number | null | undefined,
  priorCloseUsd: number | null | undefined,
): PriorSessionDayChange | null {
  if (!positiveUsd(closePrice) || !positiveUsd(priorCloseUsd)) return null;
  // Pre/AH: Tiingo/EODHD often roll `previousClose` to the cash close itself.
  // That is not T-1 — return null so callers can fall through to performance.d1
  // instead of painting a fake 0.00 At-close move.
  if (Math.abs(closePrice - priorCloseUsd) < 0.0001) return null;
  const changeAbs = closePrice - priorCloseUsd;
  return {
    closePrice,
    changeAbs,
    changePct: (changeAbs / priorCloseUsd) * 100,
  };
}

/**
 * Regular-session close and that session's day move vs the prior trading day's close.
 * Used for the left header column during pre-market / after-hours.
 */
export function priorSessionDayChangeFromPerformance(
  performance: StockPerformance | null | undefined,
  priorCloseUsd?: number | null,
): PriorSessionDayChange | null {
  const close = performance?.price;
  if (!positiveUsd(close)) return null;

  // Prefer an explicit prior quote over d1-implied (stale d1 + yesterday's close paints
  // the wrong green day overnight — META showed +2.29% while cash day was −0.26%).
  const fromClose = priorSessionDayChangeFromCloseAndPrior(close, priorCloseUsd);
  if (fromClose) return fromClose;

  const d1 = performance?.d1;
  if (d1 != null && Number.isFinite(d1) && Math.abs(100 + d1) > 1e-6) {
    const implied = close / (1 + d1 / 100);
    if (Number.isFinite(implied) && implied > 0) {
      const changeAbs = close - implied;
      return { closePrice: close, changeAbs, changePct: d1 };
    }
  }

  return null;
}
