import "server-only";

import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

import { eodhdJson, type ProviderCallCounter } from "@/lib/finsepa-rating/provider.server";
import { ratingDataDir } from "@/lib/finsepa-rating/store.server";
import {
  RATING_INDEXES,
  mergeUniverse,
  parseIndexComponents,
  type IndexComponent,
  type RatingIndexId,
  type RatingUniverse,
} from "@/lib/finsepa-rating/universe";

const universeFile = () => path.join(ratingDataDir(), "universe.json");

export function loadRatingUniverse(): RatingUniverse | null {
  if (!existsSync(universeFile())) return null;
  try {
    return JSON.parse(readFileSync(universeFile(), "utf8")) as RatingUniverse;
  } catch {
    return null;
  }
}

/**
 * Re-fetches S&P 500 / Nasdaq-100 / Dow components (3 fundamentals calls, 30 credits). Indexes
 * that fail or return an implausible count keep their previous members.
 */
export async function refreshRatingUniverse(counter: ProviderCallCounter, now = new Date()) {
  const previous = loadRatingUniverse();
  const fetched: Partial<Record<RatingIndexId, IndexComponent[] | null>> = {};
  for (const idx of RATING_INDEXES) {
    const root = await eodhdJson("fundamentals", idx.symbol, {}, counter);
    fetched[idx.id] = root ? parseIndexComponents(root) : null;
  }
  const merged = mergeUniverse(previous, fetched, now);
  const tmp = `${universeFile()}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(merged.universe, null, 1));
  renameSync(tmp, universeFile());
  return {
    ...merged,
    fetchedCounts: Object.fromEntries(Object.entries(fetched).map(([k, v]) => [k, v?.length ?? null])) as Record<string, number | null>,
  };
}
