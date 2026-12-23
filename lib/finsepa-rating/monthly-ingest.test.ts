/**
 *   npx tsx --test lib/finsepa-rating/monthly-ingest.test.ts
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { isCalendarMonthEnd, mergeMonthlySnapshot, universePercentiles, validateMonthlySnapshot, type MonthlySnapshot } from "./monthly-ingest";
import type { RatingTickerRecord } from "./record";

const prevRow = ["2026-11-30", 1, 77, 19, "2026-09-22", "2026-01-15", -5.9, 100, 65, 47, 84, 71, ...Array.from({ length: 19 }, (_, i) => i + 1)];
const row = (metric12: number | null, over: Record<number, unknown> = {}) => {
  const r: (string | number | null)[] = ["2026-12-31", 1, 70, 19, "2026-12-10", "2026-02-01", -4, null, null, null, 80, 70, ...Array.from({ length: 19 }, (_, i) => i + 1)];
  r[12] = metric12;
  r[3] = r.slice(12).filter((v) => v != null).length;
  for (const [k, v] of Object.entries(over)) r[Number(k)] = v as string | number | null;
  return r;
};
const record = (ticker: string): RatingTickerRecord => ({
  version: 1, ticker, name: ticker, sector: "Tech", dates: ["2026-12-31"], closes: [1],
  months: [prevRow], base: [["2026-11-30", true, -5.9]], pct: { "2026-11-30": [] },
});
const sha = "a".repeat(64);
const snap = (rows: MonthlySnapshot["rows"], monthEnd = "2026-12-31"): MonthlySnapshot => ({ monthEnd, source: { label: "verified", sha256: sha }, rows });
const args = (s: MonthlySnapshot, over: Partial<Parameters<typeof validateMonthlySnapshot>[0]> = {}) => ({
  snapshot: s,
  universe: ["AAA", "BBB"],
  records: record,
  lastCloseDate: () => "2026-12-31",
  latestCompletedSession: "2027-01-04",
  ...over,
});
const good = snap({ AAA: { row: row(10), base: false, sp: -4 }, BBB: { row: row(20), base: false, sp: -4 } });

test("month-end requires the last US trading day of the month and rejects invalid dates safely", () => {
  assert.equal(isCalendarMonthEnd("2026-12-31"), true); // Thursday
  assert.equal(isCalendarMonthEnd("2026-10-30"), true); // Friday (Oct 31 is Saturday)
  assert.equal(isCalendarMonthEnd("2026-10-31"), false); // Saturday
  assert.equal(isCalendarMonthEnd("2027-02-26"), true); // Friday (Feb 28 is Sunday)
  assert.equal(isCalendarMonthEnd("2027-02-28"), false); // Sunday
  assert.equal(isCalendarMonthEnd("2026-12-30"), false);
  assert.equal(isCalendarMonthEnd("2026-02-31"), false);
  assert.equal(isCalendarMonthEnd("2026-99-99"), false);
  assert.equal(isCalendarMonthEnd("not-a-date"), false);
});

test("valid full-universe snapshot passes", () => {
  assert.deepEqual(validateMonthlySnapshot(args(good)), { ok: true, errors: [], warnings: [] });
});

test("point-in-time gates: month not over, archive not behind, closes through month-end", () => {
  assert.ok(validateMonthlySnapshot(args(good, { latestCompletedSession: "2026-12-30" })).errors.includes("month_not_complete"));
  assert.ok(validateMonthlySnapshot(args(good, { lastCloseDate: () => "2026-12-21" })).errors.includes("AAA:closes_behind_month_end"));
  const old = snap({ AAA: { row: row(1, { 0: "2026-11-30" }), base: false, sp: null }, BBB: { row: row(2, { 0: "2026-11-30" }), base: false, sp: null } }, "2026-11-30");
  assert.ok(validateMonthlySnapshot(args(old)).errors.includes("AAA:not_after_archive"));
});

test("rejects filings on or after the month-end, bad scores, column/count mismatches, partial universe, unverified source", () => {
  const bad = snap({
    AAA: { row: row(10, { 4: "2027-01-05", 5: "2026-12-31" }), base: false, sp: null },
    BBB: { row: row(20, { 8: 140, 3: 5 }), base: false, sp: null },
  });
  const e = validateMonthlySnapshot(args(bad)).errors;
  assert.ok(e.includes("AAA:filing_not_before_month_end_c4"));
  assert.ok(e.includes("AAA:filing_not_before_month_end_c5"));
  assert.ok(e.includes("BBB:category_range_c8"));
  assert.ok(e.includes("BBB:metric_count"));
  assert.ok(validateMonthlySnapshot(args(snap({ AAA: good.rows.AAA! }))).errors.includes("universe_incomplete_1"));
  assert.ok(validateMonthlySnapshot(args({ ...good, source: { label: "x", sha256: "nope" } })).errors.includes("source_unverified"));
  assert.ok(validateMonthlySnapshot(args(snap({ AAA: { row: row(10).slice(0, 30), base: false, sp: null }, BBB: good.rows.BBB! }))).errors.includes("AAA:columns"));
});

test("supplied Business/Growth/Health must match the formula; Valuation/Technicals anchors are required", () => {
  // metrics 12..22 = 10,2,3,...,11 -> Business 17.8 (18), Growth 64.1 (64), Health 53.0 (53)
  const okRow = row(10, { 7: 18, 8: 64, 9: 53 });
  const wrong = row(20, { 7: 10 });
  const noAnchor = row(10, { 10: null, 11: null });
  assert.equal(validateMonthlySnapshot(args(snap({ AAA: { row: okRow, base: false, sp: null }, BBB: good.rows.BBB! }))).ok, true);
  const res = validateMonthlySnapshot(args(snap({ AAA: { row: noAnchor, base: false, sp: null }, BBB: { row: wrong, base: false, sp: null } })));
  assert.ok(res.warnings.includes("AAA:valuation_anchor_missing_unrated"));
  assert.ok(res.warnings.includes("AAA:technicals_anchor_missing_unrated"));
  assert.deepEqual(res.errors, ["BBB:category_formula_mismatch_c7"]);
  const merged = mergeMonthlySnapshot(snap({ AAA: { row: noAnchor, base: null, sp: null }, BBB: good.rows.BBB! }), [record("AAA"), record("BBB")]);
  assert.deepEqual(merged[0]!.months.at(-1)!.slice(10, 12), [null, null], "anchors never synthesized");
  assert.equal(merged[0]!.base.length, 1, "no flag appended when none published");
});

test("merge fills omitted fundamental scores from the formula and leaves archived months untouched", () => {
  const recs = [record("AAA"), record("BBB")];
  const before = JSON.stringify(recs.map((r) => r.months));
  const merged = mergeMonthlySnapshot(good, recs);
  assert.deepEqual(merged[0]!.months.at(-1)!.slice(7, 12), [18, 64, 53, 80, 70]);
  assert.deepEqual(merged[0]!.months[0], prevRow);
  assert.equal(JSON.stringify(recs.map((r) => r.months)), before);
});

test("percentiles use the prototype mid-rank method and merge appends one month", () => {
  assert.deepEqual(universePercentiles([row(10), row(20)]).map((p) => p[0]), [25, 75]);
  assert.deepEqual(universePercentiles([row(null), row(20)]).map((p) => p[0]), [null, 50]);
  const merged = mergeMonthlySnapshot(good, [record("AAA"), record("BBB")]);
  assert.equal(merged[0]!.months.length, 2);
  assert.equal(merged[0]!.months.at(-1)![0], "2026-12-31");
  assert.deepEqual(merged[1]!.base.at(-1), ["2026-12-31", false, -4]);
  assert.equal(merged[1]!.pct["2026-12-31"]![0], 75);
});
