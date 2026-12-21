import type { EodhdTopUniverseRow } from "@/lib/market/eodhd-screener";

export type TopCompanyUniverseRow = EodhdTopUniverseRow;

/**
 * Hide from screener top-500 only (search / stock routes still work via EODHD search).
 * GOOG — Alphabet Class C (list GOOGL). SKHY / SKHYY — OTC ADRs for SK hynix.
 * CCZ — Comcast Holdings exchangeable notes (ZONES), not Comcast common (CMCSA).
 */
const SCREENER_TOP500_EXCLUDED_TICKERS = new Set(["GOOG", "SKHY", "SKHYY", "CCZ"]);

/** Reject tiny/poisoned cron blobs so we fall back to EODHD instead of caching a bad list for 7d. */
export const TOP500_SNAPSHOT_MIN_ROWS = 100;

export function filterScreenerTop500ExcludedTickers<T extends { ticker: string }>(
  rows: readonly T[],
): T[] {
  return rows.filter((r) => !SCREENER_TOP500_EXCLUDED_TICKERS.has(r.ticker.trim().toUpperCase()));
}

/** Apply screener exclusions + length gate for `top500_market` reads. */
/**
 * Daily `hub_us_equity_mcap` entries → Top-500 universe rows (identity + market cap only), market-cap desc.
 * Null when too few usable rows — callers treat that as no fallback.
 */
export function top500RowsFromUsEquityMcap(
  entries: Iterable<readonly [string, { name: string; marketCapUsd: number }]>,
  isLikelyEtf: (name: string) => boolean,
): TopCompanyUniverseRow[] | null {
  const rows: TopCompanyUniverseRow[] = [];
  for (const [rawTicker, { name, marketCapUsd }] of entries) {
    const ticker = rawTicker.trim().toUpperCase();
    const label = name?.trim() || ticker;
    if (!ticker || !(marketCapUsd > 0) || isLikelyEtf(label)) continue;
    rows.push({
      ticker,
      name: label,
      exchange: null,
      sector: null,
      industry: null,
      marketCapUsd,
      adjustedClose: null,
      refund1dP: null,
      refund5dP: null,
      refund1mP: null,
      refundYtdP: null,
      closes5d: null,
      earningsShare: null,
    });
  }
  return normalizeTop500SnapshotRows(rows);
}

export function normalizeTop500SnapshotRows(
  rows: readonly TopCompanyUniverseRow[] | null | undefined,
): TopCompanyUniverseRow[] | null {
  if (!rows?.length) return null;
  const filtered = filterScreenerTop500ExcludedTickers(rows);
  if (filtered.length < TOP500_SNAPSHOT_MIN_ROWS) return null;
  // Always re-assert market-cap order — a shuffled cron blob must not become Companies #1–N.
  const sorted = [...filtered].sort(
    (a, b) => b.marketCapUsd - a.marketCapUsd || a.ticker.localeCompare(b.ticker),
  );
  return sorted.slice(0, 500);
}
