/**
 * Non-destructive supplementary import of archived prototype listings that the 488-ticker
 * `sample.csv` selection left out (default: ALAB ALNY CRWV MELI MSTR RKLB SHOP SN SPCX).
 *
 *   NODE_OPTIONS="--require ./tmp/stub-server-only.cjs" npx tsx scripts/finsepa-rating/import-supplement.ts \
 *     --cadence-dir /tmp/finr-extract/cadence [--tickers ALAB,SHOP] [--apply]
 *
 * Parses `wide-data.js` / `wide-universal.js` as JSON data only (no archive code is evaluated).
 * Writes only `generated/supplement/` (dry run without --apply); never touches the 488 records or
 * the main manifest. No Opportunity flags, no alerts.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

import type { RatingMonthlyRow } from "@/lib/finsepa-rating/cadence";
import { listArchiveTickers, loadRatingRecord, ratingDataDir } from "@/lib/finsepa-rating/store.server";
import {
  SUPPLEMENT_NOTE,
  SUPPLEMENT_SOURCE_LABEL,
  SUPPLEMENT_TICKERS,
  buildSupplementRecord,
  parseJsAssignmentJson,
  type ArchiveDbEntry,
  type SupplementManifest,
} from "@/lib/finsepa-rating/supplement";

function flag(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function writeAtomic(file: string, body: string) {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, body);
  renameSync(tmp, file);
}

function main() {
  if (process.env.VERCEL || process.env.NODE_ENV === "production") throw new Error("local only");
  const dir = path.resolve(flag("cadence-dir") ?? "/tmp/finr-extract/cadence");
  const apply = process.argv.includes("--apply");
  const wanted = (flag("tickers")?.split(",") ?? [...SUPPLEMENT_TICKERS]).map((t) => t.trim().toUpperCase()).filter(Boolean);

  const files = ["wide-data.js", "wide-universal.js"].map((name) => {
    const buf = readFileSync(path.join(dir, name));
    return { name, sha256: createHash("sha256").update(buf).digest("hex"), text: buf.toString("utf8") };
  });
  const [calendar, db] = parseJsAssignmentJson(files[0]!.text) as [string[], Record<string, ArchiveDbEntry>];
  const universal = parseJsAssignmentJson(files[1]!.text) as Record<string, RatingMonthlyRow[]>;

  const archive = listArchiveTickers();
  const archiveSet = new Set(archive);
  const refused = wanted.filter((t) => archiveSet.has(t));
  const tickers = wanted.filter((t) => !archiveSet.has(t));

  // Percentiles rank against the 488-record archive cross-section (unchanged by this import).
  const xsection: Record<string, number[][]> = {};
  for (const t of archive) {
    for (const row of loadRatingRecord(t)?.months ?? []) {
      const cols = (xsection[String(row[0])] ??= Array.from({ length: 11 }, () => []));
      for (let k = 0; k < 11; k++) {
        const v = row[12 + k];
        if (typeof v === "number" && Number.isFinite(v)) cols[k]!.push(v);
      }
    }
  }
  for (const cols of Object.values(xsection)) for (const c of cols) c.sort((a, b) => a - b);

  const out = path.join(ratingDataDir(), "supplement");
  const imported: string[] = [];
  const errors: Record<string, string> = {};
  const checks: SupplementManifest["checks"] = {};
  let lastClose = "";
  for (const t of tickers) {
    if (!db[t] || !universal[t]) {
      errors[t] = "not_in_archive_files";
      continue;
    }
    const built = buildSupplementRecord({ ticker: t, entry: db[t]!, calendar, rows: universal[t]!, xsection });
    if ("error" in built) {
      errors[t] = built.error;
      continue;
    }
    checks[t] = built.checks;
    if (built.checks.lastClose > lastClose) lastClose = built.checks.lastClose;
    imported.push(t);
    if (apply) writeAtomic(path.join(out, "tickers", `${t}.json`), JSON.stringify(built.record));
  }
  const manifest: SupplementManifest = {
    version: 1,
    importedAt: new Date().toISOString(),
    source: { label: SUPPLEMENT_SOURCE_LABEL, files: files.map(({ name, sha256 }) => ({ name, sha256 })), note: SUPPLEMENT_NOTE },
    tickers: imported.sort(),
    lastClose,
    checks,
  };
  if (apply && imported.length) writeAtomic(path.join(out, "manifest.json"), JSON.stringify(manifest, null, 1));
  console.log(JSON.stringify({ apply, imported, refusedArchive: refused, errors, lastClose, checks, archiveUntouched: archive.length }));
}

main();
