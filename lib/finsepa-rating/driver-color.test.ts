/**
 * Display-only breakdown value colors (`colorZone`).
 *
 *   npx tsx --test lib/finsepa-rating/driver-color.test.ts
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { buildDrivers, buildRatingPayload, driverColorZone } from "./build";
import type { CadenceDay } from "./cadence";
import type { RatingManifest, RatingTickerRecord } from "./record";

const ROOT = path.resolve("data/finsepa-rating/generated");
const available = existsSync(path.join(ROOT, "manifest.json"));

test("driverColorZone: percentile bands at 40/55/70/85", () => {
  const def = { key: "netMargin", index: 12 };
  assert.equal(driverColorZone(def, 10, 39), "poor");
  assert.equal(driverColorZone(def, 10, 40), "weak");
  assert.equal(driverColorZone(def, 10, 55), "fair");
  assert.equal(driverColorZone(def, 10, 70), "strong");
  assert.equal(driverColorZone(def, 10, 85), "excellent");
});

test("driverColorZone: missing value null, missing rank unranked", () => {
  assert.equal(driverColorZone({ key: "netMargin", index: 12 }, null, 90), null);
  assert.equal(driverColorZone({ key: "roce", index: 14 }, 12.5, null), "unranked");
});

test("driverColorZone: valuation/technicals use the rounded scale score, not the percentile", () => {
  // P/E 50→0, 10→100: 30× scores 50 (weak); 16.9× scores 82.75 → 83 (strong).
  assert.equal(driverColorZone({ key: "pe", index: 23, range: [50, 10] }, 30, 99), "weak");
  assert.equal(driverColorZone({ key: "pe", index: 23, range: [50, 10] }, 16.9, null), "strong");
  // Rounding crosses the band: 54.6 → 55 (fair).
  assert.equal(driverColorZone({ key: "pe", index: 23, range: [100, 0] }, 45.4, null), "fair");
});

test("driverColorZone: profitable flag and profitable periods color by the value itself", () => {
  assert.equal(driverColorZone({ key: "profitable", index: 15 }, 100, 52), "excellent");
  assert.equal(driverColorZone({ key: "profitable", index: 15 }, 0, 52), "poor");
  assert.equal(driverColorZone({ key: "profitablePeriods", index: 16 }, 62.5, 99), "fair");
  assert.equal(driverColorZone({ key: "profitablePeriods", index: 16 }, 37.5, 99), "poor");
});

test("buildDrivers: missing values are null, stored percentiles color fundamentals incl. reconstructed", () => {
  const v: (number | null)[] = Array.from({ length: 31 }, () => null);
  for (const i of [7, 8, 9, 10, 11]) v[i] = 50;
  v[12] = 20;
  v[13] = 30;
  v[21] = 1.5;
  const pctRow = [90, 60, null, null, null, null, null, null, null, 45, null];
  const day = { asOf: "2026-01-02", month: "2025-12-31", v, raw: 50, monthly: 50, confirmed: [50] } as CadenceDay;
  const rows = Object.fromEntries(buildDrivers(day, pctRow).flatMap((c) => c.metrics).map((m) => [m.key, m]));
  assert.equal(rows.netMargin!.colorZone, "excellent");
  assert.equal(rows.operatingMargin!.colorZone, "fair");
  assert.equal(rows.currentRatio!.colorZone, "weak");
  assert.equal(rows.roce!.colorZone, null);
  assert.equal(rows.pe!.colorZone, null);
  for (const m of Object.values(rows)) assert.equal(m.colorZone === null, m.display === "—", m.key);
});

test("IDXX: every value colored from stored percentiles / scale scores", { skip: !available && "data missing" }, () => {
  const manifest = JSON.parse(readFileSync(path.join(ROOT, "manifest.json"), "utf8")) as RatingManifest;
  const rec = JSON.parse(readFileSync(path.join(ROOT, "tickers", "IDXX.json"), "utf8")) as RatingTickerRecord;
  const p = buildRatingPayload(rec, manifest, null);
  const zones = Object.fromEntries(p.drivers.flatMap((c) => c.metrics).map((m) => [m.key, m.colorZone]));
  assert.deepEqual(zones, {
    netMargin: "strong",
    operatingMargin: "strong",
    roce: "excellent",
    profitable: "excellent",
    profitablePeriods: "excellent",
    revenueGrowth: "fair",
    epsGrowth: "weak",
    bookValueGrowth: "excellent",
    equityToAssets: "strong",
    currentRatio: "weak",
    cashToAssets: "weak",
    pe: "poor",
    pb: "poor",
    ps: "poor",
    fcfYield: "poor",
    drawdown: "poor",
    rsi14: "weak",
    vsMa50: "poor",
    vsMa200: "poor",
  });
});
