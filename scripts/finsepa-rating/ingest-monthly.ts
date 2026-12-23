/**
 * Ingest a verified monthly snapshot into the local rating archive. Dry run unless `--apply`.
 *
 *   NODE_OPTIONS="--require ./tmp/stub-server-only.cjs" npx tsx \
 *     scripts/finsepa-rating/ingest-monthly.ts --file <snapshot.json> [--apply]
 *
 * Snapshot JSON: { monthEnd, source: { label, sha256 }, rows: { TICKER: { row: [31 cols], base, sp } } }.
 * `sha256` must be the hash of the verified source file the rows were extracted from.
 * Writing the manifest invalidates the payload cache; Summary/insights recompute via the engine.
 */
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

import { mergeMonthlySnapshot, validateMonthlySnapshot, type MonthlySnapshot } from "@/lib/finsepa-rating/monthly-ingest";
import type { RatingManifest } from "@/lib/finsepa-rating/record";
import { latestCompletedSession } from "@/lib/finsepa-rating/sessions";
import { listArchiveTickers, loadRatingOverlay, loadRatingRecord, ratingDataDir } from "@/lib/finsepa-rating/store.server";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function writeAtomic(file: string, body: string) {
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, body);
  renameSync(tmp, file);
}

const file = arg("file");
if (!file) {
  console.error("usage: --file <snapshot.json> [--apply]");
  process.exit(2);
}
const snapshot = JSON.parse(readFileSync(file, "utf8")) as MonthlySnapshot;
const universe = listArchiveTickers();
const check = validateMonthlySnapshot({
  snapshot,
  universe,
  records: loadRatingRecord,
  lastCloseDate: (t) => loadRatingOverlay(t)?.dates.at(-1) ?? loadRatingRecord(t)?.dates.at(-1) ?? null,
  latestCompletedSession: latestCompletedSession(new Date()),
});
console.log(JSON.stringify({ monthEnd: snapshot.monthEnd, universe: universe.length, ok: check.ok, errors: check.errors.slice(0, 25), errorCount: check.errors.length, warnings: check.warnings }));
if (!check.ok) process.exit(1);
if (!process.argv.includes("--apply")) {
  console.log("dry run: nothing written (pass --apply)");
  process.exit(0);
}

const merged = mergeMonthlySnapshot(snapshot, universe.map((t) => loadRatingRecord(t)!));
const dir = ratingDataDir();
for (const r of merged) writeAtomic(path.join(dir, "tickers", `${r.ticker}.json`), JSON.stringify(r));
const manifestFile = path.join(dir, "manifest.json");
const manifest = JSON.parse(readFileSync(manifestFile, "utf8")) as RatingManifest;
manifest.monthlyIngests = [
  ...(manifest.monthlyIngests ?? []),
  { monthEnd: snapshot.monthEnd, label: snapshot.source.label, sha256: snapshot.source.sha256, at: new Date().toISOString() },
];
writeAtomic(manifestFile, JSON.stringify(manifest));
console.log(`applied ${merged.length} rows for ${snapshot.monthEnd}`);
