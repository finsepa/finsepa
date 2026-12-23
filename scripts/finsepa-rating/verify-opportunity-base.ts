/**
 * Verifies the typed Opportunity (Base) filter against the prototype sample and the imported archive flags.
 * Reads data only; never executes archived code.
 *
 *   npx tsx scripts/finsepa-rating/verify-opportunity-base.ts /path/to/sample.csv.gz
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { gunzipSync } from "node:zlib";

import { parseBaseSample, verifyBaseSample } from "@/lib/finsepa-rating/opportunity-base-sample";
import type { RatingTickerRecord } from "@/lib/finsepa-rating/record";

const file = process.argv[2];
if (!file) {
  console.error("usage: verify-opportunity-base.ts <sample.csv.gz>");
  process.exit(2);
}
const raw = readFileSync(file);
const rows = parseBaseSample((file.endsWith(".gz") ? gunzipSync(raw) : raw).toString("utf8"));
const report = verifyBaseSample(rows);

const dir = path.join(process.env.FINSEPA_RATING_DATA_DIR?.trim() || "data/finsepa-rating/generated", "tickers");
let archiveCompared = 0;
let archiveDiff = 0;
let archiveMissing = 0;
const cache = new Map<string, Map<string, boolean> | null>();
for (const r of rows) {
  const k = r.k.replace(/\./g, "-");
  if (!cache.has(k)) {
    try {
      const rec = JSON.parse(readFileSync(path.join(dir, `${k}.json`), "utf8")) as RatingTickerRecord;
      cache.set(k, new Map(rec.base.map(([m, f]) => [m, f])));
    } catch {
      cache.set(k, null);
    }
  }
  const flag = cache.get(k)?.get(r.d);
  if (flag === undefined) archiveMissing++;
  else {
    archiveCompared++;
    if (flag !== r.base) archiveDiff++;
  }
}
console.log(JSON.stringify({ ...report, archive: { compared: archiveCompared, differ: archiveDiff, missing: archiveMissing } }, null, 1));
process.exit(report.matches === report.rows && report.matchesDerivedPriceScore === report.rows && archiveDiff === 0 ? 0 : 1);
