/**
 * Reproducible importer for the archived Finsepa Rating prototype.
 *
 *   npx tsx scripts/finsepa-rating/import-prototype.ts \
 *     --cadence-zip /path/Finsepa-Cadence.zip --ratings-zip /path/Finsepa-Ratings.zip
 *
 * Reads archive members with `unzip -p` and parses them as data only (JSON payloads of
 * `wide-data.js` / `wide-universal.js`, gzip CSV). No archive code is evaluated.
 * Output goes to `data/finsepa-rating/generated/` (gitignored — never commit).
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { gunzipSync } from "node:zlib";

import type { RatingMonthlyRow } from "../../lib/finsepa-rating/cadence";
import { isExceptionalMonth, type RatingManifest, type RatingTickerRecord } from "../../lib/finsepa-rating/record";

function arg(name: string, fallback?: string): string {
  const i = process.argv.indexOf(`--${name}`);
  const v = i >= 0 ? process.argv[i + 1] : fallback;
  if (!v) throw new Error(`missing --${name}`);
  return v;
}

function readMember(zip: string, member: string): Buffer {
  return execFileSync("unzip", ["-p", zip, member], { maxBuffer: 256 * 1024 * 1024 });
}

/** `const X = <json>;` → parsed JSON, without evaluating anything. */
export function parseJsAssignmentJson(text: string): unknown {
  const eq = text.indexOf("=");
  if (eq < 0) throw new Error("no assignment found");
  let body = text.slice(eq + 1).trim();
  if (body.endsWith(";")) body = body.slice(0, -1);
  return JSON.parse(body);
}

function sha256(file: string): string {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

type ArchiveDb = Record<string, [string, string, unknown[], number, [number, number][], number[]]>;

function main() {
  const cadenceZip = path.resolve(arg("cadence-zip"));
  const ratingsZip = path.resolve(arg("ratings-zip"));
  const outDir = path.resolve(arg("out", "data/finsepa-rating/generated"));

  const [calendar, db] = parseJsAssignmentJson(readMember(cadenceZip, "wide-data.js").toString("utf8")) as [
    string[],
    ArchiveDb,
  ];
  const universal = parseJsAssignmentJson(readMember(cadenceZip, "wide-universal.js").toString("utf8")) as Record<
    string,
    RatingMonthlyRow[]
  >;

  const sampleGz = readMember(cadenceZip, "sample.csv.gz");
  const sampleGzRatings = readMember(ratingsZip, "sample.csv.gz");
  if (!sampleGz.equals(sampleGzRatings)) throw new Error("sample.csv.gz differs between archives");

  const lines = gunzipSync(sampleGz).toString("utf8").trim().split("\n");
  const header = lines[0]!.split(",");
  const col = (n: string) => {
    const i = header.indexOf(n);
    if (i < 0) throw new Error(`sample column ${n} missing`);
    return i;
  };
  const [ck, cd, cBase, cSp] = [col("k"), col("d"), col("Base"), col("sp")];
  const cScores = ["b", "g", "h", "p", "t"].map(col);

  const baseByTicker = new Map<string, [string, boolean, number | null][]>();
  const sampleScores = new Map<string, number[]>();
  let baseTrue = 0;
  let exceptionalMonths = 0;
  for (const line of lines.slice(1)) {
    const f = line.split(",");
    if (f.length !== header.length) throw new Error(`unexpected column count in sample row: ${f.length}`);
    const k = f[ck]!;
    const flag = f[cBase] === "True";
    const spRaw = f[cSp]!.trim();
    const sp = spRaw === "" ? null : Number(spRaw);
    if (flag) baseTrue++;
    if (isExceptionalMonth(flag, sp)) exceptionalMonths++;
    const list = baseByTicker.get(k) ?? [];
    list.push([f[cd]!, flag, sp != null && Number.isFinite(sp) ? sp : null]);
    baseByTicker.set(k, list);
    sampleScores.set(`${k}|${f[cd]}`, cScores.map((i) => Number(f[i])));
  }

  let categoryMismatches = 0;
  for (const [key, scores] of sampleScores) {
    const [k, d] = key.split("|");
    const row = universal[k!]?.find((r) => r[0] === d);
    if (!row || scores.some((s, i) => row[7 + i] !== s)) categoryMismatches++;
  }

  const tickers = [...baseByTicker.keys()].filter((k) => db[k] && universal[k]).sort();

  // Universe percentiles of fundamental metrics (12..22) per month-end, covered tickers only.
  const byMonth = new Map<string, number[][]>();
  for (const k of tickers) {
    for (const row of universal[k]!) {
      const m = String(row[0]);
      const cols = byMonth.get(m) ?? Array.from({ length: 11 }, () => [] as number[]);
      for (let i = 0; i < 11; i++) {
        const v = row[12 + i];
        if (typeof v === "number" && Number.isFinite(v)) cols[i]!.push(v);
      }
      byMonth.set(m, cols);
    }
  }
  for (const cols of byMonth.values()) for (const c of cols) c.sort((a, b) => a - b);
  const percentile = (sorted: number[], x: number): number => {
    let lo = 0;
    let hi = sorted.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (sorted[mid]! < x) lo = mid + 1;
      else hi = mid;
    }
    let eq = lo;
    while (eq < sorted.length && sorted[eq] === x) eq++;
    return Math.round((100 * (lo + (eq - lo) / 2)) / Math.max(1, sorted.length));
  };

  rmSync(path.join(outDir, "tickers"), { recursive: true, force: true });
  mkdirSync(path.join(outDir, "tickers"), { recursive: true });

  let lastClose = "";
  for (const k of tickers) {
    const [name, sector, , startIdx, gaps, prices] = db[k]!;
    const g = new Map(gaps);
    let n = startIdx;
    const dates = prices.map((_, i) => {
      if (g.has(i)) n = g.get(i)!;
      return calendar[n++]!;
    });
    if (dates.at(-1)! > lastClose) lastClose = dates.at(-1)!;
    const pct: Record<string, (number | null)[]> = {};
    for (const row of universal[k]!) {
      const cols = byMonth.get(String(row[0]))!;
      pct[String(row[0])] = Array.from({ length: 11 }, (_, i) => {
        const v = row[12 + i];
        return typeof v === "number" && Number.isFinite(v) ? percentile(cols[i]!, v) : null;
      });
    }
    const record: RatingTickerRecord = {
      version: 1,
      ticker: k,
      name,
      sector,
      dates,
      closes: prices,
      months: universal[k]!,
      base: baseByTicker.get(k)!.sort((a, b) => a[0].localeCompare(b[0])),
      pct,
    };
    writeFileSync(path.join(outDir, "tickers", `${k}.json`), JSON.stringify(record));
  }

  const manifest: RatingManifest = {
    version: 1,
    importedAt: new Date().toISOString(),
    source: {
      label: "Archived Finsepa Rating prototype",
      archives: [
        { name: path.basename(cadenceZip), sha256: sha256(cadenceZip) },
        { name: path.basename(ratingsZip), sha256: sha256(ratingsZip) },
      ],
      note:
        "Historical S&P 500 sample (incomplete; may miss delistings or include restated filings). Monthly category scores and Opportunity flags as archived; daily closes are adjusted.",
    },
    calendar: { from: calendar[0]!, to: calendar.at(-1)! },
    lastClose,
    tickers,
    parity: { sampleRows: sampleScores.size, categoryMismatches, baseTrue, exceptionalMonths },
  };
  writeFileSync(path.join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2));
  console.log(
    JSON.stringify({ outDir, tickers: tickers.length, lastClose, parity: manifest.parity, calendar: manifest.calendar }),
  );
}

main();
