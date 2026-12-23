import "server-only";

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

import { fetchEodhdEodDaily } from "@/lib/market/eodhd-eod";
import { RATING_DISPLAY_FROM } from "@/lib/finsepa-rating/build";
import { RATING_HISTORY_YEARS, stitchProviderHistory, yearsBefore } from "@/lib/finsepa-rating/history";
import { normalizeRatingTicker, type RatingTickerRecord } from "@/lib/finsepa-rating/record";
import { ratingDataDir } from "@/lib/finsepa-rating/store.server";
import type { RatingPriceHistory } from "@/lib/finsepa-rating/types";

/** Provider history is re-fetched at most weekly per ticker (adjusted closes can be restated). */
const PROVIDER_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** After a failed provider call, don't retry for this long (per process). */
const FAILURE_TTL_MS = 60 * 60 * 1000;
/** Archive sessions after its first date fetched alongside, to measure the price basis. */
const OVERLAP_DAYS = 60;

type ProviderCache = {
  version: 1;
  ticker: string;
  archiveFirst: string;
  from: string;
  fetchedAt: string;
  dates: string[];
  closes: number[];
  factor: number | null;
  note: string | null;
};

const failures = new Map<string, number>();
const inflight = new Map<string, Promise<ProviderCache | null>>();

function cacheFile(ticker: string): string {
  return path.join(ratingDataDir(), "history", `${normalizeRatingTicker(ticker)}.json`);
}

function readCache(ticker: string): ProviderCache | null {
  const file = cacheFile(ticker);
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, "utf8")) as ProviderCache;
  } catch {
    return null;
  }
}

function writeCache(entry: ProviderCache): void {
  const file = cacheFile(entry.ticker);
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, JSON.stringify(entry));
  renameSync(tmp, file);
}

function addDays(ymd: string, days: number): string {
  const t = new Date(`${ymd}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + days);
  return t.toISOString().slice(0, 10);
}

async function providerHistory(record: RatingTickerRecord, from: string, now: number): Promise<ProviderCache | null> {
  const archiveFirst = record.dates[0]!;
  const cached = readCache(record.ticker);
  if (cached && cached.archiveFirst === archiveFirst && cached.from <= from && now - Date.parse(cached.fetchedAt) < PROVIDER_TTL_MS) {
    return cached;
  }
  const key = `${record.ticker}:${from}`;
  if ((failures.get(key) ?? 0) > now) return cached;
  const running = inflight.get(key);
  if (running) return running;

  const task = (async () => {
    const bars = await fetchEodhdEodDaily(record.ticker, from, addDays(archiveFirst, OVERLAP_DAYS), "adjusted");
    if (!bars) {
      failures.set(key, now + FAILURE_TTL_MS);
      return cached;
    }
    const stitched = stitchProviderHistory({ archiveDates: record.dates, archiveCloses: record.closes, bars, from });
    const entry: ProviderCache = {
      version: 1,
      ticker: record.ticker,
      archiveFirst,
      from,
      fetchedAt: new Date(now).toISOString(),
      dates: stitched.ok ? stitched.dates : [],
      closes: stitched.ok ? stitched.closes : [],
      factor: stitched.ok ? stitched.factor : null,
      note: stitched.ok ? (stitched.truncatedAt ? `truncated_before:${stitched.truncatedAt}` : null) : stitched.reason,
    };
    writeCache(entry);
    return entry;
  })().finally(() => inflight.delete(key));
  inflight.set(key, task);
  return task;
}

const round2 = (v: number) => Math.round(v * 100) / 100;

/**
 * Price-only sessions from 20 calendar years before `latestClose` up to the rating display start.
 * Callers must enforce the plan gate first. Provider data is fetched only when the archive's own
 * closes don't reach back far enough, and is cached on disk.
 */
export async function loadRatingPriceHistory(
  record: RatingTickerRecord,
  latestClose: string,
  now: number = Date.now(),
): Promise<RatingPriceHistory> {
  const requestedFrom = yearsBefore(latestClose, RATING_HISTORY_YEARS);
  const sources: RatingPriceHistory["sources"] = [];
  const d: string[] = [];
  const c: number[] = [];
  let providerNote: string | null = null;

  const archiveFirst = record.dates[0]!;
  if (archiveFirst > requestedFrom) {
    const provider = await providerHistory(record, requestedFrom, now);
    if (!provider) providerNote = "provider_unavailable";
    else {
      providerNote = provider.note;
      const keep = provider.dates.map((date, i) => [date, provider.closes[i]!] as const).filter(([date]) => date >= requestedFrom);
      if (keep.length) {
        for (const [date, close] of keep) {
          d.push(date);
          c.push(close);
        }
        sources.push({ kind: "provider", from: keep[0]![0], to: keep.at(-1)![0], sessions: keep.length, factor: provider.factor ?? undefined });
      }
    }
  }

  let archiveSessions = 0;
  for (let i = 0; i < record.dates.length && record.dates[i]! < RATING_DISPLAY_FROM; i++) {
    if (record.dates[i]! < requestedFrom) continue;
    d.push(record.dates[i]!);
    c.push(round2(record.closes[i]!));
    archiveSessions++;
  }
  if (archiveSessions) {
    const firstIdx = d.length - archiveSessions;
    sources.push({ kind: "archive", from: d[firstIdx]!, to: d.at(-1)!, sessions: archiveSessions });
  }
  return { d, c, requestedFrom, sources, providerNote };
}
