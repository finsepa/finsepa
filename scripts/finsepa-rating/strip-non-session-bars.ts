/**
 * Removes stored daily bars dated on US exchange non-sessions (holidays, special closures) from
 * Preview records, daily-close overlays and the price-history cache. Deletes bars only — never adds
 * or changes a close, never touches month rows, the imported archive or supplementary archives.
 * Dry run unless `--write`.
 *
 *   NODE_OPTIONS="--require ./tmp/stub-server-only.cjs" npx tsx scripts/finsepa-rating/strip-non-session-bars.ts [--write]
 */
import { existsSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

import { isUsEquitySession } from "@/lib/finsepa-rating/sessions";
import { providerDir, ratingDataDir } from "@/lib/finsepa-rating/store.server";

const write = process.argv.includes("--write");

function strip(file: string): { removed: string[]; monthHits: number } | null {
  const j = JSON.parse(readFileSync(file, "utf8")) as { dates?: string[]; closes?: number[]; months?: unknown[][] };
  if (!Array.isArray(j.dates) || !Array.isArray(j.closes)) return null;
  const keep = j.dates.map((d) => isUsEquitySession(d));
  const removed = j.dates.filter((_, i) => !keep[i]);
  if (!removed.length) return null;
  const monthHits = (j.months ?? []).filter((r) => removed.includes(String(r[0]))).length;
  if (monthHits) return { removed, monthHits };
  if (write) {
    const out = { ...j, dates: j.dates.filter((_, i) => keep[i]), closes: j.closes.filter((_, i) => keep[i]) };
    writeFileSync(`${file}.tmp`, JSON.stringify(out));
    renameSync(`${file}.tmp`, file);
  }
  return { removed, monthHits: 0 };
}

const report: Record<string, Record<string, string[]>> = {};
const blocked: string[] = [];
for (const [label, dir] of [
  ["preview", path.join(providerDir(), "tickers")],
  ["overlay", path.join(ratingDataDir(), "current")],
  ["history", path.join(ratingDataDir(), "history")],
] as const) {
  if (!existsSync(dir)) continue;
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".json"))) {
    const r = strip(path.join(dir, f));
    if (!r) continue;
    if (r.monthHits) blocked.push(`${label}/${f}`);
    else (report[label] ??= {})[f.replace(/\.json$/, "")] = r.removed;
  }
}
console.log(JSON.stringify({ write, removed: report, blockedMonthRowsOnNonSession: blocked }, null, 1));
