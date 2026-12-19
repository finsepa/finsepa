"use client";

import { useMemo } from "react";

import { usePortfolioWorkspace } from "@/components/portfolio/portfolio-workspace-context";
import type { PortfolioHolding, PortfolioTransaction } from "@/components/portfolio/portfolio-types";
import { netCashUsd } from "@/lib/portfolio/overview-metrics";
import {
  portfolioLiveValuation,
  type PortfolioLiveValuation,
} from "@/lib/portfolio/portfolio-live-marks";
import { replayTradeTransactionsToHoldings } from "@/lib/portfolio/rebuild-holdings-from-trades";

export type PortfolioChartLiveTailInput = {
  valuation: PortfolioLiveValuation;
  holdings: readonly PortfolioHolding[];
};

const SHARE_EPS = 1e-9;

function sharesBySymbol(holdings: readonly PortfolioHolding[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const h of holdings) {
    if (!(Math.abs(h.shares) > SHARE_EPS)) continue;
    const sym = h.symbol.trim().toUpperCase();
    out.set(sym, (out.get(sym) ?? 0) + h.shares);
  }
  return out;
}

function sameShares(a: Map<string, number>, b: Map<string, number>): boolean {
  if (a.size !== b.size) return false;
  for (const [sym, n] of a) {
    const m = b.get(sym);
    if (m == null || Math.abs(m - n) > SHARE_EPS * Math.max(1, Math.abs(n))) return false;
  }
  return true;
}

/**
 * Live valuation for the value chart's latest point, on the same accepted marks as the Value
 * cards. Null (chart stays on server history) until marks are accepted for the current session,
 * or while `holdings` disagree with the ledger the chart history is computed from.
 */
export function usePortfolioChartLiveTail(
  holdings: readonly PortfolioHolding[],
  transactions: readonly PortfolioTransaction[],
): PortfolioChartLiveTailInput | null {
  const { holdingMarks, holdingsLiveMarked } = usePortfolioWorkspace();
  const ledgerShares = useMemo(
    () => sharesBySymbol(replayTradeTransactionsToHoldings([...transactions])),
    [transactions],
  );
  return useMemo(() => {
    if (!holdingsLiveMarked || transactions.length === 0) return null;
    if (!sameShares(sharesBySymbol(holdings), ledgerShares)) return null;
    const valuation = portfolioLiveValuation({
      holdings,
      cashUsd: netCashUsd([...transactions]),
      marks: holdingMarks,
    });
    return valuation ? { valuation, holdings } : null;
  }, [holdingsLiveMarked, holdings, transactions, ledgerShares, holdingMarks]);
}
