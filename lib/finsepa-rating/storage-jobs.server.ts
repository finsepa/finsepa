import "server-only";

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

import {
  acquireRatingStorageLock,
  deleteRatingObjects,
  listRatingObjects,
  loadRatingWriter,
  pullRatingDir,
  pullRatingObjects,
  pushChangedRatingObjects,
  pushRatingFiles,
  ratingMirrorDir,
} from "@/lib/finsepa-rating/object-store.server";
import { runPreviewGeneration, type PreviewRunOutcome } from "@/lib/finsepa-rating/preview-runner.server";
import { normalizeRatingTicker } from "@/lib/finsepa-rating/record";
import { runRatingCatchUp, type CatchUpOutcome } from "@/lib/finsepa-rating/refresh-runner.server";
import {
  isRatingCovered,
  listRatingTickers,
  loadProviderManifest,
  loadRatingIndex,
  loadRatingManifest,
  loadRatingOverlay,
  loadRatingPayload,
  loadRatingPayloadWithHistory,
  loadRatingRecord,
  ratingCoverageKind,
  ratingDataDir,
  tailToIndexRow,
  writeRatingIndex,
  type RatingIndex,
} from "@/lib/finsepa-rating/store.server";
import {
  isTopRatedBuildProgress,
  isTopRatedSummary,
  runTopRatedBuildStep,
  TOP_RATED_BUILD_REL,
  TOP_RATED_SUMMARY_REL,
  topRatedBuildDecision,
  topRatedCoverageGuard,
  topRatedPublishGuard,
  topRatedRefusalActive,
  type TopRatedBuildDecision,
  type TopRatedGuardReason,
} from "@/lib/finsepa-rating/top-rated";
import type { RatingFullPayload } from "@/lib/finsepa-rating/types";

const MANIFESTS = ["manifest.json", "provider/manifest.json", "supplement/manifest.json"];

// ── Read path (rating API) ──────────────────────────────────────────────────────────────────

/** Coverage check for the API: manifests come from private storage (revalidated every 2 min). */
export async function isRatingCoveredFromStorage(ticker: string): Promise<boolean> {
  await pullRatingObjects(MANIFESTS);
  return isRatingCovered(ticker);
}

/** Objects one payload reads: record(s) by coverage kind, the daily overlay, and the history cache. */
function payloadObjects(k: string, history: boolean): string[] {
  const kind = ratingCoverageKind(k);
  if (!kind) return [];
  const preview = loadProviderManifest()?.entries[k] ? [`provider/tickers/${k}.json`] : [];
  const records = kind === "archive" ? [`tickers/${k}.json`, ...preview] : kind === "supplement" ? [`supplement/tickers/${k}.json`, ...preview] : preview;
  return [...records, `current/${k}.json`, ...(history ? [`history/${k}.json`] : [])];
}

/** Full payload from private storage. Callers must enforce the plan gate first. */
export async function loadRatingPayloadFromStorage(ticker: string, opts: { history: boolean }): Promise<RatingFullPayload | null> {
  const k = normalizeRatingTicker(ticker);
  await pullRatingObjects(MANIFESTS);
  await pullRatingObjects(payloadObjects(k, opts.history));
  if (!opts.history) return loadRatingPayload(k);
  const file = path.join(ratingDataDir(), "history", `${k}.json`);
  const before = existsSync(file) ? statSync(file).mtimeMs : 0;
  const payload = await loadRatingPayloadWithHistory(k);
  // A provider history fetch (at most weekly per ticker) is stored for every instance.
  if (existsSync(file) && statSync(file).mtimeMs !== before) await pushRatingFiles([`history/${k}.json`], ratingMirrorDir()).catch(() => undefined);
  return payload;
}

// ── Rating alerts (read-only) ────────────────────────────────────────────────────────────────

/** Manifests and the index, revalidated, before coverage and close checks. */
export async function pullRatingAlertManifests(): Promise<void> {
  await pullRatingObjects([...MANIFESTS, "index/ratings.json"], { fresh: true });
}

export const RATING_ALERT_PULL_BATCH = 50;

/**
 * Exactly the objects the Rating API reads for each ticker's payload (record(s) by coverage kind,
 * Preview record where one exists, daily overlay), revalidated, `batch` tickers at a time.
 */
export async function pullRatingAlertObjects(tickers: readonly string[], batch = RATING_ALERT_PULL_BATCH): Promise<void> {
  for (let i = 0; i < tickers.length; i += batch) {
    const rels = tickers.slice(i, i + batch).flatMap((t) => payloadObjects(normalizeRatingTicker(t), false));
    await pullRatingObjects(rels, { fresh: true, concurrency: 16 });
  }
}

// ── Scheduled jobs (production writer) ───────────────────────────────────────────────────────

/** Jobs start from storage, never from a warm instance's older copy. */
function resetMirror(): void {
  rmSync(ratingMirrorDir(), { recursive: true, force: true });
}

export type StorageJobOutcome<T> =
  | { status: "not_writer"; writer: string | null }
  | { status: "locked" }
  | { status: "done"; outcome: T; pushed: number; ms: number };

/** Both jobs rewrite `index/ratings.json`, so they share one lock (an overlapping run retries next hour). */
const JOB_LOCK = "jobs";

async function asWriter<T>(staleMs: number, fn: () => Promise<T>): Promise<StorageJobOutcome<T>> {
  const writer = await loadRatingWriter();
  if (writer?.writer !== "production") return { status: "not_writer", writer: writer?.writer ?? null };
  const release = await acquireRatingStorageLock(JOB_LOCK, staleMs);
  if (!release) return { status: "locked" };
  const start = Date.now();
  try {
    resetMirror();
    const outcome = await fn();
    const pushed = await pushChangedRatingObjects(start);
    return { status: "done", outcome, pushed: pushed.length, ms: Date.now() - start };
  } finally {
    await release();
  }
}

function indexOrThrow(): RatingIndex {
  const index = loadRatingIndex();
  if (!index) throw new Error("rating_index_missing");
  return index;
}

/**
 * Daily close catch-up against storage: only the index, state and bulk days are read up front,
 * then the overlays of tickers that are behind. The index is updated for every overlay written.
 */
export async function runStorageCloseRefresh(
  now = new Date(),
  providers: Pick<Parameters<typeof runRatingCatchUp>[0], "fetchBulkRows" | "fetchBars"> = {},
): Promise<StorageJobOutcome<CatchUpOutcome>> {
  return asWriter(20 * 60_000, async () => {
    await pullRatingObjects([...MANIFESTS, "index/ratings.json", "refresh-state.json", "refresh-exemptions.json"], { fresh: true });
    await pullRatingDir("bulk-closes");
    const index = indexOrThrow();
    // Overlays of everything not yet at the latest session (cheap: the index knows the last dates).
    const tickers = listRatingTickers().filter((t) => index.tickers[t]);
    const { latestCompletedSession } = await import("@/lib/finsepa-rating/sessions");
    const target = latestCompletedSession(now);
    const behind = tickers.filter((t) => (index.tickers[t]![4] ?? index.tickers[t]![0]) < target);
    if (!behind.length) return { status: "up_to_date", target } as CatchUpOutcome;
    await pullRatingObjects(behind.map((t) => `current/${t}.json`), { fresh: true, concurrency: 24 });
    const out = await runRatingCatchUp({ trigger: "cron", now, concurrency: 8, ...providers });
    // Bulk days pruned locally (only the last few sessions are kept) are pruned remotely too.
    const localDays = new Set(existsSync(path.join(ratingDataDir(), "bulk-closes")) ? readdirSync(path.join(ratingDataDir(), "bulk-closes")) : []);
    await deleteRatingObjects((await listRatingObjects("bulk-closes")).filter((rel) => !localDays.has(path.basename(rel))));
    if (out.status === "ran") {
      let changed = false;
      for (const r of out.results) {
        if (r.status !== "updated") continue;
        const ov = loadRatingOverlay(r.ticker);
        const row = index.tickers[r.ticker];
        if (!ov || !row) continue;
        row[4] = ov.dates.at(-1) ?? null;
        row[5] = ov.closes.at(-1) ?? null;
        changed = true;
      }
      if (changed) writeRatingIndex({ ...index, builtAt: now.toISOString() });
    }
    return out;
  });
}

/**
 * Preview generation against storage (missing listings, month-end regeneration, archive rollover),
 * with the same credit caps and guards as local; stops starting listings before `deadlineAt`.
 */
export async function runStoragePreviewGeneration(now = new Date(), deadlineAt?: number): Promise<StorageJobOutcome<PreviewRunOutcome>> {
  return asWriter(20 * 60_000, async () => {
    await pullRatingObjects(
      [
        ...MANIFESTS,
        "index/ratings.json",
        "universe.json",
        "provider/state.json",
        "provider/requests.json",
        "provider/xsection.json",
        "provider/shared-series.json",
        "bulk/otc-published.json",
      ],
      { fresh: true },
    );
    const index = indexOrThrow();
    const out = await runPreviewGeneration({
      trigger: "cron",
      now,
      deadlineAt,
      beforeTarget: (t) => pullRatingObjects([`provider/tickers/${t}.json`], { fresh: true }),
    });
    if (out.status === "ran") {
      const generated = out.results.filter((r) => r.status === "generated").map((r) => r.ticker);
      const supplement = generated.filter((t) => ratingCoverageKind(t) === "supplement");
      await pullRatingObjects(supplement.map((t) => `supplement/tickers/${t}.json`), { fresh: true });
      for (const t of generated) {
        const kind = ratingCoverageKind(t);
        if (kind !== "preview" && kind !== "supplement") continue;
        const record = loadRatingRecord(t);
        if (!record?.dates.length) continue;
        const prev = index.tickers[t];
        const lastRow = record.months.at(-1);
        const { isRowScorable } = await import("@/lib/finsepa-rating/stale-fallback");
        index.tickers[t] = tailToIndexRow({
          ticker: t,
          last: record.dates.at(-1)!,
          close: record.closes.at(-1)!,
          lastMonth: lastRow ? String(lastRow[0]) : null,
          lastMonthScorable: lastRow ? isRowScorable(lastRow) : false,
          overlayLast: prev?.[4] ?? null,
          overlayClose: prev?.[5] ?? null,
        });
      }
      if (generated.length) writeRatingIndex({ ...index, builtAt: now.toISOString() });
    }
    return out;
  });
}

// ── Top rated summary (Explore) ──────────────────────────────────────────────────────────────

function readMirrorJson(rel: string): unknown {
  const file = path.join(ratingDataDir(), rel);
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function writeMirrorJson(rel: string, value: unknown): void {
  const file = path.join(ratingDataDir(), rel);
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, JSON.stringify(value));
  renameSync(tmp, file);
}

type TopRatedCounts = { target: string; processed: number; scanned: number; missing: number; total: number; stored: number };

export type TopRatedRefreshOutcome =
  | { status: Exclude<TopRatedBuildDecision, "build">; target: string }
  | { status: "guarded"; reason: TopRatedGuardReason; target: string; counts?: TopRatedCounts }
  | ({ status: "progress" | "published"; asOf?: string | null } & TopRatedCounts);

/**
 * Rebuilds `index/top-rated.json` once per completed session from the same payloads the Rating API
 * serves (records + daily overlays from storage, no provider call), resuming across runs. Payload
 * objects are pulled a batch at a time and dropped from the mirror after scoring. Writes only the
 * summary and its progress object; a guarded build (missing / truncated coverage, unreadable
 * payloads, empty or out-of-date scores) leaves the published summary untouched.
 */
export async function runStorageTopRatedRefresh(
  now = new Date(),
  deadlineAt = Date.now() + 200_000,
  deps: { payload?: (ticker: string) => RatingFullPayload | null } = {},
): Promise<StorageJobOutcome<TopRatedRefreshOutcome>> {
  const { latestCompletedSession } = await import("@/lib/finsepa-rating/sessions");
  const target = latestCompletedSession(now);
  // Cheap pre-check (one small object) so idle hours never take the jobs lock.
  await pullRatingObjects([TOP_RATED_SUMMARY_REL], { fresh: true });
  const published = readMirrorJson(TOP_RATED_SUMMARY_REL);
  if (isTopRatedSummary(published) && published.session && published.session >= target) {
    return { status: "done", outcome: { status: "up_to_date", target }, pushed: 0, ms: 0 };
  }
  return asWriter(20 * 60_000, async (): Promise<TopRatedRefreshOutcome> => {
    await pullRatingObjects([...MANIFESTS, "index/ratings.json", TOP_RATED_SUMMARY_REL, TOP_RATED_BUILD_REL], { fresh: true });
    const index = indexOrThrow();
    const summary = readMirrorJson(TOP_RATED_SUMMARY_REL);
    const tickers = listRatingTickers().filter((t) => index.tickers[t]);
    const coverage = topRatedCoverageGuard({
      manifestsPresent: !!loadRatingManifest() && !!loadProviderManifest(),
      covered: tickers.length,
      indexed: Object.keys(index.tickers).length,
    });
    if (coverage) {
      console.warn(`[finsepa-rating] top-rated guarded ${coverage} (covered ${tickers.length})`);
      return { status: "guarded", reason: coverage, target };
    }
    const behind = tickers.filter((t) => (index.tickers[t]![4] ?? index.tickers[t]![0]) < target).length;
    const decision = topRatedBuildDecision({
      summarySession: isTopRatedSummary(summary) ? summary.session : null,
      target,
      behind,
      total: tickers.length,
    });
    if (decision !== "build") return { status: decision, target };
    const saved = readMirrorJson(TOP_RATED_BUILD_REL);
    const savedProgress = isTopRatedBuildProgress(saved) ? saved : null;
    if (topRatedRefusalActive(savedProgress, target, now)) {
      return { status: "guarded", reason: savedProgress!.refused!.reason, target };
    }
    const mirror = ratingMirrorDir();
    const step = await runTopRatedBuildStep({
      tickers,
      progress: savedProgress,
      session: target,
      now,
      deadlineAt,
      prepare: (batch) => pullRatingObjects(batch.flatMap((t) => payloadObjects(t, false)), { fresh: true, concurrency: 16 }),
      release: (batch) => {
        for (const rel of batch.flatMap((t) => payloadObjects(t, false))) rmSync(path.join(mirror, rel), { force: true });
      },
      payload: deps.payload ?? ((t) => loadRatingPayload(t)),
    });
    const counts: TopRatedCounts = {
      target,
      processed: step.processed,
      scanned: step.progress.scanned,
      missing: step.progress.missing,
      total: step.total,
      stored: Object.keys(step.progress.rows).length,
    };
    if (!step.summary) {
      writeMirrorJson(TOP_RATED_BUILD_REL, step.progress);
      return { status: "progress", ...counts };
    }
    const refused = topRatedPublishGuard(step.summary, { total: step.total, missing: step.progress.missing, target });
    if (refused) {
      console.warn(`[finsepa-rating] top-rated guarded ${refused} ${JSON.stringify(counts)}`);
      writeMirrorJson(TOP_RATED_BUILD_REL, { ...step.progress, rows: {}, refused: { reason: refused, at: now.toISOString() } });
      return { status: "guarded", reason: refused, target, counts };
    }
    rmSync(path.join(mirror, TOP_RATED_BUILD_REL), { force: true });
    await deleteRatingObjects([TOP_RATED_BUILD_REL]);
    writeMirrorJson(TOP_RATED_SUMMARY_REL, step.summary);
    return { status: "published", asOf: step.summary.asOf, ...counts };
  });
}
