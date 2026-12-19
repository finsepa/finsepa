/**
 * Live tail for the portfolio value chart.
 *
 * Server history (EOD / hourly) is kept as-is; only the latest point is brought onto the accepted
 * marks the Value cards use — replaced when it already represents the current valuation session,
 * appended when the valuation is newer than the last sample. Profit and Modified Dietz return are
 * recomputed for that one point with the same window and cash-flow rules as the server.
 *
 * Client-safe — pure.
 */

import type { PortfolioHolding, PortfolioTransaction } from "@/components/portfolio/portfolio-types";
import { usSessionYmdFromUnixSeconds } from "@/lib/market/chart-timestamp-format";
import {
  returnWindowForChartRange,
  returnWindowVStartYmd,
} from "@/lib/portfolio/portfolio-chart-return-window";
import type { PortfolioChartRange, PortfolioValueHistoryPoint } from "@/lib/portfolio/portfolio-chart-types";
import type { PortfolioLiveValuation } from "@/lib/portfolio/portfolio-live-marks";
import { lifetimeEquityProfitUsd } from "@/lib/portfolio/realized-pnl-from-trades";
import { extractExternalCashFlows, modifiedDietzForNavWindow } from "@/lib/portfolio/returns/modified-dietz";

/** Intraday samples closer than this to the valuation instant are replaced, not appended. */
export const PORTFOLIO_LIVE_TAIL_MIN_APPEND_GAP_SEC = 60;

const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;

function earliestTxYmd(transactions: readonly PortfolioTransaction[]): string | null {
  let first: string | null = null;
  for (const t of transactions) {
    if (!YMD_RE.test(t.date)) continue;
    if (first == null || t.date < first) first = t.date;
  }
  return first;
}

function latestTxYmd(transactions: readonly PortfolioTransaction[]): string | null {
  let last: string | null = null;
  for (const t of transactions) {
    if (!YMD_RE.test(t.date)) continue;
    if (last == null || t.date > last) last = t.date;
  }
  return last;
}

export type PortfolioLiveTailMode = "replace" | "append" | "none";

export function applyPortfolioChartLiveTail(
  points: PortfolioValueHistoryPoint[],
  args: {
    range: PortfolioChartRange;
    transactions: readonly PortfolioTransaction[];
    /** Same scope as `valuation` — used for lifetime equity P/L on inception windows. */
    holdings: readonly PortfolioHolding[];
    valuation: PortfolioLiveValuation | null;
    now?: Date;
  },
): { points: PortfolioValueHistoryPoint[]; mode: PortfolioLiveTailMode } {
  const none = { points, mode: "none" as const };
  const { valuation, transactions } = args;
  if (!valuation || points.length === 0 || transactions.length === 0) return none;
  const nav = valuation.navUsd;
  if (!Number.isFinite(nav)) return none;

  const last = points[points.length - 1]!;
  if (!YMD_RE.test(last.t) || !Number.isFinite(last.value)) return none;
  const intraday = last.time != null && Number.isFinite(last.time);

  let mode: Exclude<PortfolioLiveTailMode, "none">;
  let tailYmd: string;
  let tailTime: number | undefined;
  if (intraday) {
    const lastTime = last.time!;
    tailYmd = usSessionYmdFromUnixSeconds(valuation.tailTimeSec);
    if (valuation.tailTimeSec > lastTime + PORTFOLIO_LIVE_TAIL_MIN_APPEND_GAP_SEC && tailYmd >= last.t) {
      mode = "append";
      tailTime = valuation.tailTimeSec;
    } else if (tailYmd === last.t) {
      mode = "replace";
      tailTime = lastTime;
    } else {
      return none;
    }
  } else {
    tailYmd = valuation.tailYmd;
    if (tailYmd > last.t) mode = "append";
    else if (tailYmd === last.t) mode = "replace";
    else return none;
  }

  // Activity dated after the valuation date would be counted by the cards but not the chart.
  const lastTx = latestTxYmd(transactions);
  if (lastTx != null && lastTx > tailYmd) return none;

  const now = args.now ?? new Date();
  const firstTx = earliestTxYmd(transactions);
  const window = returnWindowForChartRange(args.range, now, firstTx);

  let profit: number;
  let returnPct: number | null;
  if (window.vStartZero) {
    profit = lifetimeEquityProfitUsd([...args.holdings], [...transactions]);
    returnPct = modifiedDietzForNavWindow({
      transactions,
      vStart: 0,
      vEnd: nav,
      startYmd: window.startYmd,
      endYmd: tailYmd,
    }).pct;
  } else {
    const d0 = returnWindowVStartYmd(window.startYmd);
    // Points on/before V_B carry no period gain to infer V_B from.
    if (last.t <= d0 || !Number.isFinite(last.profit)) return none;
    const flowsToLast = extractExternalCashFlows(transactions, d0, last.t).reduce((s, f) => s + f.amount, 0);
    const vStart = last.value - last.profit - flowsToLast;
    const r = modifiedDietzForNavWindow({ transactions, vStart, vEnd: nav, startYmd: d0, endYmd: tailYmd });
    if (r.gainUsd == null || !Number.isFinite(r.gainUsd)) return none;
    profit = r.gainUsd;
    returnPct = r.pct;
  }
  if (!Number.isFinite(profit)) return none;

  const tail: PortfolioValueHistoryPoint = {
    t: tailYmd,
    ...(tailTime != null ? { time: tailTime } : {}),
    value: nav,
    profit,
    returnPct: returnPct != null && Number.isFinite(returnPct) ? returnPct : null,
  };
  if (mode === "replace") {
    return { points: [...points.slice(0, -1), tail], mode };
  }
  return { points: [...points, tail], mode };
}
