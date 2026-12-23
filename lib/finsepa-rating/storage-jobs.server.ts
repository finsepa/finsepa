import "server-only";

import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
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
