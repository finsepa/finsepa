/**
 * Display-only reconstructed columns (13–16, 19–22) alongside the 11 labelled metrics.
 *
 *   npx tsx --test lib/finsepa-rating/reconstructed-metrics.test.ts
 *
 * Archive-backed tests skip when `data/finsepa-rating/generated` is missing.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { buildDrivers, buildRatingPayload } from "./build";
import type { CadenceDay } from "./cadence";
import { RATING_METRICS, RATING_RECONSTRUCTED_METRICS, formatReconstructedValue } from "./metrics";
import type { RatingManifest, RatingTickerRecord } from "./record";

const ROOT = path.resolve("data/finsepa-rating/generated");
const available = existsSync(path.join(ROOT, "manifest.json"));
const load = (k: string) => JSON.parse(readFileSync(path.join(ROOT, "tickers", `${k}.json`), "utf8")) as RatingTickerRecord;

test("column identities: 8 reconstructed + 11 labelled cover columns 12..30 once", () => {
  assert.deepEqual(
    RATING_RECONSTRUCTED_METRICS.map((m) => [m.index, m.key, m.category]),
    [
      [13, "operatingMargin", "business"],
      [14, "roce", "business"],
      [15, "profitable", "business"],
      [16, "profitablePeriods", "business"],
      [19, "bookValueGrowth", "growth"],
      [20, "equityToAssets", "health"],
      [21, "currentRatio", "health"],
      [22, "cashToAssets", "health"],
    ],
  );
  assert.deepEqual(
    RATING_METRICS.map((m) => m.index),
    [12, 17, 18, 23, 24, 25, 26, 27, 28, 29, 30],
  );
  const all = [...RATING_METRICS, ...RATING_RECONSTRUCTED_METRICS].map((m) => m.index).sort((a, b) => a - b);
  assert.deepEqual(all, Array.from({ length: 19 }, (_, i) => 12 + i));
});

test("formatReconstructedValue: binary flag, percent, multiple, null", () => {
  const def = (key: string) => RATING_RECONSTRUCTED_METRICS.find((m) => m.key === key)!;
  assert.equal(formatReconstructedValue(def("profitable"), 100), "Yes");
  assert.equal(formatReconstructedValue(def("profitable"), 0), "No");
  assert.equal(formatReconstructedValue(def("profitable"), 50), "—");
  assert.equal(formatReconstructedValue(def("profitable"), null), "—");
  assert.equal(formatReconstructedValue(def("profitablePeriods"), 87.5), "87.5%");
  assert.equal(formatReconstructedValue(def("profitablePeriods"), 100), "100%");
  assert.equal(formatReconstructedValue(def("currentRatio"), 1.187), "1.19×");
  assert.equal(formatReconstructedValue(def("operatingMargin"), -18427.935), "-18428%");
  assert.equal(formatReconstructedValue(def("cashToAssets"), undefined), "—");
});

test("null archived values render as — with no detail or tone", () => {
  const v: (number | null)[] = Array.from({ length: 31 }, () => null);
  for (const i of [7, 8, 9, 10, 11]) v[i] = 50;
  const day = { asOf: "2026-01-02", month: "2025-12-31", v, raw: 50, monthly: 50, confirmed: [50] } as CadenceDay;
  const drivers = buildDrivers(day, undefined);
  const rows = drivers.flatMap((c) => c.metrics);
  assert.equal(rows.length, 19);
  for (const m of rows.filter((r) => r.reconstructed)) {
    assert.equal(m.display, "—");
    assert.equal(m.detail, "");
    assert.equal(m.tone, "neutral");
  }
});

test("IDXX: 19 rows in column order with real archived values", { skip: !available && "data missing" }, () => {
  const manifest = JSON.parse(readFileSync(path.join(ROOT, "manifest.json"), "utf8")) as RatingManifest;
  const p = buildRatingPayload(load("IDXX"), manifest, null);
  const by = Object.fromEntries(p.drivers.map((c) => [c.id, c.metrics]));
  assert.deepEqual(
    by.business.map((m) => [m.key, m.display]),
    [
      ["netMargin", "26.2%"],
      ["operatingMargin", "33.3%"],
      ["roce", "61.8%"],
      ["profitable", "Yes"],
      ["profitablePeriods", "100%"],
    ],
  );
  assert.deepEqual(
    by.growth.map((m) => [m.key, m.display]),
    [
      ["revenueGrowth", "11.2%"],
      ["epsGrowth", "17.6%"],
      ["bookValueGrowth", "16.2%"],
    ],
  );
  assert.deepEqual(
    by.health.map((m) => [m.key, m.display]),
    [
      ["equityToAssets", "50.4%"],
      ["currentRatio", "1.19×"],
      ["cashToAssets", "5.3%"],
    ],
  );
  assert.equal(by.valuation.length, 4);
  assert.equal(by.technicals.length, 4);
  for (const m of p.drivers.flatMap((c) => c.metrics)) {
    if (m.reconstructed) {
      assert.equal(m.detail, "", `${m.key} must not carry a rank or scale score`);
      assert.equal(m.tone, "neutral");
    } else {
      assert.notEqual(m.detail, "");
    }
  }
  // Labelled rows keep their existing rank/scale details.
  assert.equal(by.business[0]!.detail, "Top 21% of covered stocks");
  assert.equal(by.valuation.find((m) => m.key === "pe")!.detail, "Scores 9/100");
});

test("insights never cite reconstructed rows", { skip: !available && "data missing" }, () => {
  const manifest = JSON.parse(readFileSync(path.join(ROOT, "manifest.json"), "utf8")) as RatingManifest;
  const labels = RATING_RECONSTRUCTED_METRICS.map((m) => m.label.toLowerCase());
  for (const t of ["IDXX", "GOOGL", "NFLX", "MSFT"]) {
    const p = buildRatingPayload(load(t), manifest, null);
    for (const ins of p.insights) {
      const text = [ins.headline, ...ins.strengths, ...ins.risks].join(" ").toLowerCase();
      for (const l of labels) assert.ok(!text.includes(l), `${t} ${ins.from} cites "${l}"`);
    }
  }
});
