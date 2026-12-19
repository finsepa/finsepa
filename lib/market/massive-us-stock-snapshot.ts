import "server-only";

import { getMassiveApiKey } from "@/lib/env/server";

export type MassiveUsStockLiveQuote = {
  price: number;
  previousClose: number | null;
  /** Today's regular-session day close when the snapshot has one (post-market left column). */
  dayClose: number | null;
  quotedAtSec: number;
  /** True when the upstream row had no usable event time and `quotedAtSec` is fetch time. */
  quotedAtInferred?: true;
};

type MassiveSnapshotJson = {
  status?: string;
  ticker?: {
    ticker?: string;
    updated?: number;
    lastTrade?: { p?: number; t?: number };
    lastQuote?: { p?: number; P?: number; t?: number };
    day?: { c?: number };
    prevDay?: { c?: number };
    min?: { c?: number; t?: number };
  };
};

const FETCH_TIMEOUT_MS = 4_000;

function positive(n: unknown): number | null {
  const v = typeof n === "string" || typeof n === "number" ? Number(n) : NaN;
  return Number.isFinite(v) && v > 0 ? v : null;
}

/** Massive/Polygon trade timestamps are nanoseconds since epoch. */
function quotedAtSecFromNs(ns: unknown, fallbackSec: number): number {
  if (typeof ns !== "number" || !Number.isFinite(ns) || ns <= 0) return fallbackSec;
  // ns → sec; also accept ms if the feed ever returns that scale.
  if (ns > 1e15) return Math.floor(ns / 1e9);
  if (ns > 1e12) return Math.floor(ns / 1e3);
  return Math.floor(ns);
}

/**
 * Single-ticker snapshot — last trade preferred, then last quote mid, then minute/day close.
 * @see https://massive.com/docs/rest/stocks/snapshots/single-ticker-snapshot
 */
export async function fetchMassiveUsStockLiveQuote(
  ticker: string,
): Promise<MassiveUsStockLiveQuote | null> {
  const key = getMassiveApiKey();
  if (!key) return null;

  const sym = ticker.trim().toUpperCase();
  if (!sym) return null;

  const url =
    `https://api.massive.com/v2/snapshot/locale/us/markets/stocks/tickers/` +
    `${encodeURIComponent(sym)}?apiKey=${encodeURIComponent(key)}`;

  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: ac.signal, cache: "no-store" });
    if (!res.ok) return null;
    const json = (await res.json()) as MassiveSnapshotJson;
    if (json.status && json.status !== "OK") return null;

    const row = json.ticker;
    if (!row) return null;

    const nowSec = Math.floor(Date.now() / 1000);
    const trade = positive(row.lastTrade?.p);
    const bid = positive(row.lastQuote?.p);
    const ask = positive(row.lastQuote?.P);
    const mid =
      bid != null && ask != null ? (bid + ask) / 2 : bid ?? ask ?? null;
    const minClose = positive(row.min?.c);
    const dayClose = positive(row.day?.c);
    const price = trade ?? mid ?? minClose ?? dayClose;
    if (price == null) return null;

    const quotedAtSec = quotedAtSecFromNs(
      row.lastTrade?.t ?? row.lastQuote?.t ?? row.min?.t ?? row.updated,
      nowSec,
    );
    // Event time only counts when it belongs to the price actually chosen.
    const ownTs =
      trade != null ? row.lastTrade?.t
      : mid != null ? row.lastQuote?.t
      : minClose != null ? row.min?.t
      : undefined;
    const quotedAtInferred = quotedAtSecFromNs(ownTs, -1) === -1;

    return {
      price,
      previousClose: positive(row.prevDay?.c),
      dayClose: positive(row.day?.c),
      quotedAtSec,
      ...(quotedAtInferred ? { quotedAtInferred: true as const } : {}),
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
