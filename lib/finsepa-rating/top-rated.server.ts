import "server-only";

import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

import { pullRatingObjects, ratingStorageMode } from "@/lib/finsepa-rating/object-store.server";
import { isRatingCovered, loadRatingIndex, ratingDataDir, ratingIndexFile } from "@/lib/finsepa-rating/store.server";
import { isTopRatedSummary, TOP_RATED_SUMMARY_REL, type TopRatedSummary } from "@/lib/finsepa-rating/top-rated";

/**
 * Storage reads for the summary: the coverage manifests the Rating API already uses, the compact
 * close index and the summary itself — small objects, revalidated by ETag on the mirror TTL.
 * Never a per-stock record, overlay or history object.
 */
export const TOP_RATED_STORAGE_OBJECTS = [
  "manifest.json",
  "provider/manifest.json",
  "supplement/manifest.json",
  "index/ratings.json",
  TOP_RATED_SUMMARY_REL,
] as const;

export const topRatedSummaryFile = () => path.join(ratingDataDir(), TOP_RATED_SUMMARY_REL);

let summaryCache: { file: string; at: number; summary: TopRatedSummary | null } | null = null;

function mtime(file: string): number {
  try {
    return statSync(file).mtimeMs;
  } catch {
    return 0;
  }
}

export function loadTopRatedSummary(): TopRatedSummary | null {
  const file = topRatedSummaryFile();
  const at = mtime(file);
  if (!at) return null;
  if (summaryCache?.file !== file || summaryCache.at !== at) {
    let summary: TopRatedSummary | null = null;
    try {
      const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
      summary = isTopRatedSummary(parsed) ? parsed : null;
    } catch {
      summary = null;
    }
    summaryCache = { file, at, summary };
  }
  return summaryCache.summary;
}

/** Latest stored close per ticker from `index/ratings.json` (record or overlay); null without an index. */
function latestCloseFromIndex(): ((ticker: string) => string | null) | undefined {
  if (!existsSync(ratingIndexFile())) return undefined;
  const index = loadRatingIndex();
  if (!index) return undefined;
  return (t) => {
    const row = index.tickers[t];
    if (!row) return null;
    return row[4] && row[4] > row[0] ? row[4] : row[0];
  };
}

/** One batch read for the Top rated API (storage: pull the compact objects into the mirror first). */
export async function loadTopRatedSummaryForApi() {
  if (ratingStorageMode() === "supabase") await pullRatingObjects([...TOP_RATED_STORAGE_OBJECTS]);
  return { summary: loadTopRatedSummary(), isCovered: isRatingCovered, latestClose: latestCloseFromIndex() };
}

/** Offline builder output (local data dir only; never pushed by this module). */
export function writeTopRatedSummary(summary: TopRatedSummary, file = topRatedSummaryFile()): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, JSON.stringify(summary));
  renameSync(tmp, file);
}
