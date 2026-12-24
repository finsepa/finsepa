import "server-only";

import { unstable_cache } from "next/cache";

import { REVALIDATE_STATIC } from "@/lib/data/cache-policy";
import { fetchEodhdTopEtfsByMarketCap } from "@/lib/market/eodhd-screener";
import {
  buildScreenerEtfUniverse,
  CURATED_US_ETFS_TOP100,
  SCREENER_ETFS_TOP_N,
  type EtfUniverseMeta,
} from "@/lib/screener/screener-etfs-universe-model";

export { SCREENER_ETFS_TOP_N } from "@/lib/screener/screener-etfs-universe-model";

export type EtfTableRow = {
  name: string;
  /** US ticker (e.g. QQQ). */
  symbol: string;
  value: number;
  change1D: number;
  change1M: number | null;
  changeYTD: number | null;
};

export type ScreenerEtfMeta = EtfUniverseMeta;

/**
 * One cached EODHD screener call (sector = ETFs, limit 100) → top {@link SCREENER_ETFS_TOP_N} by provider
 * AUM; curated list fills gaps. Shared by every visitor, cron ingest and derived metrics.
 */
async function loadScreenerEtfsTopUncached(): Promise<ScreenerEtfMeta[]> {
  const remote = await fetchEodhdTopEtfsByMarketCap(SCREENER_ETFS_TOP_N);
  return buildScreenerEtfUniverse(remote, CURATED_US_ETFS_TOP100, SCREENER_ETFS_TOP_N);
}

/** Key bumped from `screener-etfs-top20-v2` so a cached 20-row universe never outlives the expansion. */
export const getScreenerEtfsTop = unstable_cache(loadScreenerEtfsTopUncached, ["screener-etfs-top100-v3"], {
  revalidate: REVALIDATE_STATIC,
});

export function screenerEtfTickers(metas: readonly ScreenerEtfMeta[]): string[] {
  return metas.map((m) => m.ticker.trim().toUpperCase());
}
