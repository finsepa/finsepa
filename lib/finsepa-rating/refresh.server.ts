import "server-only";

import { fetchEodhdEodDaily } from "@/lib/market/eodhd-eod";
import { BULK_MAX_FALLBACK, bulkRefreshBars, type BulkCloseDay } from "@/lib/finsepa-rating/bulk-closes";
import { acceptRefreshBars, overlayFromBars, planOverlayUpdate, type RefreshBar } from "@/lib/finsepa-rating/refresh";
import { addDaysYmd, latestCompletedSession } from "@/lib/finsepa-rating/sessions";
import { listRatingTickers, loadRatingOverlay, loadRatingTail, writeRatingOverlay } from "@/lib/finsepa-rating/store.server";

export type RatingRefreshResult = {
  ticker: string;
  status: "updated" | "unchanged" | "current" | "skipped" | "error";
  sessions: number;
  lastClose: string | null;
  note?: string;
  /** How the closes were obtained: one shared bulk call, or a per-ticker EOD call. */
  via?: "bulk" | "ticker";
  /** Session the provider had not published yet for this ticker (drives poll backoff). */
  behind?: string;
};

export type RatingRefreshSummary = {
  target: string;
  requested: number;
  providerCalls: number;
  updated: number;
  unchanged: number;
  current: number;
  errors: number;
  skipped: number;
  aborted: string | null;
  /** Tickers updated from bulk closes / per-ticker calls made as bulk fallbacks. */
  viaBulk?: number;
  fallbackCalls?: number;
  /** Bulk calls / credits spent this run (including not-ready or empty responses) and bulk sessions available. */
  bulkCalls?: number;
  bulkCredits?: number;
  bulkDays?: number;
};

/** Calendar days fetched before the archive's last session so the overlap bar is always included. */
const OVERLAP_LOOKBACK_DAYS = 10;
/** Consecutive empty provider responses after which the run stops (budget cap or outage). */
const MAX_CONSECUTIVE_EMPTY = 8;
const RETRY_DELAY_MS = 1500;

/**
 * Close refresh for covered tickers, only for tickers whose stored closes are behind the latest
 * completed session. With `bulk` days on disk, closes come from the shared exchange-wide bulk
 * response (no per-ticker call); per-ticker EOD calls are the bounded fallback for tickers the
 * bulk path cannot append safely. Without `bulk`, at most one EOD call per ticker (plus one retry
 * on an empty response). Fundamentals stay on the month-end snapshot, so ratings go grey once
 * that snapshot is older than 35 days (cadence rule) — no scores are invented past it.
 */
export async function refreshRatingCloses(args: {
  tickers?: string[];
  shard?: number;
  shards?: number;
  now?: Date;
  /** Hard cap on provider calls for this run (default 600). */
  maxCalls?: number;
  concurrency?: number;
  fetchBars?: (ticker: string, from: string, to: string) => Promise<RefreshBar[] | null>;
  sleep?: (ms: number) => Promise<void>;
  bulk?: {
    days: ReadonlyMap<string, BulkCloseDay>;
    maxFallback?: number;
    /** Tickers absent from the cached target bulk day that are due a per-ticker retry (after backoff). */
    retryAbsent?: ReadonlySet<string>;
  };
  /** Ticker → session → corroborated close for a verified large move. */
  verifiedJumps?: ReadonlyMap<string, ReadonlyMap<string, number>>;
}): Promise<{ summary: RatingRefreshSummary; results: RatingRefreshResult[] }> {
  const now = args.now ?? new Date();
  const target = latestCompletedSession(now);
  const fetchBars = args.fetchBars ?? ((t, from, to) => fetchEodhdEodDaily(t, from, to, "adjusted"));
  const sleep = args.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const maxCalls = Math.max(0, args.maxCalls ?? 600);
  const concurrency = Math.min(8, Math.max(1, args.concurrency ?? 4));
  const maxFallback = Math.max(0, args.bulk?.maxFallback ?? BULK_MAX_FALLBACK);

  let tickers = args.tickers?.length ? args.tickers : listRatingTickers();
  if (args.shards && args.shards > 1 && args.shard != null) {
    tickers = tickers.filter((_, i) => i % args.shards! === args.shard);
  }

  const results: RatingRefreshResult[] = [];
  let calls = 0;
  let fallbackCalls = 0;
  let consecutiveEmpty = 0;
  let aborted: string | null = null;

  const fetchOnce = async (ticker: string, from: string): Promise<RefreshBar[] | null> => {
    if (calls >= maxCalls) {
      aborted ??= "max_calls";
      return null;
    }
    calls++;
    return fetchBars(ticker, from, target);
  };

  const behindOf = (notes: readonly string[]) => notes.find((n) => n.startsWith("provider_behind_"))?.slice("provider_behind_".length);

  const refreshOne = async (ticker: string): Promise<RatingRefreshResult> => {
    const record = loadRatingTail(ticker);
    if (!record) return { ticker, status: "skipped", sessions: 0, lastClose: null, note: "not_covered" };
    const archiveLast = record.last;
    const archiveLastClose = record.close;
    const existing = loadRatingOverlay(record.ticker);
    const storedLast = existing?.dates.at(-1) ?? archiveLast;
    const storedLastClose = existing?.closes.at(-1) ?? archiveLastClose;
    const kept = { sessions: existing?.dates.length ?? 0, lastClose: storedLast };
    if (storedLast >= target) return { ticker, status: "current", ...kept };
    const verifiedJumps = args.verifiedJumps?.get(record.ticker);

    let fallbackNote: string | null = null;
    if (args.bulk) {
      const b = bulkRefreshBars({ ticker: record.ticker, storedLast, storedLastClose, target, days: args.bulk.days });
      if (b.status === "bars") {
        const res = acceptRefreshBars({ archiveLastDate: storedLast, archiveLastClose: storedLastClose, bars: b.bars, now, through: target, verifiedJumps });
        const stored: RefreshBar[] = (existing?.dates ?? []).map((date, i) => ({ date, close: existing!.closes[i]! }));
        const fresh = res.accepted.filter((x) => x.date > storedLast);
        const behind = behindOf(res.notes);
        if (fresh.length) writeRatingOverlay(overlayFromBars(record.ticker, [...stored, ...fresh], now));
        const note = [res.rejected, ...res.notes].filter(Boolean).join(",");
        return {
          ticker,
          status: res.rejected && !fresh.length ? "error" : fresh.length ? "updated" : "unchanged",
          sessions: stored.length + fresh.length,
          lastClose: fresh.at(-1)?.date ?? storedLast,
          note: note || undefined,
          via: "bulk",
          behind,
        };
      }
      if (b.status === "absent" && b.date === target && !args.bulk.retryAbsent?.has(record.ticker)) {
        // Not in the latest bulk day: usually no trade yet or unpublished — back off, no call.
        return { ticker, status: "unchanged", ...kept, note: `provider_behind_${b.date}`, via: "bulk", behind: b.date };
      }
      fallbackNote = b.status === "fallback" ? `bulk_${b.reason}_${b.date}` : `bulk_${b.status}_${b.date}`;
      if (fallbackCalls >= maxFallback) {
        return { ticker, status: "skipped", ...kept, note: `${fallbackNote},fallback_cap` };
      }
      fallbackCalls++;
    }
    if (aborted) return { ticker, status: "skipped", ...kept, note: aborted };

    const from = addDaysYmd(archiveLast, -OVERLAP_LOOKBACK_DAYS);
    try {
      let bars = await fetchOnce(record.ticker, from);
      if (!bars && !aborted) {
        await sleep(RETRY_DELAY_MS);
        bars = await fetchOnce(record.ticker, from);
      }
      if (!bars) {
        if (aborted) return { ticker, status: "skipped", ...kept, note: aborted };
        if (++consecutiveEmpty >= MAX_CONSECUTIVE_EMPTY) aborted ??= "provider_unavailable";
        return { ticker, status: "error", ...kept, note: "provider_empty" };
      }
      consecutiveEmpty = 0;
      const res = acceptRefreshBars({ archiveLastDate: archiveLast, archiveLastClose, bars, now, through: target, verifiedJumps });
      const plan = planOverlayUpdate(existing, res.accepted);
      if (plan.action === "write") writeRatingOverlay(overlayFromBars(record.ticker, plan.bars, now));
      const note = [fallbackNote, res.rejected, plan.note, ...res.notes.filter((n) => !n.startsWith("duplicate_collapsed"))].filter(Boolean).join(",");
      return {
        ticker,
        status: res.rejected && plan.action !== "write" ? "error" : plan.action === "write" ? "updated" : "unchanged",
        sessions: plan.bars.length,
        lastClose: plan.bars.at(-1)?.date ?? archiveLast,
        note: note || undefined,
        via: "ticker",
        behind: behindOf(res.notes),
      };
    } catch (e) {
      return { ticker, status: "error", ...kept, note: e instanceof Error ? e.name : "refresh_failed" };
    }
  };

  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(concurrency, tickers.length) }, async () => {
      while (next < tickers.length) {
        const t = tickers[next++]!;
        results.push(await refreshOne(t));
      }
    }),
  );
  results.sort((a, b) => a.ticker.localeCompare(b.ticker));

  const count = (s: RatingRefreshResult["status"]) => results.filter((r) => r.status === s).length;
  return {
    summary: {
      target,
      requested: tickers.length,
      providerCalls: calls,
      updated: count("updated"),
      unchanged: count("unchanged"),
      current: count("current"),
      errors: count("error"),
      skipped: count("skipped"),
      aborted,
      ...(args.bulk ? { viaBulk: results.filter((r) => r.via === "bulk" && r.status === "updated").length, fallbackCalls } : {}),
    },
    results,
  };
}
