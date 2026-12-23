/**
 * Original Opportunity (Base) filter: exact typed checks, sample regression, tri-state integration,
 * no false exits, and the local Preview dry run.
 *   npx tsx --test lib/finsepa-rating/opportunity-base.test.ts
 * Full regression: FINSEPA_RATING_BASE_SAMPLE=/path/sample.csv.gz (default /tmp/finr-base/sample.csv.gz).
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";

import { ratingAlertCandidates } from "./alerts";
import { buildRatingPayload, monthlyOpportunityStatus } from "./build";
import type { RatingMonthlyRow } from "./cadence";
import {
  UNKNOWN_BASE_INPUTS,
  evaluateOpportunityBase,
  legacyPriceScore,
  verifiedRowBaseInputs,
  type OpportunityBaseInputs,
} from "./opportunity-base";
import { parseBaseSample, verifyBaseSample } from "./opportunity-base-sample";
import { PREVIEW_DRY_RUN_CHANNEL, preparePreviewDryRunDeliveries, previewDryRunEvents } from "./preview-alerts";
import type { RatingTickerRecord } from "./record";
import { addDaysYmd, isUsEquitySession } from "./sessions";
import type { RatingFullPayload } from "./types";

const PASS: OpportunityBaseInputs = { sessions: 300, fc: 5, rev: 2, pe: 15, med: 25, business: 75, val: null, draw: -25, sp: -14, acc: false };

test("all checks pass → on; legacy price score derived from P/E and median when absent", () => {
  assert.equal(legacyPriceScore(15, 25), 95);
  assert.deepEqual(evaluateOpportunityBase(PASS), { status: "on", failed: [], unknown: [] });
});

test("legacy price score matches archived sample values", () => {
  assert.equal(legacyPriceScore(31.89047619047619, 34.385714285714286), 46, "A 2017-12-29");
  assert.equal(legacyPriceScore(34.96666666666667, 34.385714285714286), 34, "A 2018-01-31");
  assert.equal(legacyPriceScore(-5, 20), null, "formula unknown for non-positive P/E");
  assert.equal(legacyPriceScore(10, null), null);
});

test("each failing check turns the filter off, at the exact thresholds", () => {
  const cases: [Partial<OpportunityBaseInputs>, string][] = [
    [{ sessions: 252 }, "sessions"],
    [{ fc: 0 }, "fcf_margin"],
    [{ rev: -0.01 }, "revenue_growth"],
    [{ business: 69.9 }, "business"],
    [{ val: 59 }, "price_score"],
    [{ draw: -19.99 }, "drawdown"],
    [{ pe: 20.01, med: 25, val: 70 }, "pe_discount"],
    [{ sp: -12.4, acc: false }, "market_or_acceleration"],
  ];
  for (const [over, check] of cases) {
    const r = evaluateOpportunityBase({ ...PASS, ...over });
    assert.equal(r.status, "off", check);
    assert.ok(r.failed.includes(check as never), `${check}: ${r.failed}`);
  }
  assert.equal(evaluateOpportunityBase({ ...PASS, business: 70, draw: -20, sp: -12.5 }).status, "on", "boundaries are inclusive");
  assert.equal(evaluateOpportunityBase({ ...PASS, pe: 20, med: 25, val: 60 }).status, "on");
});

test("unknown inputs stay unavailable: never on, never substituted", () => {
  assert.equal(evaluateOpportunityBase({ ...PASS, business: null }).status, "unavailable");
  assert.equal(evaluateOpportunityBase({ ...PASS, med: null }).status, "unavailable", "no median → no price score");
  assert.equal(evaluateOpportunityBase({ ...PASS, sp: -5, acc: null }).status, "unavailable");
  assert.equal(evaluateOpportunityBase({ ...PASS, sp: null, acc: true }).status, "on", "acceleration alone opens the gate");
  assert.equal(evaluateOpportunityBase({ ...PASS, sp: -20, acc: null }).status, "on", "market drawdown alone opens the gate");
  assert.equal(evaluateOpportunityBase(UNKNOWN_BASE_INPUTS).status, "unavailable");
  assert.equal(evaluateOpportunityBase({ ...UNKNOWN_BASE_INPUTS, draw: -5 }).status, "off", "a verified failing input decides");

  const row = Array(31).fill(null) as RatingMonthlyRow;
  row[7] = 95; // archived Business category
  row[10] = 90; // archived Valuation category
  row[23] = 10;
  row[27] = -30;
  const inputs = verifiedRowBaseInputs(row);
  assert.deepEqual(inputs, { ...UNKNOWN_BASE_INPUTS, draw: -30 }, "b / p and the Preview P/E are not used as legacy inputs");
});

const SAMPLE = process.env.FINSEPA_RATING_BASE_SAMPLE ?? "/tmp/finr-base/sample.csv.gz";
test("regression: reproduces every sample row", { skip: !existsSync(SAMPLE) && `sample not found at ${SAMPLE}` }, () => {
  const rows = parseBaseSample(gunzipSync(readFileSync(SAMPLE)).toString("utf8"));
  const r = verifyBaseSample(rows);
  assert.equal(r.rows, 44_056);
  assert.equal(r.positives, 808);
  assert.equal(r.matches, r.rows, r.mismatches.join("; "));
  assert.equal(r.matchesDerivedPriceScore, r.rows);
  assert.equal(r.falsePositives + r.falseNegatives, 0);
});

function sessions(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDaysYmd(d, 1)) if (isUsEquitySession(d)) out.push(d);
  return out;
}
const MONTHS = ["2026-08-31", "2026-09-30", "2026-10-30", "2026-11-30"];
function row(m: string, draw: number, score = 60): RatingMonthlyRow {
  const r = [m, null, null, 19, "2026-08-01", "2026-02-01", -2, score, score, score, score, score, ...Array(19).fill(1)] as RatingMonthlyRow;
  r[27] = draw;
  return r;
}
function record(months: RatingMonthlyRow[], base: RatingTickerRecord["base"]): RatingTickerRecord {
  const dates = sessions("2026-08-03", "2026-12-21");
  return { version: 1, ticker: "TST", name: "Test", sector: "Tech", dates, closes: dates.map((_, i) => 100 + i), months, base, pct: {} };
}

test("archived flags win; months without one use verified inputs; unavailable never ends a period", () => {
  const rec = record(
    [row(MONTHS[0]!, -30), row(MONTHS[1]!, -30), row(MONTHS[2]!, -30), row(MONTHS[3]!, -5)],
    [
      [MONTHS[0]!, false, -3],
      [MONTHS[1]!, true, -22],
    ],
  );
  const st = monthlyOpportunityStatus(rec);
  assert.deepEqual(st.get(MONTHS[0]!), { opportunity: "off", exceptional: "off" }, "archived false wins over draw");
  assert.deepEqual(st.get(MONTHS[1]!), { opportunity: "on", exceptional: "on" });
  assert.deepEqual(st.get(MONTHS[2]!), { opportunity: "unavailable", exceptional: "unavailable" });
  assert.deepEqual(st.get(MONTHS[3]!), { opportunity: "off", exceptional: "off" });

  const p = buildRatingPayload(rec, { importedAt: "x", source: { label: "t", archives: [], note: "n" } }, null);
  const at = (d: string) => p.series.d.indexOf(d);
  assert.equal(p.series.o[at(MONTHS[1]!)], 1);
  assert.equal(p.series.o[at(MONTHS[2]!)], null);
  assert.equal(p.series.o[at(MONTHS[3]!)], 0);
  assert.equal(p.current!.opportunityStatus, "off");
  assert.equal(p.current!.opportunity, false);
  const kinds = p.series.d.flatMap((_, i) => ratingAlertCandidates("TST", p.series, i).map((e) => e.kind));
  assert.ok(kinds.includes("opportunity_opened") && kinds.includes("exceptional"));
  assert.ok(!kinds.includes("opportunity_ended"), "on → unavailable → off is not an observed exit");
  assert.equal(p.series.s[0], null, "unscored close before first month");
  assert.equal(p.series.o[0], null, "unscored close has unavailable o");
  assert.equal(p.series.x[0], null, "unscored close has unavailable x");
});

function previewPayload(over: Partial<RatingFullPayload> = {}): RatingFullPayload {
  const d = ["2026-11-27", "2026-11-30", "2026-12-01", "2026-12-02"];
  return {
    access: "full",
    ticker: "AFRM",
    name: "Affirm",
    sector: "Tech",
    coverage: { kind: "preview", generatedAt: "", reportCurrency: "USD", fxConverted: false, note: "" },
    provenance: { archive: { label: "", from: d[0]!, to: d[3]!, importedAt: "", note: "" }, current: null },
    asOf: { close: d[3]!, closeSource: "provider", fundamentalsMonth: "2026-11-30", lastFiling: null, stale: false, scored: d[3]! },
    current: { score: 72, raw: 72, zone: "strong", categories: { business: 1, growth: 1, health: 1, valuation: 1, technicals: 1 }, opportunity: false, exceptional: false, opportunityStatus: "unavailable", exceptionalStatus: "unavailable", metricsAvailable: 19, marketDrawdown: null, pendingZone: null },
    series: { d, c: [1, 1, 1, 1], s: [60, 60, 66, 72], r: [60, 60, 66, 72], b: [], g: [], h: [], p: [], t: [], o: [null, null, null, null], x: [null, null, null, null], f: [0, 0, 0, 0] },
    currentFromIndex: null,
    opportunityPeriods: [],
    exceptionalMarkers: [],
    drivers: [],
    insights: [],
    currentInsight: null,
    insightMode: "rules",
    ...over,
  } as RatingFullPayload;
}

test("Preview dry run: validated non-opportunity events only, distinct keys, gated, never on stale or archive payloads", () => {
  const p = previewPayload();
  const [e] = previewDryRunEvents(p);
  assert.ok(e);
  assert.equal(e.kind, "zone_changed");
  assert.equal(e.channel, PREVIEW_DRY_RUN_CHANNEL);
  assert.equal(e.dryRun, true);
  assert.match(e.eventKey, /^preview-dry-run:AFRM:2026-12-02$/);
  assert.match(e.title, /^\[Preview dry run\]/);

  assert.deepEqual(previewDryRunEvents({ ...p, asOf: { ...p.asOf, stale: true } }), [], "stale scores never");
  assert.deepEqual(previewDryRunEvents({ ...p, coverage: { kind: "archive" } }), [], "archive payloads use the real path");
  const fallback = previewPayload({ coverage: { kind: "archive", previewFrom: "2026-12-02" } });
  assert.deepEqual(previewDryRunEvents(fallback), [], "archive → Preview hand-over close never fires");
  assert.equal(previewDryRunEvents(previewPayload({ coverage: { kind: "archive", previewFrom: "2026-11-30" } }))[0]?.source, "archive_fallback");

  const opp = previewPayload({ series: { ...p.series, s: [60, 60, 60, 60], o: [0, 0, 0, 1], x: [0, 0, 0, 1] } });
  assert.deepEqual(previewDryRunEvents(opp), [], "Opportunity / Exceptional never in the dry run");

  const deliveries = preparePreviewDryRunDeliveries({
    followers: [
      { userId: "pro", ticker: "afrm" },
      { userId: "free", ticker: "AFRM" },
      { userId: "pro", ticker: "AFRM" },
      { userId: "pro", ticker: "OTHER" },
    ],
    isPro: (id) => id === "pro",
    isCovered: () => true,
    eventsByTicker: new Map([["AFRM", previewDryRunEvents(p)]]),
  });
  assert.deepEqual(deliveries.map((d) => d.dedupeKey), ["pro|preview-dry-run:AFRM:2026-12-02"]);
});
