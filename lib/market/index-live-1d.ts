import "server-only";

import { indexDisablesUsSessionFilters } from "@/lib/market/index-page-shared";
import {
  buildUsCashIndexLive1DPoints,
  INDEX_LIVE_1D_MAX_LAG_SEC,
  indexLive1DMaxLagSec,
  isUsCashIndexLive1DCandidate,
  usRegularSessionWindow,
} from "@/lib/market/index-live-1d-shared";
import { getLiveEquity1dBars, getLiveEquityTip } from "@/lib/market/live-equity-tip-provider";
import type { StockChartPoint } from "@/lib/market/stock-chart-types";
import { getUsEquityMarketSession } from "@/lib/market/us-equity-market-session";
import { usesYahooLiveIndexSpot } from "@/lib/market/yahoo-live-indices";

export type UsCashIndexLive1D = {
  points: StockChartPoint[];
  sessionYmd: string;
  lastPrintSec: number;
  lastValue: number;
  source: "yahoo";
  /** Exchange-delayed feed (VIX): genuine prints up to `lastPrintSec`, not current. */
  delayed: boolean;
};

/** US cash index on the live allowlist and enabled by `YAHOO_LIVE_INDICES` (empty env disables). */
export function usesUsCashIndexLive1D(symbol: string): boolean {
  const s = symbol.trim().toUpperCase();
  if (!isUsCashIndexLive1DCandidate(s)) return false;
  if (indexDisablesUsSessionFilters(s)) return false;
  return usesYahooLiveIndexSpot(s);
}

/**
 * Today's RTH 1D from shared-cache Yahoo 1m bars. `null` outside RTH, when Yahoo is disabled /
 * kill-switched, or when prints lag beyond the symbol's limit — callers keep their existing
 * fallback chain. VIX accepts its usual exchange delay and is returned with `delayed: true`.
 */
export async function loadUsCashIndexLive1D(
  symbol: string,
  now: Date = new Date(),
): Promise<UsCashIndexLive1D | null> {
  const sym = symbol.trim().toUpperCase();
  if (!usesUsCashIndexLive1D(sym)) return null;
  if (getUsEquityMarketSession(now) !== "regular") return null;

  const maxLagSec = indexLive1DMaxLagSec(sym);
  const built = buildUsCashIndexLive1DPoints(await getLiveEquity1dBars(sym), now, maxLagSec);
  if (built.ok) {
    return {
      points: built.points,
      sessionYmd: built.sessionYmd,
      lastPrintSec: built.lastPrintSec,
      lastValue: built.lastValue,
      source: "yahoo",
      delayed: built.delayed,
    };
  }
  if (built.reason !== "no_session_bars") return null;

  // First seconds after the open: 1m series may lag the quote — one real print beats a prior-day chart.
  const tip = await getLiveEquityTip(sym);
  if (!tip || tip.stale || tip.source !== "yahoo" || tip.quotedAtInferred) return null;
  const { sessionYmd, openSec, endSec } = usRegularSessionWindow(now);
  const nowSec = Math.floor(now.getTime() / 1000);
  const t = Math.floor(tip.quotedAtSec);
  if (t < openSec || t > endSec || nowSec - t > maxLagSec) return null;
  return {
    points: [{ time: t - (t % 60), value: tip.price, sessionDate: sessionYmd }],
    sessionYmd,
    lastPrintSec: t,
    lastValue: tip.price,
    source: "yahoo",
    delayed: nowSec - t > INDEX_LIVE_1D_MAX_LAG_SEC,
  };
}
