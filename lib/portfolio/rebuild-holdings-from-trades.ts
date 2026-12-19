import type { PortfolioHolding, PortfolioTransaction } from "@/components/portfolio/portfolio-types";
import { fetchPortfolioLiveMarksClient, fetchPortfolioLivePricesClient } from "@/lib/portfolio/client-symbol-quotes";
import type { PortfolioMark } from "@/lib/portfolio/portfolio-live-marks";
import { applyLivePricesToHoldings } from "@/lib/portfolio/apply-live-prices-to-holdings";
import { replayDisplayLedgerPerPortfolio } from "@/lib/portfolio/ledger/portfolio-ledger-multi";

/**
 * Replays `kind === "trade"` rows in canonical chronological order into a holdings list.
 * Uses fill `price` as provisional `marketPrice` until refreshed via quotes.
 * Display mode preserves legacy soft handling for tagged anomalies.
 * Multi-portfolio ledgers replay per `portfolioId` and merge by symbol.
 */
export function replayTradeTransactionsToHoldingsUpTo(
  transactions: PortfolioTransaction[],
  asOfYmd: string,
): PortfolioHolding[] {
  return replayDisplayLedgerPerPortfolio(transactions, asOfYmd).holdings;
}

export function replayTradeTransactionsToHoldings(
  transactions: PortfolioTransaction[],
): PortfolioHolding[] {
  return replayDisplayLedgerPerPortfolio(transactions).holdings;
}

/** Fetch last price per symbol and refresh `marketPrice` / `currentValue`. */
export async function refreshHoldingMarketPrices(
  holdings: PortfolioHolding[],
  fallbackPrices?: Record<string, number | null | undefined>,
  opts?: { preferFallback?: boolean },
): Promise<PortfolioHolding[]> {
  if (!holdings.length) return holdings;
  const symbols = [...new Set(holdings.map((h) => h.symbol.trim().toUpperCase()).filter(Boolean))];
  const prices = await fetchPortfolioLivePricesClient(symbols);
  const merged: Record<string, number | null> = {};
  for (const sym of symbols) {
    const live = prices[sym];
    const fb = fallbackPrices?.[sym];
    const liveOk = live != null && Number.isFinite(live) && live > 0;
    const fbOk = fb != null && Number.isFinite(fb) && fb > 0;
    if (opts?.preferFallback && fbOk) {
      merged[sym] = fb as number;
      continue;
    }
    if (liveOk) {
      merged[sym] = live;
      continue;
    }
    if (fbOk) {
      merged[sym] = fb as number;
      continue;
    }
    merged[sym] = null;
  }
  return applyLivePricesToHoldings(holdings, merged);
}

export { applyLivePricesToHoldings };

/** Batch live quotes once across all portfolios. Returns only successful live marks in `livePrices`. */
export async function refreshHoldingsByPortfolioIdMarketPrices(
  holdingsByPortfolioId: Record<string, PortfolioHolding[]>,
): Promise<{
  holdingsByPortfolioId: Record<string, PortfolioHolding[]>;
  /** Symbols that actually returned a live USD mark (excludes fill / provisional prices). */
  livePrices: Record<string, number>;
  /** Session-tagged marks for {@link livePrices}. */
  marks: Record<string, PortfolioMark>;
}> {
  const uniqueSymbols = new Set<string>();
  for (const holds of Object.values(holdingsByPortfolioId)) {
    for (const h of holds) {
      const sym = h.symbol.trim().toUpperCase();
      if (sym) uniqueSymbols.add(sym);
    }
  }
  const symbols = Array.from(uniqueSymbols);
  const { prices, marks } = symbols.length
    ? await fetchPortfolioLiveMarksClient(symbols)
    : { prices: {} as Record<string, number | null>, marks: {} };

  const livePrices: Record<string, number> = {};
  for (const [sym, p] of Object.entries(prices)) {
    if (typeof p === "number" && Number.isFinite(p) && p > 0) {
      livePrices[sym.trim().toUpperCase()] = p;
    }
  }

  const out: Record<string, PortfolioHolding[]> = {};
  for (const [pid, holds] of Object.entries(holdingsByPortfolioId)) {
    out[pid] = applyLivePricesToHoldings(holds, prices);
  }
  return { holdingsByPortfolioId: out, livePrices, marks };
}
