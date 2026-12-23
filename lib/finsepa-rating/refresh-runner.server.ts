import "server-only";

import { appendFileSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import {
  BULK_KEEP_DAYS,
  bulkDayFromRows,
  bulkDayReady,
  bulkSessionsNeeded,
  type BulkCloseDay,
} from "@/lib/finsepa-rating/bulk-closes";
import { eodhdBulkLastDay, type ProviderCallCounter } from "@/lib/finsepa-rating/provider.server";
import type { RefreshBar, RefreshJumpExemption } from "@/lib/finsepa-rating/refresh";
import { refreshRatingCloses, type RatingRefreshResult, type RatingRefreshSummary } from "@/lib/finsepa-rating/refresh.server";
import { latestCompletedSession } from "@/lib/finsepa-rating/sessions";
import { listRatingTickers, loadRatingTail, ratingDataDir, type RatingTail } from "@/lib/finsepa-rating/store.server";

/** A lock older than this is considered abandoned (crashed process). */
const LOCK_STALE_MS = 20 * 60 * 1000;

export type RefreshRunState = {
  version: 1;
  lastRun: { at: string; target: string; summary: RatingRefreshSummary } | null;
  /** Tickers that errored for `target`; retried no sooner than {@link ERROR_RETRY_MS}. */
  errors: Record<string, { target: string; at: string; note: string | null }>;
  /** Tickers whose provider had not published `target` yet; re-polled with {@link behindBackoffMs}. */
  behind?: Record<string, { target: string; at: string; polls: number }>;
  /** Last bulk fetch attempt per session that was not ready (coverage below threshold). */
  bulkAttempts?: Record<string, string>;
};

/** Minimum wait before retrying a ticker that failed for the same target session. */
export const ERROR_RETRY_MS = 3 * 60 * 60 * 1000;
/** Wait before re-fetching a bulk session whose coverage was too low to trust. */
export const BULK_RETRY_MS = 30 * 60 * 1000;

/** Re-poll delay after `polls` provider-behind answers for the same session: 15 min doubling, max 6 h. */
export function behindBackoffMs(polls: number): number {
  return Math.min(6 * 60 * 60 * 1000, 15 * 60 * 1000 * 2 ** Math.max(0, polls - 1));
}

const stateFile = () => path.join(ratingDataDir(), "refresh-state.json");
const lockFile = () => path.join(ratingDataDir(), ".refresh.lock");
const logFile = () => path.join(ratingDataDir(), "refresh-log.jsonl");
const bulkDir = () => path.join(ratingDataDir(), "bulk-closes");
const exemptionsFile = () => path.join(ratingDataDir(), "refresh-exemptions.json");

export function loadBulkCloseDays(): Map<string, BulkCloseDay> {
  const out = new Map<string, BulkCloseDay>();
  try {
    for (const f of readdirSync(bulkDir())) {
      if (!/^\d{4}-\d{2}-\d{2}\.json$/.test(f)) continue;
      try {
        const d = JSON.parse(readFileSync(path.join(bulkDir(), f), "utf8")) as BulkCloseDay;
        if (d.version === 1 && d.date === f.slice(0, 10)) out.set(d.date, d);
      } catch {
        /* skip corrupt */
      }
    }
  } catch {
    /* none yet */
  }
  return out;
}

function saveBulkCloseDay(day: BulkCloseDay, keep: number): void {
  mkdirSync(bulkDir(), { recursive: true });
  const file = path.join(bulkDir(), `${day.date}.json`);
  writeFileSync(`${file}.${process.pid}.tmp`, JSON.stringify(day));
  renameSync(`${file}.${process.pid}.tmp`, file);
  const all = readdirSync(bulkDir()).filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort();
  for (const f of all.slice(0, Math.max(0, all.length - keep))) rmSync(path.join(bulkDir(), f), { force: true });
}

export type RefreshExemptions = { version: 1; tickers: Record<string, RefreshJumpExemption[]> };

export function loadRefreshExemptions(): RefreshExemptions {
  try {
    const e = JSON.parse(readFileSync(exemptionsFile(), "utf8")) as RefreshExemptions;
    if (e.version === 1) return e;
  } catch {
    /* none */
  }
  return { version: 1, tickers: {} };
}

export function saveRefreshExemptions(e: RefreshExemptions): void {
  mkdirSync(ratingDataDir(), { recursive: true });
  writeFileSync(`${exemptionsFile()}.${process.pid}.tmp`, JSON.stringify(e, null, 1));
  renameSync(`${exemptionsFile()}.${process.pid}.tmp`, exemptionsFile());
}

function verifiedJumpMap(e: RefreshExemptions): Map<string, Map<string, number>> {
  return new Map(Object.entries(e.tickers).map(([t, list]) => [t, new Map(list.map((x) => [x.date, x.close]))]));
}

/**
 * Ensures trusted bulk days for `sessions` are on disk: at most one bulk call per missing final
 * session, retried no sooner than {@link BULK_RETRY_MS} when coverage was too low to trust.
 */
export async function ensureBulkCloseDays(args: {
  sessions: readonly string[];
  covered: ReadonlySet<string>;
  state: RefreshRunState;
  now: Date;
  fetchRows?: (date: string, counter: ProviderCallCounter) => Promise<Record<string, unknown>[] | null>;
  counter: ProviderCallCounter;
  maxFetches?: number;
}): Promise<Map<string, BulkCloseDay>> {
  const days = loadBulkCloseDays();
  const fetchRows = args.fetchRows ?? ((date, counter) => eodhdBulkLastDay(date, counter));
  let fetches = 0;
  for (const date of args.sessions) {
    const have = days.get(date);
    if (have && bulkDayReady(have, args.covered.size)) continue;
    if (fetches >= (args.maxFetches ?? BULK_KEEP_DAYS)) break;
    const tried = args.state.bulkAttempts?.[date];
    if (tried && args.now.getTime() - Date.parse(tried) < BULK_RETRY_MS) continue;
    fetches++;
    const rows = await fetchRows(date, args.counter);
    const day = rows ? bulkDayFromRows(date, rows, args.covered, args.now) : null;
    if (day && bulkDayReady(day, args.covered.size)) {
      saveBulkCloseDay(day, BULK_KEEP_DAYS);
      days.set(date, day);
      if (args.state.bulkAttempts) delete args.state.bulkAttempts[date];
    } else {
      (args.state.bulkAttempts ??= {})[date] = args.now.toISOString();
      days.delete(date);
    }
  }
  for (const [date, day] of days) if (!bulkDayReady(day, args.covered.size)) days.delete(date);
  return days;
}

/** Bulk daily closes are the default; FINSEPA_RATING_BULK_CLOSES=0 restores per-ticker calls. */
export function bulkClosesEnabled(): boolean {
  return process.env.FINSEPA_RATING_BULK_CLOSES !== "0";
}

export function loadRefreshState(): RefreshRunState {
  try {
    const s = JSON.parse(readFileSync(stateFile(), "utf8")) as RefreshRunState;
    if (s.version === 1) return s;
  } catch {
    /* first run */
  }
  return { version: 1, lastRun: null, errors: {} };
}

function saveRefreshState(s: RefreshRunState): void {
  mkdirSync(ratingDataDir(), { recursive: true });
  const tmp = `${stateFile()}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(s, null, 2));
  renameSync(tmp, stateFile());
}

/** Cross-process lock (dev server, CLI backfill). Returns a release fn or null when held. */
export function acquireFileLock(file: string, now: Date): (() => void) | null {
  mkdirSync(path.dirname(file), { recursive: true });
  try {
    writeFileSync(file, JSON.stringify({ pid: process.pid, at: now.toISOString() }), { flag: "wx" });
  } catch {
    try {
      const held = JSON.parse(readFileSync(file, "utf8")) as { at: string };
      if (now.getTime() - Date.parse(held.at) < LOCK_STALE_MS) return null;
      rmSync(file, { force: true });
      writeFileSync(file, JSON.stringify({ pid: process.pid, at: now.toISOString() }), { flag: "wx" });
    } catch {
      return null;
    }
  }
  return () => rmSync(file, { force: true });
}

/** Last stored session: the daily overlay's, else the record's. */
const storedLastOf = (tail: RatingTail) => tail.overlayLast ?? tail.last;

/** Covered tickers whose stored closes are behind `target` and not in error backoff. */
export function tickersBehind(target: string, state: RefreshRunState, now: Date): string[] {
  return listRatingTickers().filter((t) => {
    const tail = loadRatingTail(t);
    if (!tail) return false;
    const last = storedLastOf(tail);
    if (last >= target) return false;
    const err = state.errors[t];
    if (err && err.target === target && now.getTime() - Date.parse(err.at) < ERROR_RETRY_MS) return false;
    const b = state.behind?.[t];
    return !(b && b.target === target && now.getTime() - Date.parse(b.at) < behindBackoffMs(b.polls));
  });
}

export type CatchUpOutcome =
  | { status: "locked" }
  | { status: "up_to_date"; target: string }
  | { status: "ran"; summary: RatingRefreshSummary; results: RatingRefreshResult[] };

/**
 * Idempotent catch-up: refreshes only tickers behind the latest completed session, under a
 * cross-process lock, recording counts (never provider payloads or credentials).
 */
export async function runRatingCatchUp(args: {
  trigger: string;
  tickers?: string[];
  maxCalls?: number;
  concurrency?: number;
  now?: Date;
  /** Override {@link bulkClosesEnabled} (tests, CLI). */
  bulk?: boolean;
  maxFallback?: number;
  fetchBulkRows?: (date: string, counter: ProviderCallCounter) => Promise<Record<string, unknown>[] | null>;
  fetchBars?: (ticker: string, from: string, to: string) => Promise<RefreshBar[] | null>;
}): Promise<CatchUpOutcome> {
  const now = args.now ?? new Date();
  const release = acquireFileLock(lockFile(), now);
  if (!release) return { status: "locked" };
  try {
    const target = latestCompletedSession(now);
    const state = loadRefreshState();
    const behind = tickersBehind(target, state, now);
    const tickers = args.tickers?.length ? args.tickers.filter((t) => behind.includes(t)) : behind;
    if (!tickers.length) return { status: "up_to_date", target };

    const counter: ProviderCallCounter = { calls: 0, credits: 0 };
    let bulk: { days: Map<string, BulkCloseDay>; maxFallback?: number; retryAbsent: Set<string> } | undefined;
    if (args.bulk ?? bulkClosesEnabled()) {
      const storedLasts = tickers.map((t) => storedLastOf(loadRatingTail(t)!));
      const days = await ensureBulkCloseDays({
        sessions: bulkSessionsNeeded(storedLasts, target),
        covered: new Set(listRatingTickers()),
        state,
        now,
        counter,
        fetchRows: args.fetchBulkRows,
      });
      // Even with no trusted bulk day the run stays on the bulk path, so per-ticker calls remain
      // bounded by the fallback cap. Tickers already backed off once as "behind" for this target
      // get a per-ticker retry, since a cached bulk day never changes.
      const retryAbsent = new Set(tickers.filter((t) => state.behind?.[t]?.target === target));
      bulk = { days, maxFallback: args.maxFallback, retryAbsent };
    }
    const { summary, results } = await refreshRatingCloses({
      tickers,
      now,
      maxCalls: args.maxCalls,
      concurrency: args.concurrency,
      bulk,
      verifiedJumps: verifiedJumpMap(loadRefreshExemptions()),
      fetchBars: args.fetchBars,
    });
    state.behind ??= {};
    for (const r of results) {
      if (r.status === "error") state.errors[r.ticker] = { target, at: now.toISOString(), note: r.note ?? null };
      else if (r.status !== "skipped") delete state.errors[r.ticker];
      if (r.behind === target) {
        const prev = state.behind[r.ticker];
        state.behind[r.ticker] = { target, at: now.toISOString(), polls: prev?.target === target ? prev.polls + 1 : 1 };
      } else if (r.status !== "skipped") delete state.behind[r.ticker];
    }
    for (const [t, b] of Object.entries(state.behind)) if (b.target !== target) delete state.behind[t];
    if (bulk) {
      summary.bulkCalls = counter.calls;
      summary.bulkCredits = counter.credits;
      summary.bulkDays = bulk.days.size;
    }
    state.lastRun = { at: now.toISOString(), target, summary };
    saveRefreshState(state);
    const notes: Record<string, number> = {};
    for (const r of results) for (const n of (r.note ?? "").split(",").filter(Boolean)) {
      const k = n.replace(/_\d{4}-\d{2}-\d{2}$/, "");
      notes[k] = (notes[k] ?? 0) + 1;
    }
    appendFileSync(logFile(), `${JSON.stringify({ at: now.toISOString(), trigger: args.trigger, ...summary, notes })}\n`);
    return { status: "ran", summary, results };
  } finally {
    release();
  }
}
