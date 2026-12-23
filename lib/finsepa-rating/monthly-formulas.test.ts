/**
 *   npx tsx --test lib/finsepa-rating/monthly-formulas.test.ts
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { MONTHLY_FORMULA_TOLERANCE, MONTHLY_FUNDAMENTAL_SCALES, monthlyCategoryExact, monthlyFundamentalScores } from "./monthly-formulas";

const adbeNov = ["2026-11-30", 1, 77, 19, "2026-09-22", "2026-01-15", -5.926, 100, 65, 47, 84, 71, 27.447, 35.447, 45.118, 100, 100, 12.523, 9.869, 3.074, 39.238, 0.77, 14.539, 12.643, 7.755, 4.068, 10.19, -36.668, 41, -6.136, -7.774];

test("ADBE 2026-11-30 archived fundamentals are reproduced", () => {
  assert.deepEqual(monthlyFundamentalScores(adbeNov), { business: 100, growth: 65, health: 47 });
  assert.ok(Math.abs(monthlyCategoryExact(adbeNov, "growth")! - 64.92) < 0.01);
  assert.ok(Math.abs(monthlyCategoryExact(adbeNov, "health")! - 47.19) < 0.01);
});

test("clamps each input to 0..100, averages only available inputs, null when none", () => {
  const row: (string | number | null)[] = Array(31).fill(null);
  row[20] = 120; // equity/assets far above range -> 100
  row[21] = 0.2; // current ratio below range -> 0
  assert.equal(monthlyCategoryExact(row, "health"), 50);
  row[22] = 12.5;
  assert.equal(monthlyCategoryExact(row, "health"), 50);
  assert.equal(monthlyFundamentalScores(row).business, null);
  row[17] = "n/a";
  assert.equal(monthlyCategoryExact(row, "growth"), null);
});

test("ranges are the recovered ones", () => {
  assert.deepEqual(MONTHLY_FUNDAMENTAL_SCALES.business.inputs.map((i) => i.slice(1)), [[-5, 25], [-5, 30], [0, 30], [0, 100], [0, 100]]);
  assert.deepEqual(MONTHLY_FUNDAMENTAL_SCALES.growth.inputs.map((i) => i.slice(1)), [[-10, 20], [-20, 35], [-10, 10]]);
  assert.deepEqual(MONTHLY_FUNDAMENTAL_SCALES.health.inputs.map((i) => i.slice(1)), [[0, 60], [0.5, 2], [0, 25]]);
});

const tickersDir = path.join(process.cwd(), "data/finsepa-rating/generated/tickers");

test("every archived row is within tolerance (local archive)", { skip: !existsSync(tickersDir) }, () => {
  let checked = 0;
  for (const f of readdirSync(tickersDir)) {
    const rec = JSON.parse(readFileSync(path.join(tickersDir, f), "utf8")) as { ticker: string; months: (string | number | null)[][] };
    for (const row of rec.months) {
      for (const [c, { column }] of Object.entries(MONTHLY_FUNDAMENTAL_SCALES)) {
        const archived = row[column];
        const exact = monthlyCategoryExact(row, c as keyof typeof MONTHLY_FUNDAMENTAL_SCALES);
        if (typeof archived !== "number") {
          assert.equal(exact, null, `${rec.ticker} ${row[0]} c${column}`);
          continue;
        }
        assert.ok(exact != null && Math.abs(exact - archived) <= MONTHLY_FORMULA_TOLERANCE, `${rec.ticker} ${row[0]} c${column}`);
        checked++;
      }
    }
  }
  assert.ok(checked > 150_000);
});
