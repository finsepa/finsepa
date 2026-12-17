import type { PortfolioHolding } from "@/components/portfolio/portfolio-types";

/** Apply a symbol → price map to holdings (`marketPrice` + `currentValue`). */
export function applyLivePricesToHoldings(
  holdings: PortfolioHolding[],
  prices: Record<string, number | null>,
): PortfolioHolding[] {
  let changed = false;
  const next = holdings.map((h) => {
    const p = prices[h.symbol.trim().toUpperCase()];
    // Missing / non-positive must never silently become $0 market value.
    if (p == null || !Number.isFinite(p) || p <= 0) return h;
    const currentValue = h.shares * p;
    if (h.marketPrice === p && h.currentValue === currentValue) return h;
    changed = true;
    return {
      ...h,
      marketPrice: p,
      currentValue,
    };
  });
  return changed ? next : holdings;
}
