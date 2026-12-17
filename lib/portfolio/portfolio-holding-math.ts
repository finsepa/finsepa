/**
 * Pure holding / daily P&L helpers for Phase 2.5 deterministic fixtures.
 * Does not change ledger accounting — documents expected simple long-position math.
 */

export function holdingMarketValue(quantity: number, mark: number): number {
  return quantity * mark;
}

export function holdingUnrealizedPnl(quantity: number, mark: number, avgCost: number): number {
  return holdingMarketValue(quantity, mark) - quantity * avgCost;
}

export function holdingUnrealizedPnlPct(quantity: number, mark: number, avgCost: number): number | null {
  const basis = quantity * avgCost;
  if (!(basis > 0)) return null;
  return (holdingUnrealizedPnl(quantity, mark, avgCost) / basis) * 100;
}

/** Unchanged position held all day: qty × (mark − previous official close). */
export function holdingDailyPnlUnchanged(
  quantity: number,
  mark: number,
  previousOfficialClose: number,
): number {
  return quantity * (mark - previousOfficialClose);
}

/** Average cost for equal-fee-free purchases. */
export function averageCostFromLots(lots: readonly { qty: number; price: number }[]): number | null {
  let shares = 0;
  let cost = 0;
  for (const lot of lots) {
    if (!(lot.qty > 0) || !(lot.price > 0)) continue;
    shares += lot.qty;
    cost += lot.qty * lot.price;
  }
  if (!(shares > 0)) return null;
  return cost / shares;
}
