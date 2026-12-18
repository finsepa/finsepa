import "server-only";

import { fetchEodhdEodDaily } from "@/lib/market/eodhd-eod";
import type { StockChartPoint } from "@/lib/market/stock-chart-types";
import { getStockPerformance } from "@/lib/market/stock-performance";
import { pinCompletedSession1DOfficialClose } from "@/lib/market/stock-1d-official-close-shared";

export { pinCompletedSession1DOfficialClose } from "@/lib/market/stock-1d-official-close-shared";

/**
 * Resolve the authoritative regular-session official close for `sessionYmd`.
 * Prefer EODHD daily EOD for that exact trading date (same family as header / performance).
 * Do **not** use delayed bulk last-trade snapshots — those can disagree with the auction close
 * and would mislabel the chart tip as the official close.
 */
async function resolveOfficialCloseUsdForSession(
  ticker: string,
  sessionYmd: string,
): Promise<number | null> {
  try {
    const bars = await fetchEodhdEodDaily(ticker, sessionYmd, sessionYmd);
    const exact = bars?.find((b) => b.date === sessionYmd);
    if (exact && exact.close > 0 && Number.isFinite(exact.close)) return exact.close;
  } catch {
    /* fall through */
  }

  try {
    const perf = await getStockPerformance(ticker);
    const price = perf?.price;
    if (price == null || !(price > 0) || !Number.isFinite(price)) return null;
    return price;
  } catch {
    return null;
  }
}

/**
 * Intraday bars miss the closing auction, so 1D lines can end cents–dollars away from the
 * official close the header shows. For a finished session, pin the 16:00 point to the
 * authoritative official close (EOD for that session date, else performance close).
 */
export async function snapStock1DToOfficialClose(
  ticker: string,
  points: StockChartPoint[],
  now: Date = new Date(),
  officialCloseUsd?: number | null,
): Promise<StockChartPoint[]> {
  const last = points[points.length - 1];
  const ymd = last?.sessionDate;
  if (!last || !ymd) return points;

  const resolved =
    officialCloseUsd != null && officialCloseUsd > 0 && Number.isFinite(officialCloseUsd)
      ? officialCloseUsd
      : await resolveOfficialCloseUsdForSession(ticker, ymd);
  if (resolved == null) return points;
  return pinCompletedSession1DOfficialClose(points, resolved, now);
}
