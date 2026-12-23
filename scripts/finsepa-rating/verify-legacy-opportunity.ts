/**
 * Parity of the legacy Opportunity port (lib/finsepa-rating/legacy-opportunity.ts) against the
 * prototype's own month-end output. Inputs are prepared from the research archives as JSON
 * (prices, filings, sectors); nothing from the archives is executed.
 *
 *   npx tsx scripts/finsepa-rating/verify-legacy-opportunity.ts <inputs.json> <expected.csv.gz> [--until 2017-12-01] [--tol 1e-9]
 *
 * expected: Finsepa-20Y `early.csv.gz` (k,d,sessions,b,val,pe,med,dd,file,rev,eps,nm,fc,i,member,market,acc).
 */
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";

import { evaluateOpportunityBase } from "@/lib/finsepa-rating/opportunity-base";
import { legacyBaseInputs, legacyFilingRows, legacyMonthRows, marketDrawdowns, type LegacyReport } from "@/lib/finsepa-rating/legacy-opportunity";

type Inputs = {
  dates: string[];
  spy: (number | null)[];
  tickers: Record<string, { sector: string; reports: LegacyReport[]; dates: string[]; closes: number[] }>;
};

const [inputsPath, expectedPath] = process.argv.slice(2);
const untilIdx = process.argv.indexOf("--until");
const until = untilIdx > 0 ? process.argv[untilIdx + 1]! : "2017-12-01";
const tolIdx = process.argv.indexOf("--tol");
/** Relative tolerance for float fields (prices from a different vendor snapshot differ at ~1e-8). */
const TOL = tolIdx > 0 ? Number(process.argv[tolIdx + 1]) : 1e-9;
if (!inputsPath || !expectedPath) {
  console.error("usage: verify-legacy-opportunity.ts <inputs.json> <expected.csv.gz> [--until YYYY-MM-DD]");
  process.exit(2);
}

const inputs = JSON.parse(readFileSync(inputsPath, "utf8")) as Inputs;
const spyDates: string[] = [];
const spyCloses: number[] = [];
inputs.dates.forEach((d, i) => {
  spyDates.push(d);
  spyCloses.push(inputs.spy[i] ?? NaN);
});
const market = marketDrawdowns(spyDates, spyCloses);

const lines = gunzipSync(readFileSync(expectedPath)).toString("utf8").trim().split("\n");
const header = lines[0]!.split(",");
const col = (name: string) => header.indexOf(name);
const expected = new Map<string, string[]>();
for (const line of lines.slice(1)) {
  const v = line.split(",");
  expected.set(`${v[col("k")]}|${v[col("d")]}`, v);
}

const num = (s: string | undefined) => (s === undefined || s === "" ? null : Number(s));
const close = (a: number | null, b: number | null, tol: number) => (a == null || !Number.isFinite(a) ? b == null : b != null && Math.abs(a - b) <= tol * Math.max(1, Math.abs(b)));

const fields = ["sessions", "b", "val", "pe", "med", "dd", "file", "rev", "eps", "nm", "fc", "market", "acc", "base"] as const;
const mismatches = Object.fromEntries(fields.map((f) => [f, 0])) as Record<(typeof fields)[number], number>;
const examples: string[] = [];
let compared = 0;
let missing = 0;
let baseOn = 0;
const seen = new Set<string>();

for (const [k, t] of Object.entries(inputs.tickers)) {
  const filings = legacyFilingRows(t.reports);
  const rows = legacyMonthRows({ dates: t.dates, closes: t.closes, filings, finance: t.sector === "Finance", market });
  for (const r of rows) {
    if (r.date >= until) continue;
    const key = `${k}|${r.date}`;
    const e = expected.get(key);
    if (!e) {
      missing++;
      continue;
    }
    seen.add(key);
    compared++;
    const eAcc = e[col("acc")];
    const got: Record<(typeof fields)[number], boolean> = {
      sessions: r.sessions === num(e[col("sessions")]),
      b: r.b === num(e[col("b")]),
      val: r.val === num(e[col("val")]),
      pe: close(r.pe, num(e[col("pe")]), TOL),
      med: close(r.med, num(e[col("med")]), TOL),
      dd: close(r.dd, num(e[col("dd")]), TOL),
      file: (r.file ?? "") === (e[col("file")] ?? ""),
      rev: close(r.rev, num(e[col("rev")]), TOL),
      eps: close(r.eps, num(e[col("eps")]), TOL),
      nm: close(r.nm, num(e[col("nm")]), TOL),
      fc: close(r.fc, num(e[col("fc")]), TOL),
      market: close(r.market, num(e[col("market")]), TOL),
      acc: eAcc === "" ? r.acc === null || !r.file : String(r.acc === true) === eAcc.toLowerCase(),
      base: true,
    };
    // Base as early.py `green` (sessions, fc, rev, pe, med, discount, business, drawdown, price score, gate).
    const mine = evaluateOpportunityBase(legacyBaseInputs(r)).status === "on";
    const g = (x: string) => num(e[col(x)]);
    const eb = g("b"), ev = g("val"), epe = g("pe"), emed = g("med"), edd = g("dd"), efc = g("fc"), erev = g("rev"), emk = g("market"), ses = g("sessions");
    const theirs =
      ses != null && ses >= 253 && efc != null && efc > 0 && erev != null && erev >= 0 && epe != null && epe > 0 && emed != null && emed > 0 &&
      epe <= 0.8 * emed && eb != null && eb >= 70 && edd != null && edd <= -20 && ev != null && ev >= 60 && ((emk != null && emk <= -12.5) || eAcc === "True");
    got.base = mine === theirs;
    if (mine) baseOn++;
    for (const f of fields) {
      if (!got[f]) {
        mismatches[f]++;
        if (examples.length < 12) examples.push(`${key} ${f} got=${JSON.stringify(f === "base" ? mine : (r as Record<string, unknown>)[f === "b" ? "b" : f])} want=${f === "base" ? theirs : e[col(f)]}`);
      }
    }
  }
}
const unexpected = [...expected.keys()].filter((k) => k.split("|")[1]! < until && !seen.has(k)).length;
console.log(JSON.stringify({ until, compared, expectedRows: expected.size, notProducedByPort: unexpected, producedButNotExpected: missing, baseOn, mismatches, examples }, null, 1));
process.exit(Object.values(mismatches).some((v) => v > 0) || unexpected > 0 ? 1 : 0);
