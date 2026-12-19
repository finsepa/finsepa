import "server-only";

import type { EquityProviderRoutingOptions } from "@/lib/market/instrument-identity";
import { fetchTiingoSnapshotQuote, type TiingoSnapshotQuote } from "@/lib/market/tiingo-http";

export type TiingoUsStockLiveQuote = {
  price: number;
  previousClose: number | null;
  quotedAtSec: number;
  /** `quotedAtSec` is fetch time — the Tiingo row had no timestamp. */
  quotedAtInferred?: true;
  stale: boolean;
};

/**
 * Tiingo 24x5 consolidated reference snapshot (`tngoLast`) via shared HTTP layer.
 * @see https://www.tiingo.com/documentation/equity-realtime-stock-data
 */
export async function fetchTiingoUsStockLiveQuote(
  finsepaSymbol: string,
  routing?: EquityProviderRoutingOptions,
): Promise<TiingoUsStockLiveQuote | null> {
  const q: TiingoSnapshotQuote | null = await fetchTiingoSnapshotQuote(finsepaSymbol, routing);
  if (!q) return null;
  return {
    price: q.price,
    previousClose: q.previousClose,
    quotedAtSec: q.quotedAtSec,
    ...(q.quotedAtInferred ? { quotedAtInferred: true as const } : {}),
    stale: q.stale,
  };
}
