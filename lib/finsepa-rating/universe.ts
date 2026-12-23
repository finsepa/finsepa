/**
 * Rating coverage universe: S&P 500 + Nasdaq-100 + Dow Jones Industrial Average components
 * (from EODHD index fundamentals) plus explicitly added listings (e.g. Ferrari `RACE`).
 * Listings are deduplicated by normalized ticker; share classes stay distinct (`BRK-B`, `GOOG`, `GOOGL`).
 */

import { normalizeRatingTicker } from "@/lib/finsepa-rating/record";

export type RatingIndexId = "GSPC" | "NDX" | "DJI";

export const RATING_INDEXES: readonly { id: RatingIndexId; symbol: string; label: string; min: number; max: number }[] = [
  { id: "GSPC", symbol: "GSPC.INDX", label: "S&P 500", min: 495, max: 510 },
  { id: "NDX", symbol: "NDX.INDX", label: "Nasdaq-100", min: 98, max: 104 },
  { id: "DJI", symbol: "DJI.INDX", label: "Dow Jones Industrial Average", min: 30, max: 30 },
];

/** Listings rated in addition to index members. */
export const RATING_EXTRA_LISTINGS: readonly { ticker: string; reason: string }[] = [{ ticker: "RACE", reason: "Ferrari N.V. (NYSE, USD; reports in EUR)" }];

export type RatingUniverseMember = { ticker: string; name: string; indexes: (RatingIndexId | "EXTRA")[]; exchange: string | null };

export type RatingUniverse = {
  version: 1;
  fetchedAt: string;
  indexes: Record<RatingIndexId, { count: number; fetchedAt: string }>;
  members: RatingUniverseMember[];
};

export type IndexComponent = { code: string; name: string; exchange: string | null };

/** EODHD `Components` map → listings; drops malformed codes. */
export function parseIndexComponents(root: unknown): IndexComponent[] {
  const comps = (root as { Components?: Record<string, Record<string, unknown>> } | null)?.Components;
  if (!comps || typeof comps !== "object") return [];
  const out: IndexComponent[] = [];
  for (const c of Object.values(comps)) {
    const code = typeof c?.Code === "string" ? c.Code.trim() : "";
    if (!/^[A-Za-z][A-Za-z0-9.\-]{0,9}$/.test(code)) continue;
    out.push({ code, name: typeof c.Name === "string" ? c.Name : code, exchange: typeof c.Exchange === "string" ? c.Exchange : null });
  }
  return out;
}

/**
 * Merges fresh index components into a universe. An index whose fetch failed or whose count is out
 * of its sane range keeps its previous members (partial/error responses never shrink coverage).
 */
export function mergeUniverse(
  previous: RatingUniverse | null,
  fetched: Partial<Record<RatingIndexId, IndexComponent[] | null>>,
  now: Date,
): { universe: RatingUniverse; kept: RatingIndexId[]; updated: RatingIndexId[] } {
  const kept: RatingIndexId[] = [];
  const updated: RatingIndexId[] = [];
  const byIndex = new Map<RatingIndexId, { comps: IndexComponent[]; fetchedAt: string }>();
  for (const idx of RATING_INDEXES) {
    const comps = fetched[idx.id];
    if (comps && comps.length >= idx.min && comps.length <= idx.max) {
      byIndex.set(idx.id, { comps, fetchedAt: now.toISOString() });
      updated.push(idx.id);
    } else if (previous) {
      const prevComps = previous.members
        .filter((m) => m.indexes.includes(idx.id))
        .map((m) => ({ code: m.ticker, name: m.name, exchange: m.exchange }));
      byIndex.set(idx.id, { comps: prevComps, fetchedAt: previous.indexes[idx.id]?.fetchedAt ?? previous.fetchedAt });
      kept.push(idx.id);
    } else {
      byIndex.set(idx.id, { comps: [], fetchedAt: now.toISOString() });
      kept.push(idx.id);
    }
  }
  const members = new Map<string, RatingUniverseMember>();
  const add = (code: string, name: string, exchange: string | null, index: RatingIndexId | "EXTRA") => {
    const ticker = normalizeRatingTicker(code);
    const m = members.get(ticker) ?? { ticker, name, indexes: [], exchange };
    if (!m.indexes.includes(index)) m.indexes.push(index);
    members.set(ticker, m);
  };
  for (const [id, { comps }] of byIndex) for (const c of comps) add(c.code, c.name, c.exchange, id);
  for (const e of RATING_EXTRA_LISTINGS) add(e.ticker, members.get(e.ticker)?.name ?? e.reason, "NYSE", "EXTRA");
  const indexes = Object.fromEntries([...byIndex].map(([id, v]) => [id, { count: v.comps.length, fetchedAt: v.fetchedAt }])) as RatingUniverse["indexes"];
  return {
    universe: { version: 1, fetchedAt: now.toISOString(), indexes, members: [...members.values()].sort((a, b) => a.ticker.localeCompare(b.ticker)) },
    kept,
    updated,
  };
}
