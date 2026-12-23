import "server-only";

import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

import { buildRatingPayload } from "@/lib/finsepa-rating/build";
import {
  normalizeRatingTicker,
  type RatingCurrentOverlay,
  type RatingManifest,
  type RatingTickerRecord,
} from "@/lib/finsepa-rating/record";
import { previewCoverage, previewSource, type RatingProviderManifest } from "@/lib/finsepa-rating/preview";
import { ratingMirrorDir, ratingStorageMode } from "@/lib/finsepa-rating/object-store.server";
import { SNAPSHOT_EXPIRY_DAYS, STALE_FALLBACK_NOTE, isRowScorable, mergeArchiveWithFallback } from "@/lib/finsepa-rating/stale-fallback";
import {
  mergeSupplementWithPreview,
  supplementCoverage,
  supplementSource,
  type SupplementManifest,
} from "@/lib/finsepa-rating/supplement";
import type { RatingFullPayload } from "@/lib/finsepa-rating/types";

/** Private server-side data (imported archive + provider overlay). Never served statically. */
export function ratingDataDir(): string {
  const override = process.env.FINSEPA_RATING_DATA_DIR?.trim();
  if (override) return override;
  return ratingStorageMode() === "supabase" ? ratingMirrorDir() : path.join(process.cwd(), "data/finsepa-rating/generated");
}

function mtime(file: string): number {
  try {
    return statSync(file).mtimeMs;
  } catch {
    return 0;
  }
}

let manifestCache: { at: number; manifest: RatingManifest; tickers: Set<string> } | null = null;

export function loadRatingManifest(): RatingManifest | null {
  const file = path.join(ratingDataDir(), "manifest.json");
  const at = mtime(file);
  if (!at) return null;
  if (manifestCache?.at !== at) {
    const manifest = JSON.parse(readFileSync(file, "utf8")) as RatingManifest;
    manifestCache = { at, manifest, tickers: new Set(manifest.tickers) };
  }
  return manifestCache.manifest;
}

/** Covered by the imported archive (full methodology incl. sector Valuation and Opportunity flags). */
export function isArchiveRatingCovered(ticker: string): boolean {
  if (!loadRatingManifest()) return false;
  return manifestCache!.tickers.has(normalizeRatingTicker(ticker));
}

export function listArchiveTickers(): string[] {
  return loadRatingManifest()?.tickers ?? [];
}

export function providerDir(): string {
  return path.join(ratingDataDir(), "provider");
}

let providerCache: { at: number; manifest: RatingProviderManifest } | null = null;

/** Locally generated Preview records (`provider/`), never overriding the archive. */
export function loadProviderManifest(): RatingProviderManifest | null {
  const file = path.join(providerDir(), "manifest.json");
  const at = mtime(file);
  if (!at) return null;
  if (providerCache?.at !== at) {
    try {
      providerCache = { at, manifest: JSON.parse(readFileSync(file, "utf8")) as RatingProviderManifest };
    } catch {
      return providerCache?.manifest ?? null;
    }
  }
  return providerCache.manifest;
}

export function supplementDir(): string {
  return path.join(ratingDataDir(), "supplement");
}

let supplementCache: { at: number; manifest: SupplementManifest; tickers: Set<string> } | null = null;

/** Supplementary archived listings (`supplement/`), outside the 488 sample selection. */
export function loadSupplementManifest(): SupplementManifest | null {
  const file = path.join(supplementDir(), "manifest.json");
  const at = mtime(file);
  if (!at) return null;
  if (supplementCache?.at !== at) {
    try {
      const manifest = JSON.parse(readFileSync(file, "utf8")) as SupplementManifest;
      supplementCache = { at, manifest, tickers: new Set(manifest.tickers) };
    } catch {
      return supplementCache?.manifest ?? null;
    }
  }
  return supplementCache.manifest;
}

export function isSupplementRatingCovered(ticker: string): boolean {
  const k = normalizeRatingTicker(ticker);
  if (isArchiveRatingCovered(k) || !loadSupplementManifest()) return false;
  return supplementCache!.tickers.has(k);
}

export function listSupplementTickers(): string[] {
  const archive = new Set(listArchiveTickers());
  return (loadSupplementManifest()?.tickers ?? []).filter((t) => !archive.has(t));
}

export function isPreviewRatingCovered(ticker: string): boolean {
  const k = normalizeRatingTicker(ticker);
  if (isArchiveRatingCovered(k) || isSupplementRatingCovered(k)) return false;
  return !!loadProviderManifest()?.entries[k];
}

/** Precedence: imported archive (488) → supplementary archived listings → local Preview. */
export function ratingCoverageKind(ticker: string): "archive" | "supplement" | "preview" | null {
  if (isArchiveRatingCovered(ticker)) return "archive";
  if (isSupplementRatingCovered(ticker)) return "supplement";
  return isPreviewRatingCovered(ticker) ? "preview" : null;
}

export function isRatingCovered(ticker: string): boolean {
  return ratingCoverageKind(ticker) != null;
}

/** Archive, supplementary and Preview tickers (the daily close refresh covers all of them). */
export function listRatingTickers(): string[] {
  const archive = listArchiveTickers();
  const supplement = listSupplementTickers();
  const known = new Set([...archive, ...supplement]);
  const preview = Object.keys(loadProviderManifest()?.entries ?? {}).filter((t) => !known.has(t)).sort();
  return [...archive, ...supplement, ...preview];
}

function readRecord(file: string): RatingTickerRecord | null {
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, "utf8")) as RatingTickerRecord;
  } catch {
    return null;
  }
}

export function loadRatingRecord(ticker: string): RatingTickerRecord | null {
  const k = normalizeRatingTicker(ticker);
  const kind = ratingCoverageKind(k);
  if (kind === "archive") return readRecord(path.join(ratingDataDir(), "tickers", `${k}.json`));
  if (kind === "supplement") return loadSupplementRecord(k)?.record ?? null;
  if (kind === "preview") return readRecord(path.join(providerDir(), "tickers", `${k}.json`));
  return null;
}

/** Archived supplementary rows, plus Preview rows only for month-ends after the archive. */
function loadSupplementRecord(k: string): { record: RatingTickerRecord; previewFrom: string | null } | null {
  const supplement = readRecord(path.join(supplementDir(), "tickers", `${k}.json`));
  if (!supplement) return null;
  const preview = loadProviderManifest()?.entries[k] ? readRecord(path.join(providerDir(), "tickers", `${k}.json`)) : null;
  return mergeSupplementWithPreview(supplement, preview);
}

/**
 * Stale archive member with a fresh local Preview: trailing unscorable archived months are covered
 * by Preview rows (read time only). Served only when the result scores the latest close.
 */
function staleFallbackPayload(
  k: string,
  record: RatingTickerRecord,
  manifest: RatingManifest,
  archivePayload: RatingFullPayload,
): RatingFullPayload | null {
  const entry = loadProviderManifest()?.entries[k];
  if (!entry) return null;
  const preview = readRecord(path.join(providerDir(), "tickers", `${k}.json`));
  if (!preview) return null;
  const merged = mergeArchiveWithFallback(record, preview);
  if (!merged) return null;
  const payload = buildRatingPayload(merged.record, manifest, loadRatingOverlay(k), {
    kind: "archive",
    previewFrom: merged.previewFrom,
    archiveScored: archivePayload.asOf.scored,
    note: STALE_FALLBACK_NOTE,
  });
  return payload.asOf.stale ? null : payload;
}

/** Archive members whose archived score doesn't reach their latest stored close. */
export function listStaleArchiveTickers(): string[] {
  return listArchiveTickers().filter((t) => {
    const tail = loadRatingTail(t);
    return tail ? isTailStale(tail) : false;
  });
}

/**
 * What the schedulers need per ticker without the full record: last stored session and close
 * (record, before the daily overlay), last month row and whether it is scorable, and the overlay's
 * last session and close. Production jobs read these from `index/ratings.json`.
 */
export type RatingTail = {
  ticker: string;
  last: string;
  close: number;
  lastMonth: string | null;
  lastMonthScorable: boolean;
  overlayLast: string | null;
  overlayClose: number | null;
};

/** Same rule as `isArchiveStaleAt` at the latest stored close (month rows never pass the prices). */
export function isTailStale(tail: RatingTail): boolean {
  const lastClose = tail.overlayLast && tail.overlayLast > tail.last ? tail.overlayLast : tail.last;
  if (!tail.lastMonth || tail.lastMonth > lastClose || !tail.lastMonthScorable) return true;
  return Date.parse(lastClose) - Date.parse(tail.lastMonth) > SNAPSHOT_EXPIRY_DAYS * 86_400_000;
}

export function computeRatingTail(ticker: string): RatingTail | null {
  const k = normalizeRatingTicker(ticker);
  const record = loadRatingRecord(k);
  if (!record?.dates.length) return null;
  const row = record.months?.at(-1);
  const overlay = loadRatingOverlay(k);
  return {
    ticker: k,
    last: record.dates.at(-1)!,
    close: record.closes.at(-1)!,
    lastMonth: row ? String(row[0]) : null,
    lastMonthScorable: row ? isRowScorable(row) : false,
    overlayLast: overlay?.dates.at(-1) ?? null,
    overlayClose: overlay?.closes.at(-1) ?? null,
  };
}

type IndexRow = [string, number, string | null, 0 | 1, string | null, number | null];
export type RatingIndex = { version: 1; builtAt: string; tickers: Record<string, IndexRow> };

export const ratingIndexFile = () => path.join(ratingDataDir(), "index", "ratings.json");

export function tailToIndexRow(t: RatingTail): IndexRow {
  return [t.last, t.close, t.lastMonth, t.lastMonthScorable ? 1 : 0, t.overlayLast, t.overlayClose];
}

let indexCache: { at: number; index: RatingIndex } | null = null;

export function loadRatingIndex(): RatingIndex | null {
  const file = ratingIndexFile();
  const at = mtime(file);
  if (!at) return null;
  if (indexCache?.at !== at) indexCache = { at, index: JSON.parse(readFileSync(file, "utf8")) as RatingIndex };
  return indexCache.index;
}

export function writeRatingIndex(index: RatingIndex): void {
  writeAtomic(ratingIndexFile(), JSON.stringify(index));
}

/**
 * Tail for the schedulers. Local mode reads the record and overlay; storage mode uses the index,
 * with the overlay taken from the mirror when the job pulled it.
 */
export function loadRatingTail(ticker: string): RatingTail | null {
  const k = normalizeRatingTicker(ticker);
  if (ratingStorageMode() !== "supabase") return computeRatingTail(k);
  const row = loadRatingIndex()?.tickers[k];
  if (!row) return null;
  const overlay = existsSync(overlayFile(k)) ? loadRatingOverlay(k) : null;
  return {
    ticker: k,
    last: row[0],
    close: row[1],
    lastMonth: row[2],
    lastMonthScorable: row[3] === 1,
    overlayLast: overlay ? (overlay.dates.at(-1) ?? null) : row[4],
    overlayClose: overlay ? (overlay.closes.at(-1) ?? null) : row[5],
  };
}

function writeAtomic(file: string, body: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, body);
  renameSync(tmp, file);
}

/** Writes a Preview record (callers hold the provider lock and update the manifest after). */
export function writeProviderRecord(record: RatingTickerRecord): void {
  writeAtomic(path.join(providerDir(), "tickers", `${normalizeRatingTicker(record.ticker)}.json`), JSON.stringify(record));
}

export function writeProviderManifest(manifest: RatingProviderManifest): void {
  writeAtomic(path.join(providerDir(), "manifest.json"), JSON.stringify(manifest, null, 1));
}

function overlayFile(ticker: string): string {
  return path.join(ratingDataDir(), "current", `${normalizeRatingTicker(ticker)}.json`);
}

export function loadRatingOverlay(ticker: string): RatingCurrentOverlay | null {
  const file = overlayFile(ticker);
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, "utf8")) as RatingCurrentOverlay;
  } catch {
    return null;
  }
}

export function writeRatingOverlay(overlay: RatingCurrentOverlay): void {
  writeAtomic(overlayFile(overlay.ticker), JSON.stringify(overlay));
}

const PAYLOAD_CACHE_MAX = 32;
const payloadCache = new Map<string, { key: string; payload: RatingFullPayload }>();

/**
 * Full payload plus price-only history before the rating window (on request).
 * Callers must enforce the plan gate first.
 */
export async function loadRatingPayloadWithHistory(ticker: string): Promise<RatingFullPayload | null> {
  const payload = loadRatingPayload(ticker);
  const record = payload ? loadRatingRecord(ticker) : null;
  if (!payload || !record) return payload;
  const { loadRatingPriceHistory } = await import("@/lib/finsepa-rating/history.server");
  return { ...payload, history: await loadRatingPriceHistory(record, payload.asOf.close) };
}

/**
 * Full payload for a covered ticker. Callers must enforce the plan gate first.
 * `archiveOnly` (alerts): never apply the stale-archive Preview fallback.
 */
export function loadRatingPayload(ticker: string, opts: { archiveOnly?: boolean } = {}): RatingFullPayload | null {
  const k = normalizeRatingTicker(ticker);
  const manifest = loadRatingManifest();
  const kind = manifest ? ratingCoverageKind(k) : null;
  if (!manifest || !kind) return null;
  const fallbackOk = kind === "archive" && !opts.archiveOnly;
  const cacheKey = `${manifestCache!.at}:${kind === "archive" && !fallbackOk ? "a" : `${providerCache?.at}:${supplementCache?.at}`}:${mtime(overlayFile(k))}`;
  const cacheId = fallbackOk ? `${k}#f` : k;
  const hit = payloadCache.get(cacheId);
  if (hit?.key === cacheKey) {
    payloadCache.delete(cacheId);
    payloadCache.set(cacheId, hit);
    return hit.payload;
  }
  let payload: RatingFullPayload;
  if (kind === "supplement") {
    const merged = loadSupplementRecord(k);
    const supp = loadSupplementManifest();
    if (!merged || !supp) return null;
    payload = buildRatingPayload(merged.record, supplementSource(supp), loadRatingOverlay(k), supplementCoverage(supp, merged.previewFrom));
  } else {
    const record = loadRatingRecord(k);
    if (!record) return null;
    const entry = kind === "preview" ? loadProviderManifest()?.entries[k] : null;
    payload = entry
      ? buildRatingPayload(record, previewSource(entry), loadRatingOverlay(k), previewCoverage(entry))
      : buildRatingPayload(record, manifest, loadRatingOverlay(k));
    if (fallbackOk && payload.asOf.stale) payload = staleFallbackPayload(k, record, manifest, payload) ?? payload;
  }
  payloadCache.set(cacheId, { key: cacheKey, payload });
  if (payloadCache.size > PAYLOAD_CACHE_MAX) payloadCache.delete(payloadCache.keys().next().value!);
  return payload;
}
