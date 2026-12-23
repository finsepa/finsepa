/**
 * Legacy Opportunity inputs (prototype `early.py` + `score.js`) and their Preview use. Full-data
 * parity: scripts/finsepa-rating/verify-legacy-opportunity.ts (14,155 / 14,155 prototype rows).
 *   npx tsx --test lib/finsepa-rating/legacy-opportunity.test.ts
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { monthlyOpportunityStatus } from "./build";
import {
  LEGACY_MEDIAN,
  legacyBusiness,
  legacyFilingAt,
  legacyFilingRowFromYtd,
  legacyFilingRows,
  legacyMonthRows,
  legacySessionRows,
  marketDrawdowns,
  type LegacyReport,
} from "./legacy-opportunity";
import { previewLegacyFilings, previewLegacyInputs, type ProviderReport } from "./provider-generate";

const rep = (p: Partial<LegacyReport> & Pick<LegacyReport, "filed" | "end" | "days">): LegacyReport => ({
  rev: 100, op: 20, eps: 2, ni: 10, cfo: 15, capex: 5, rev0: 90, op0: 15, eps0: 1.5, ni0: 8, splitFactor: 1, ...p,
});

test("filing rows: growth, margins and TTM EPS as early.py (annual sets, quarter adds YoY change)", () => {
  const rows = legacyFilingRows([
    rep({ filed: "2015-04-20", end: "2015-03-31", days: 91, eps: 0.5, eps0: 0.4 }), // no annual yet → TTM unknown
    rep({ filed: "2015-02-10", end: "2014-12-31", days: 365, eps: 4, eps0: 3.5 }),
    rep({ filed: "2015-07-20", end: "2015-06-30", days: 182, eps: 1.2, eps0: 1, splitFactor: 2 }),
    rep({ filed: "2016-01-01", end: "2015-09-30", days: 273, rev0: 0 }), // dropped: prior revenue ≤ 0
    rep({ filed: "2016-02-01", end: "2015-12-31", days: 365, ni: null }), // dropped: no net income
  ]);
  assert.deepEqual(rows.map((r) => r.filed), ["2015-02-10", "2015-04-20", "2015-07-20"]);
  assert.equal(rows[0]!.ttm, 4);
  assert.equal(rows[1]!.ttm, 4 + (0.5 - 0.4));
  assert.equal(rows[2]!.ttm, 4 + (1.2 - 1) / 2, "quarter change split-adjusted");
  assert.equal(rows[0]!.rev, 11.11111);
  assert.equal(rows[0]!.nm, 10);
  assert.equal(rows[0]!.fc, 10);
  assert.equal(rows[0]!.dn, 1.11111);
  assert.equal(rows[0]!.conv, 100);
});

test("legacy business: finance drops operating and FCF margin terms; profit is share of last 8 filings", () => {
  const rows = legacyFilingRows([rep({ filed: "2015-02-10", end: "2014-12-31", days: 365 })]);
  // nm 10 → 62.5; dn 1.11111 → 70.55555; profit 100; m 20 → 75; fc 10 → 65
  assert.equal(legacyBusiness(rows, 0, false).b, Math.round((62.5 + 70.555555 + 100 + 75 + 65) / 5));
  assert.equal(legacyBusiness(rows, 0, true).b, Math.round((62.5 + 70.555555 + 100) / 3));
  const losses = legacyFilingRows([
    rep({ filed: "2014-02-10", end: "2013-12-31", days: 365, ni: -5 }),
    rep({ filed: "2015-02-10", end: "2014-12-31", days: 365 }),
  ]);
  assert.equal(legacyBusiness(losses, 1, false).profit, 50);
});

test("own P/E median: every 5th session, ≥52 samples within 756 sessions, upper median, held between samples", () => {
  const n = 5 * 60;
  const dates = Array.from({ length: n }, (_, i) => new Date(Date.UTC(2016, 0, 1) + i * 86_400_000).toISOString().slice(0, 10));
  const closes = Array.from({ length: n }, (_, i) => 10 + (i % 7));
  const filings = legacyFilingRows([rep({ filed: "2015-12-01", end: "2015-09-30", days: 365, eps: 1 })]);
  // Re-file every ~100 days so the 160-day validity window stays open.
  const refiled = [0, 100, 200].map((d) => ({ ...filings[0]!, filed: new Date(Date.UTC(2015, 11, 1) + d * 86_400_000).toISOString().slice(0, 10) }));
  const rows = legacySessionRows({ dates, closes, filings: refiled, finance: false });
  const firstMed = rows.findIndex((r) => r.med != null);
  assert.equal(firstMed, (LEGACY_MEDIAN.minSamples - 1) * LEGACY_MEDIAN.every);
  const r = rows[firstMed]!;
  const samples = rows.filter((x, i) => i <= firstMed && i % 5 === 0).map((x) => x.pe!).sort((a, b) => a - b);
  assert.equal(r.med, samples[Math.floor(samples.length / 2)]);
  assert.equal(rows[firstMed + 1]!.med, r.med, "held until the next sample");
  assert.equal(r.val, Math.round((Math.max(0, Math.min(100, 143 - 3.5 * r.pe!)) + Math.max(0, Math.min(100, 50 + 140 * (1 - r.pe! / r.med!)))) / 2));
});

test("month rows: acceleration needs both growth rates up vs previous distinct filing 40–150 days earlier", () => {
  const filings = legacyFilingRows([
    rep({ filed: "2016-01-15", end: "2015-12-31", days: 365, rev: 105, eps: 2.1 }),
    rep({ filed: "2016-04-15", end: "2016-03-31", days: 91, rev: 110, eps: 2.4 }),
    rep({ filed: "2016-07-15", end: "2016-06-30", days: 182, rev: 108, eps: 2.6 }),
  ]);
  const dates: string[] = [];
  for (let t = Date.UTC(2016, 0, 4); t <= Date.UTC(2016, 7, 31); t += 86_400_000) {
    const d = new Date(t);
    if (d.getUTCDay() % 6) dates.push(d.toISOString().slice(0, 10));
  }
  const rows = legacyMonthRows({ dates, closes: dates.map(() => 50), filings, finance: false, market: marketDrawdowns([], []) });
  const byMonth = Object.fromEntries(rows.map((r) => [r.date.slice(0, 7), r]));
  assert.equal(byMonth["2016-01"]!.acc, false, "first filing has no predecessor");
  assert.equal(byMonth["2016-04"]!.acc, true);
  assert.equal(byMonth["2016-07"]!.acc, false, "revenue growth fell");
  assert.equal(byMonth["2016-01"]!.market, null);
});

test("filing in force: strictly before the date and at most 160 days old", () => {
  const f = [legacyFilingRowFromYtd({ filed: "2026-08-01", end: "2026-06-30", rev: 100, rev0: 90, op: 10, op0: 9, ni: 5, ni0: 4, fcf: 3 })!];
  assert.equal(legacyFilingAt(f, "2026-08-01"), -1);
  assert.equal(legacyFilingAt(f, "2026-08-31"), 0);
  assert.equal(legacyFilingAt(f, "2027-01-29"), -1);
  assert.equal(legacyFilingRowFromYtd({ filed: "x", end: "x", rev: 100, rev0: 0, op: 1, op0: 1, ni: 1, ni0: 1, fcf: 1 }), null);
  assert.equal(f[0]!.eps, null, "no EPS-based fields from provider flows");
  assert.equal(f[0]!.ttm, null);
});

const q = (period: string, available: string, revenue: number, netIncome: number, fcf: number): ProviderReport => ({
  period, available, dateSource: "filing_date", revenue, netIncome, operatingIncome: revenue * 0.2, fcf,
  totalAssets: null, currentAssets: null, currentLiabilities: null, equity: null, cash: null, shares: null,
});

test("Preview legacy inputs: fiscal YTD vs prior-year YTD, filing in force per month-end; status can only be off/unavailable", () => {
  const quarterly = [
    q("2025-03-31", "2025-04-25", 100, 10, 8), q("2025-06-30", "2025-07-25", 100, 10, 8), q("2025-09-30", "2025-10-24", 100, 10, 8), q("2025-12-31", "2026-02-10", 100, 10, 8),
    q("2026-03-31", "2026-04-24", 120, 12, 9), q("2026-06-30", "2026-07-24", 120, -30, -40), q("2026-09-30", "2026-10-23", 130, 13, 10),
  ];
  const fiscalYearEnds = ["2024-12-31", "2025-12-31", "2026-12-31"];
  const filings = previewLegacyFilings({ quarterly, annual: [], fiscalYearEnds });
  assert.deepEqual(filings.map((f) => f.end), ["2026-03-31", "2026-06-30", "2026-09-30"]);
  assert.equal(filings[0]!.rev, 20);
  assert.equal(filings[1]!.rev, 20, "H1 YTD 240 vs 200");
  assert.equal(filings[1]!.fc, Math.round((100 * -31) / 240 * 1e5) / 1e5);
  const legacy = previewLegacyInputs(["2026-04-30", "2026-07-31", "2026-10-30"], filings, "Technology");
  assert.equal(legacy[0]![2], 7.5);
  assert.ok((legacy[1]![2] ?? 0) < 0);

  const row = (m: string, draw: number) => {
    const r: unknown[] = Array(31).fill(null);
    r[0] = m;
    r[27] = draw;
    return r;
  };
  const dates = Array.from({ length: 300 }, (_, i) => new Date(Date.UTC(2025, 6, 1) + i * 86_400_000 * 1.4).toISOString().slice(0, 10));
  dates.push("2026-04-30", "2026-07-31", "2026-10-30");
  dates.sort();
  const status = monthlyOpportunityStatus({
    base: [],
    months: [row("2026-04-30", -25), row("2026-07-31", -25), row("2026-10-30", -5)] as never,
    legacy,
    dates,
  });
  assert.equal(status.get("2026-07-31")!.opportunity, "off", "negative FCF margin rules it out");
  assert.equal(status.get("2026-10-30")!.opportunity, "off", "drawdown not deep enough");
  assert.ok(["off", "unavailable"].includes(status.get("2026-04-30")!.opportunity), "never on without EPS-based inputs");
  for (const s of status.values()) assert.notEqual(s.opportunity, "on");
});
