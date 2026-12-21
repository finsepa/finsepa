import "server-only";

import { unstable_cache } from "next/cache";

import { REVALIDATE_HOT, REVALIDATE_SCREENER_IDENTITY } from "@/lib/data/cache-policy";
import { loadEodhdUsRealtimeQuotes } from "@/lib/market/eodhd-realtime-quotes";
import type { EodhdRealtimePayload } from "@/lib/market/eodhd-realtime";
import type { EodhdTopUniverseRow } from "@/lib/market/eodhd-screener";
import { resolveEquityLogoUrlFromTicker } from "@/lib/screener/resolve-equity-logo-url";
import { getTop500Universe, getTop500UniverseTransientFallback } from "@/lib/screener/top500-companies";

/**
 * Screener v2 — Layer A: Top-500 universe order + PE/mcap fields from the same snapshot,
 * plus logo URLs resolved once per layer refresh (no per-page logo fan-out).
 * Universe prefers cron `top500_market` (see {@link getTop500Universe}); revalidates ~7d.
 */
export type ScreenerCompanyIdentity = {
  ticker: string;
  name: string;
  logoUrl: string;
};

export type ScreenerCompaniesStaticLayer = {
  universe: EodhdTopUniverseRow[];
  /** Resolved once per identity cache window — no per-page logo string work or extra provider calls. */
  identityByTicker: Record<string, ScreenerCompanyIdentity>;
};

function buildIdentityByTicker(universe: readonly EodhdTopUniverseRow[]): Record<string, ScreenerCompanyIdentity> {
  const out: Record<string, ScreenerCompanyIdentity> = {};
  for (const u of universe) {
    const ticker = u.ticker.trim().toUpperCase();
    if (!ticker) continue;
    out[ticker] = {
      ticker,
      name: u.name,
      logoUrl: resolveEquityLogoUrlFromTicker(ticker),
    };
  }
  return out;
}

async function buildScreenerStaticLayerUncached(): Promise<ScreenerCompaniesStaticLayer> {
  const universe = await getTop500Universe();
  // Throwing skips the 7d cache write — an empty universe from a provider blip must not stick for a week.
  if (universe.length === 0) throw new Error("[screener static layer] empty universe — not caching");
  return { universe, identityByTicker: buildIdentityByTicker(universe) };
}

const getScreenerCompaniesStaticLayerCached = unstable_cache(
  buildScreenerStaticLayerUncached,
  ["screener-v2-companies-static-layer-v7-mcap-resort"],
  { revalidate: REVALIDATE_SCREENER_IDENTITY },
);

export async function getScreenerCompaniesStaticLayer(): Promise<ScreenerCompaniesStaticLayer> {
  try {
    return await getScreenerCompaniesStaticLayerCached();
  } catch {
    // Primary universe unavailable: serve the daily hub list for this request only (outside the 7d cache).
    const universe = await getTop500UniverseTransientFallback();
    return { universe, identityByTicker: buildIdentityByTicker(universe) };
  }
}

/**
 * Screener v2 — Layer B: one shared realtime map for all screener tickers (batched HTTP),
 * short TTL so price/1D tracks the market without per-pagination refetch.
 */
export const getScreenerCompaniesMarketSliceLayer = unstable_cache(
  async (tickers: string[]) => {
    if (!tickers.length) return new Map<string, EodhdRealtimePayload>();
    return loadEodhdUsRealtimeQuotes(tickers);
  },
  ["screener-v2-companies-market-slice-layer-v1"],
  { revalidate: REVALIDATE_HOT },
);

/**
 * Full-universe realtime (previous experiments). Kept for possible future use, but
 * not used by the Companies tab payload to avoid cold-start latency.
 */
async function buildScreenerMarketLayerUncached(): Promise<Map<string, EodhdRealtimePayload>> {
  const universe = await getTop500Universe();
  const tickers = universe.map((u) => u.ticker);
  if (!tickers.length) return new Map();
  return loadEodhdUsRealtimeQuotes(tickers);
}

export const getScreenerCompaniesMarketLayer = unstable_cache(
  buildScreenerMarketLayerUncached,
  ["screener-v2-companies-market-layer-v1"],
  { revalidate: REVALIDATE_HOT },
);
