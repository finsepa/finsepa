/**
 * Exceptional = archived monthly Base && sample `sp` <= -20, independent of the rating colour.
 *
 *   npx tsx --test lib/finsepa-rating/exceptional-parity.test.ts
 *
 * Needs the imported data (`data/finsepa-rating/generated`). Skips when missing.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { buildRatingPayload, tooltipNarrative } from "./build";
import { MARKET_DRAWDOWN_INDEX, RATING_METRICS, RATING_RECONSTRUCTED_METRICS } from "./metrics";
import { isExceptionalMonth, type RatingManifest, type RatingTickerRecord } from "./record";

const ROOT = path.resolve("data/finsepa-rating/generated");
const available = existsSync(path.join(ROOT, "manifest.json"));
const load = (k: string) =>
  JSON.parse(readFileSync(path.join(ROOT, "tickers", `${k}.json`), "utf8")) as RatingTickerRecord;

test("archived Exceptional stock-months: 197 total, GOOGL 3, META 2, MSFT 2", { skip: !available && "data missing" }, () => {
  const manifest = JSON.parse(readFileSync(path.join(ROOT, "manifest.json"), "utf8")) as RatingManifest;
  const files = readdirSync(path.join(ROOT, "tickers")).filter((f) => f.endsWith(".json"));
  assert.equal(files.length, 488);
  let total = 0;
  const per: Record<string, number> = {};
  for (const f of files) {
    const rec = load(f.slice(0, -5));
    const n = rec.base.filter(([, b, sp]) => isExceptionalMonth(b, sp)).length;
    total += n;
    per[rec.ticker] = n;
  }
  assert.equal(total, 197);
  assert.equal(manifest.parity.exceptionalMonths, 197);
  assert.equal(per.GOOGL, 3);
  assert.equal(per.META, 2);
  assert.equal(per.MSFT, 2);
});

test("importer reads only point-in-time sample columns (no forward returns)", () => {
  const src = readFileSync(path.resolve("scripts/finsepa-rating/import-prototype.ts"), "utf8");
  for (const forward of ["spy252", "spy756", "ret252", "ret756"]) assert.ok(!src.includes(forward), forward);
});

test("Base flags are kept as archived and sp matches the month row", { skip: !available && "data missing" }, () => {
  const files = readdirSync(path.join(ROOT, "tickers")).filter((f) => f.endsWith(".json"));
  let baseTrue = 0;
  let checked = 0;
  for (const f of files) {
    const rec = load(f.slice(0, -5));
    const months = new Map(rec.months.map((m) => [m[0] as string, m]));
    for (const [d, b, sp] of rec.base) {
      if (b) baseTrue++;
      const row = months.get(d);
      if (row && sp != null) {
        assert.ok(Math.abs((row[MARKET_DRAWDOWN_INDEX] as number) - sp) <= 1e-3 + 1e-12, `${rec.ticker} ${d}`);
        checked++;
      }
    }
  }
  assert.equal(baseTrue, 808);
  assert.ok(checked > 40_000);
});

test("insights cite the real S&P drawdown and only labelled metrics", { skip: !available && "data missing" }, () => {
  const manifest = JSON.parse(readFileSync(path.join(ROOT, "manifest.json"), "utf8")) as RatingManifest;
  const rec = load("META");
  const sep = rec.months.find((m) => m[0] === "2022-09-30")!;
  const sp = sep[MARKET_DRAWDOWN_INDEX] as number;
  assert.ok(sp <= -20);
  const p = buildRatingPayload(rec, manifest, null);
  const oct = p.insights.filter((i) => i.from <= "2022-10-14").at(-1)!;
  assert.match(oct.why, new RegExp(`Exceptional: .*${Math.abs(sp).toFixed(1)}% below its 252-day high`));
  const allowed = new Set(RATING_METRICS.map((m) => m.key));
  assert.deepEqual(
    [...allowed].sort(),
    ["drawdown", "epsGrowth", "fcfYield", "netMargin", "pb", "pe", "ps", "revenueGrowth", "rsi14", "vsMa200", "vsMa50"],
  );
  const reconstructed = new Set(RATING_RECONSTRUCTED_METRICS.map((m) => m.key));
  for (const d of p.drivers) {
    for (const m of d.metrics) {
      if (m.reconstructed) assert.ok(reconstructed.has(m.key), m.key);
      else assert.ok(allowed.has(m.key), m.key);
    }
  }
  assert.deepEqual(
    p.drivers.find((d) => d.id === "health")!.metrics.map((m) => [m.key, m.reconstructed]),
    [
      ["equityToAssets", true],
      ["currentRatio", true],
      ["cashToAssets", true],
    ],
  );
  for (const ins of p.insights) {
    const text = [ins.headline, ins.why, ...ins.strengths, ...ins.risks].join(" ");
    for (const m of RATING_RECONSTRUCTED_METRICS) assert.ok(!text.includes(m.label), `${ins.from} cites ${m.label}`);
  }
});

test("payload Exceptional markers follow Base && sp, not green", { skip: !available && "data missing" }, () => {
  const manifest = JSON.parse(readFileSync(path.join(ROOT, "manifest.json"), "utf8")) as RatingManifest;
  for (const [k, n] of [["GOOGL", 3], ["META", 2], ["MSFT", 2]] as const) {
    const p = buildRatingPayload(load(k), manifest, null);
    assert.equal(p.exceptionalMarkers.length, n, k);
    const xDays = p.series.x.reduce<number>((a, v) => a + (v ?? 0), 0);
    assert.ok(xDays > 0, k);
    for (let i = 0; i < p.series.d.length; i++) {
      if (p.series.x[i] === 1) assert.equal(p.series.o[i], 1, `${k} ${p.series.d[i]} x without Base`);
    }
  }
});

test("insight leads with a real margin/growth figure; mechanics stay in details", { skip: !available && "data missing" }, () => {
  const manifest = JSON.parse(readFileSync(path.join(ROOT, "manifest.json"), "utf8")) as RatingManifest;
  for (const k of ["GOOGL", "META", "MSFT", "AAPL"]) {
    const p = buildRatingPayload(load(k), manifest, null);
    for (const i of p.insights.slice(-40)) {
      assert.match(i.why, /^(Net margin is|Revenue (grew|fell)|EPS (grew|fell))/, `${k} ${i.from}: ${i.why}`);
      assert.match(i.why, /\d/);
      const main = [i.why, ...i.strengths, ...i.risks].join(" ");
      assert.doesNotMatch(main, /equally weighted|on its scale|→|Refreshes on/, `${k} ${i.from}`);
      assert.ok(i.details.some((d) => /Insights refresh on/.test(d)));
      assert.equal(i.dates.close, i.from);
      assert.match(i.dates.snapshot, /^\d{4}-\d{2}-\d{2}$/);
    }
  }
});

test("META 2022-10-14: Exceptional toggle refreshes insight and tooltip drops conflicting cached score", () => {
  const manifest = JSON.parse(readFileSync(path.join(ROOT, "manifest.json"), "utf8")) as RatingManifest;
  const payload = buildRatingPayload(load("META"), manifest, null);
  const idx = payload.series.d.indexOf("2022-10-14");
  assert.ok(idx >= 0, "META 2022-10-14 present");
  assert.equal(payload.series.o[idx], 1, "Opportunity active on 2022-10-14");
  assert.equal(payload.series.x[idx], 1, "Exceptional active on 2022-10-14");
  assert.equal(payload.series.s[idx], 77, "Confirmed score is 77 on 2022-10-14");
  assert.equal(typeof payload.series.r[idx], "number", "Raw score present on 2022-10-14");

  let active = payload.insights[0]!;
  for (const ins of payload.insights) {
    if (ins.from <= "2022-10-14") active = ins;
    else break;
  }
  assert.equal(active.from, "2022-09-30");
  assert.equal(active.reasonText, "Exceptional started");
  assert.match(active.market ?? "", /24\.4% below its 252-day high/);

  const body = tooltipNarrative(active, "2022-10-14");
  assert.doesNotMatch(body, /Strong \(76\)/);
  assert.doesNotMatch(body, /That leaves the Finsepa Rating/);
});
