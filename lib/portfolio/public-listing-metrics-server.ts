import "server-only";

import type { PortfolioHolding, PortfolioTransaction } from "@/components/portfolio/portfolio-types";
import {
  computePublicPortfolioListingMetrics,
  publicListingCardMetricsReady,
} from "@/lib/portfolio/public-listing-metrics";
import { parsePublicListingSnapshotFromMetrics } from "@/lib/portfolio/public-listing-snapshot";
import { quoteHoldingsToMarketServer } from "@/lib/portfolio/portfolio-live-quotes-server";
import { computePortfolioDietzPeriods } from "@/lib/portfolio/returns/portfolio-dietz-periods.server";

const DIETZ_MEMO_TTL_MS = 30 * 60_000;
const DIETZ_MEMO_MAX = 500;
const dietzMemo = new Map<string, { at: number; pct: number | null }>();

/**
 * 1Y Modified Dietz, memoized per `cacheKey` (listing id + ledger version) and UTC day so
 * unchanged polls do not re-run the EOD-bar replay.
 */
async function return1YPctMemo(
  transactions: PortfolioTransaction[],
  cacheKey: string | undefined,
): Promise<number | null> {
  const key = cacheKey ? `${cacheKey}:${new Date().toISOString().slice(0, 10)}` : null;
  const now = Date.now();
  if (key) {
    const hit = dietzMemo.get(key);
    if (hit && now - hit.at < DIETZ_MEMO_TTL_MS) return hit.pct;
  }
  let pct: number | null = null;
  try {
    const periods = await computePortfolioDietzPeriods(transactions, ["y1"]);
    const v = periods.y1?.pct;
    if (v != null && Number.isFinite(v)) pct = v;
  } catch {
    // Directory still usable without 1Y — client may fall back.
    return null;
  }
  if (key) {
    if (dietzMemo.size >= DIETZ_MEMO_MAX) {
      const oldest = dietzMemo.keys().next().value;
      if (oldest !== undefined) dietzMemo.delete(oldest);
    }
    dietzMemo.set(key, { at: now, pct });
  }
  return pct;
}

/** Card metrics from an already-quoted book. Only owner name/avatar are taken from `storedMetrics`. */
export async function publicListingCardMetricsFromBook(
  storedMetrics: Record<string, unknown>,
  quotedHoldings: PortfolioHolding[],
  transactions: PortfolioTransaction[],
  opts: { cacheKey?: string; includeSnapshot?: boolean } = {},
): Promise<Record<string, unknown>> {
  const computed = computePublicPortfolioListingMetrics(quotedHoldings, transactions);
  const return1YPct = await return1YPctMemo(transactions, opts.cacheKey);
  return {
    ...computed,
    return1YPct,
    ownerDisplayName: storedMetrics.ownerDisplayName,
    ownerAvatarUrl: storedMetrics.ownerAvatarUrl,
    ...(opts.includeSnapshot === false ? {} : { snapshot: { holdings: quotedHoldings, transactions } }),
  };
}

/** Like {@link enrichPublicListingCardMetrics} but marks snapshot holdings to market first. */
export async function enrichPublicListingCardMetricsLive(
  metrics: Record<string, unknown>,
): Promise<{ metrics: Record<string, unknown>; ready: boolean }> {
  const snapshot = parsePublicListingSnapshotFromMetrics(metrics);
  if (!snapshot) {
    return { metrics, ready: publicListingCardMetricsReady(metrics) };
  }

  const quotedHoldings = await quoteHoldingsToMarketServer(snapshot.holdings);
  return {
    metrics: await publicListingCardMetricsFromBook(metrics, quotedHoldings, snapshot.transactions),
    ready: true,
  };
}
