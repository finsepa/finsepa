/**
 * Daily close refresh from one EODHD exchange-wide bulk call per session (~100 credits) instead of
 * one EOD call per covered ticker. Only adjusted closes of covered tickers are kept (no payloads).
 * Bulk bars still pass {@link acceptRefreshBars}; anything that could mix adjustment bases goes to
 * the bounded per-ticker path instead.
 */

import type { RefreshBar } from "@/lib/finsepa-rating/refresh";
import { RATING_REFRESH_MAX_BASIS_DRIFT } from "@/lib/finsepa-rating/refresh";
import { sessionsBetween } from "@/lib/finsepa-rating/sessions";

export type BulkCloseDay = {
  version: 1;
  date: string;
  fetchedAt: string;
  /** Rows in the provider response dated `date` (all US listings), for readiness checks. */
  listed: number;
  /** Covered ticker → adjusted close on `date`. */
  closes: Record<string, number>;
};

/** Share of covered tickers that must be present before a bulk day is trusted as final. */
export const BULK_MIN_COVERAGE = 0.8;
/**
 * One-session move above which a bulk close is not appended directly: splits, special dividends
 * and other re-adjustments change the provider's whole adjusted history, which only a per-ticker
 * fetch (replacing the overlay) can carry. Ordinary dividends stay within the archive's
 * {@link RATING_REFRESH_MAX_BASIS_DRIFT} tolerance and are re-based at the monthly regeneration.
 */
export const BULK_DIRECT_MAX_MOVE = 0.1;
/** Sessions of bulk closes kept on disk (also the deepest bulk catch-up after an outage). */
export const BULK_KEEP_DAYS = 7;
/** Per-ticker fallback calls allowed per catch-up run. */
export const BULK_MAX_FALLBACK = 150;

/** EODHD bulk `code` (e.g. "BRK-B") → rating ticker key. */
export function bulkCodeToTicker(code: string): string {
  return code.trim().toUpperCase();
}

export function bulkDayFromRows(
  date: string,
  rows: readonly Record<string, unknown>[],
  covered: ReadonlySet<string>,
  now: Date,
): BulkCloseDay {
  const closes: Record<string, number> = {};
  let listed = 0;
  for (const row of rows) {
    if (row.date !== date || typeof row.code !== "string") continue;
    listed++;
    const ticker = bulkCodeToTicker(row.code);
    if (!covered.has(ticker)) continue;
    const close = Number(row.adjusted_close);
    if (Number.isFinite(close) && close > 0) closes[ticker] = close;
  }
  return { version: 1, date, fetchedAt: now.toISOString(), listed, closes };
}

export function bulkDayReady(day: BulkCloseDay, coveredCount: number): boolean {
  return coveredCount > 0 && Object.keys(day.closes).length / coveredCount >= BULK_MIN_COVERAGE;
}

export type BulkBarsResult =
  | { status: "bars"; bars: RefreshBar[] }
  /** A session after `storedLast` has no trusted bulk day on disk. */
  | { status: "no_bulk_day"; date: string }
  /** The bulk day exists but this ticker has no close (no trade / provider behind). */
  | { status: "absent"; date: string }
  /** Move or basis drift too large to append without a per-ticker re-adjusted fetch. */
  | { status: "fallback"; date: string; reason: "large_move" | "basis_drift" | "basis_unverified" };

/**
 * Bars for {@link acceptRefreshBars} anchored on the stored last close: the anchor bar is the
 * stored close itself, followed by bulk closes for each later session through `target`. The bulk
 * close for the anchor session must exist and agree with the stored close (same check as the
 * per-ticker overlap), so preliminary or re-adjusted stored closes never get bulk bars appended.
 */
export function bulkRefreshBars(args: {
  ticker: string;
  storedLast: string;
  storedLastClose: number;
  target: string;
  days: ReadonlyMap<string, BulkCloseDay>;
}): BulkBarsResult {
  const anchorDay = args.days.get(args.storedLast);
  if (!anchorDay) return { status: "no_bulk_day", date: args.storedLast };
  const anchor = anchorDay.closes[args.ticker];
  if (anchor === undefined) return { status: "fallback", date: args.storedLast, reason: "basis_unverified" };
  if (Math.abs(anchor / args.storedLastClose - 1) > RATING_REFRESH_MAX_BASIS_DRIFT) {
    return { status: "fallback", date: args.storedLast, reason: "basis_drift" };
  }
  const bars: RefreshBar[] = [{ date: args.storedLast, close: args.storedLastClose }];
  let prev = args.storedLastClose;
  for (const date of sessionsBetween(args.storedLast, args.target)) {
    const day = args.days.get(date);
    if (!day) return { status: "no_bulk_day", date };
    const close = day.closes[args.ticker];
    if (close === undefined) {
      if (bars.length > 1) break;
      return { status: "absent", date };
    }
    if (Math.abs(close / prev - 1) > BULK_DIRECT_MAX_MOVE) return { status: "fallback", date, reason: "large_move" };
    bars.push({ date, close });
    prev = close;
  }
  return { status: "bars", bars };
}

/**
 * Sessions a bulk catch-up should hold for `target`: from the oldest stored last close (the
 * anchor) among behind tickers through `target`, bounded to the newest {@link BULK_KEEP_DAYS}
 * sessions. Tickers older than that window use the per-ticker path.
 */
export function bulkSessionsNeeded(storedLasts: readonly string[], target: string): string[] {
  if (!storedLasts.length) return [];
  const oldest = storedLasts.reduce((a, b) => (a < b ? a : b));
  const sessions = [oldest, ...sessionsBetween(oldest, target)];
  return sessions.slice(-BULK_KEEP_DAYS);
}

/**
 * Modeled credits for one session's close refresh: bulk (100 per missing bulk day) + bounded
 * per-ticker fallbacks vs. the per-ticker baseline (1 per behind ticker).
 */
export function modelDailyCloseCredits(args: { behind: number; bulkDays: number; fallbacks: number }): {
  bulk: number;
  perTicker: number;
} {
  return { bulk: args.bulkDays * 100 + Math.min(args.fallbacks, BULK_MAX_FALLBACK), perTicker: args.behind };
}
