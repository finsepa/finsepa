/**
 * Supplementary archived listings: data-only parsing, record build, precedence and Preview fill.
 *   npx tsx --test lib/finsepa-rating/supplement.test.ts
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import Module from "node:module";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import type { RatingMonthlyRow } from "./cadence";
import { handleRatingRequest, type RatingHandlerDeps } from "./handler";
import { emptyProviderManifest, isMonthlyTarget, planPreviewTargets } from "./preview";
import type { RatingTickerRecord } from "./record";
import { buildSupplementRecord, mergeSupplementWithPreview, parseJsAssignmentJson, type SupplementManifest } from "./supplement";

const row = (m: string, cats: (number | null)[] = [60, 60, 60, 60, 60]): RatingMonthlyRow =>
  [m, 1, 50, 19, "2026-10-29", "2026-02-12", -5, ...cats, 10, 12, 20, 100, 100, 5, 5, 3, 40, 1.5, 10, 30, 5, 6, 3, -5, 50, 2, 3] as RatingMonthlyRow;

test("parses `const X = <json>;` as data without evaluating code", () => {
  assert.deepEqual(parseJsAssignmentJson('const D = [["2026-12-15"],{"A":1}];'), [["2026-12-15"], { A: 1 }]);
  assert.throws(() => parseJsAssignmentJson("const D = (() => 1)();"));
});

test("record build maps calendar index + gaps to dates, keeps archived rows, empty base", () => {
  const calendar = ["2026-11-25", "2026-11-27", "2026-11-30", "2026-12-01", "2026-12-02"];
  const rows = [row("2026-11-30")];
  const built = buildSupplementRecord({
    ticker: "ALAB",
    entry: ["Astera Labs", "Tech", [], 0, [[2, 3]], [10, 11, 12, 13]],
    calendar,
    rows,
    xsection: { "2026-11-30": Array.from({ length: 11 }, () => [0, 5, 50, 100]) },
  });
  assert.ok(!("error" in built));
  assert.deepEqual(built.record.dates, ["2026-11-25", "2026-11-27", "2026-12-01", "2026-12-02"]);
  assert.deepEqual(built.record.months, rows, "archived row unchanged incl. Valuation (col 10)");
  assert.deepEqual(built.record.base, [], "no Opportunity flags");
  assert.equal(built.record.pct["2026-11-30"]![0], 50);
  assert.equal(built.checks.filingNotBeforeMonthEnd, 0);
  const bad = buildSupplementRecord({ ticker: "X", entry: ["X", "T", [], 0, [], [1, -1]], calendar, rows, xsection: {} });
  assert.deepEqual(bad, { error: "bad_close" });
});

test("Preview rows only fill month-ends after the archive", () => {
  const supp = { version: 1, ticker: "SHOP", name: "", sector: "", dates: [], closes: [], months: [row("2026-10-30"), row("2026-11-30")], base: [], pct: {} } as RatingTickerRecord;
  const prev = { ...supp, months: [row("2026-11-30", [1, 1, 1, 1, 1]), row("2026-12-31", [2, 2, 2, 2, 2])], pct: { "2026-12-31": Array(11).fill(9) } };
  assert.equal(mergeSupplementWithPreview(supp, null).previewFrom, null);
  const merged = mergeSupplementWithPreview(supp, prev);
  assert.equal(merged.previewFrom, "2026-12-31");
  assert.deepEqual(merged.record.months.map((r) => [r[0], r[7]]), [["2026-10-30", 60], ["2026-11-30", 60], ["2026-12-31", 2]]);
  assert.deepEqual(merged.record.pct["2026-12-31"], Array(11).fill(9));
});

test("scheduler skips supplementary listings until a month-end after their archive", () => {
  const args = {
    universe: [{ ticker: "SHOP", indexes: ["NDX"] }],
    archive: new Set<string>(),
    manifest: emptyProviderManifest(""),
    requests: [],
    now: new Date("2026-12-22T15:00:00Z"),
    supplementLastMonth: { SHOP: "2026-11-30" },
  };
  assert.deepEqual(planPreviewTargets({ ...args, monthEnd: "2026-11-30" }), []);
  assert.deepEqual(planPreviewTargets({ ...args, monthEnd: "2026-12-31" }).map((p) => p.ticker), ["SHOP"]);
});

test("supplement-only listing (no Preview record) is monthly rollover work, deadline-ordered, gap backoff kept", () => {
  const manifest = emptyProviderManifest("");
  manifest.entries.AAA = { reportCurrency: "USD", notes: [], origin: "index", method: 2, generatedAt: "", through: "2026-12-31", lastMonth: "2026-11-30" };
  const args = {
    universe: [
      { ticker: "AAA", indexes: ["SPX"] },
      { ticker: "SPCX", indexes: ["NDX"] },
    ],
    archive: new Set<string>(),
    manifest,
    requests: [],
    monthEnd: "2026-12-31",
    supplementLastMonth: { SPCX: "2026-10-30" },
  };
  const plan = planPreviewTargets({ ...args, now: new Date("2027-01-01T00:00:00Z") });
  assert.deepEqual(
    plan.map((p) => [p.ticker, p.reason, p.lastMonth]),
    [
      ["SPCX", "supplement_rollover", "2026-10-30"],
      ["AAA", "new_month", "2026-11-30"],
    ],
    "older served month first",
  );
  assert.ok(isMonthlyTarget(plan[0]!));
  // Data gap: waits out the 24 h new-listing backoff (no record to fall back on), then retries.
  manifest.gaps.SPCX = { error: "insufficient_price_history", at: "2027-01-01T00:00:00Z", attempts: 1, origin: "index" };
  assert.deepEqual(planPreviewTargets({ ...args, now: new Date("2027-01-01T23:00:00Z") }).map((p) => p.ticker), ["AAA"]);
  assert.deepEqual(planPreviewTargets({ ...args, now: new Date("2027-01-02T00:00:00Z") }).map((p) => p.ticker), ["SPCX", "AAA"]);
  // Not planned again once a Preview record exists (then it is ordinary new_month work).
  delete manifest.gaps.SPCX;
  manifest.entries.SPCX = { ...manifest.entries.AAA!, lastMonth: "2026-12-31" };
  assert.deepEqual(planPreviewTargets({ ...args, now: new Date("2027-01-02T00:00:00Z") }).map((p) => p.ticker), ["AAA"]);
});

test("store precedence archive > supplement > preview; alerts excluded; free locked, Pro full", async () => {
  const load = (Module as unknown as { _load: (r: string, ...a: unknown[]) => unknown })._load;
  (Module as unknown as { _load: (r: string, ...a: unknown[]) => unknown })._load = (r, ...a) => (r === "server-only" ? {} : load(r, ...a));
  const dir = mkdtempSync(path.join(os.tmpdir(), "finr-supp-"));
  process.env.FINSEPA_RATING_DATA_DIR = dir;
  const dates = ["2026-11-27", "2026-11-30", "2026-12-01"];
  const rec = (ticker: string, name: string, cats?: (number | null)[]) =>
    JSON.stringify({ version: 1, ticker, name, sector: "Tech", dates, closes: [10, 11, 11], months: [row("2026-11-30", cats)], base: [], pct: {} });
  for (const d of ["tickers", "supplement/tickers", "provider/tickers"]) mkdirSync(path.join(dir, d), { recursive: true });
  writeFileSync(path.join(dir, "manifest.json"), JSON.stringify({ importedAt: "2026-12-01T00:00:00Z", source: { label: "Archive", archives: [], note: "n" }, tickers: ["AAA"], lastClose: "2026-12-01" }));
  writeFileSync(path.join(dir, "tickers/AAA.json"), rec("AAA", "Archive AAA"));
  writeFileSync(path.join(dir, "supplement/tickers/AAA.json"), rec("AAA", "Supplement AAA"));
  writeFileSync(path.join(dir, "supplement/tickers/SHOP.json"), rec("SHOP", "Shopify", [70, 54, 84, 22, 61]));
  writeFileSync(path.join(dir, "provider/tickers/SHOP.json"), rec("SHOP", "Shopify preview", [65, 85, 84, 8, 61]));
  writeFileSync(path.join(dir, "provider/tickers/RACE.json"), rec("RACE", "Ferrari"));
  const supp: SupplementManifest = {
    version: 1,
    importedAt: "2026-12-22T00:00:00Z",
    source: { label: "Supp", files: [], note: "No Opportunity flags or alerts." },
    tickers: ["AAA", "SHOP"],
    lastClose: "2026-12-01",
    checks: {},
  };
  writeFileSync(path.join(dir, "supplement/manifest.json"), JSON.stringify(supp));
  const entry = { generatedAt: "", through: "2026-12-01", lastMonth: "2026-11-30", reportCurrency: "USD", notes: [], origin: "index" };
  writeFileSync(path.join(dir, "provider/manifest.json"), JSON.stringify({ ...emptyProviderManifest(""), entries: { SHOP: entry, RACE: entry } }));

  const store = await import("./store.server");
  assert.equal(store.ratingCoverageKind("AAA"), "archive");
  assert.equal(store.ratingCoverageKind("SHOP"), "supplement");
  assert.equal(store.ratingCoverageKind("RACE"), "preview");
  assert.equal(store.isArchiveRatingCovered("SHOP"), false, "alerts never cover supplementary listings");
  assert.deepEqual(store.listRatingTickers(), ["AAA", "SHOP", "RACE"], "daily refresh covers all three");
  assert.equal(store.loadRatingRecord("AAA")!.name, "Archive AAA");
  const shop = store.loadRatingPayload("SHOP")!;
  assert.equal(shop.coverage.kind, "supplement");
  assert.deepEqual(shop.current!.categories, { business: 70, growth: 54, health: 84, valuation: 22, technicals: 61 }, "archived scores beat Preview");
  assert.equal(shop.current!.opportunity, false);

  const deps: RatingHandlerDeps = {
    resolveViewer: async () => ({ userId: "u" }),
    resolveIsPro: async () => false,
    isCovered: store.isRatingCovered,
    loadPayload: async (t) => store.loadRatingPayload(t),
  };
  assert.equal((await handleRatingRequest("SHOP", deps)).status, 403);
  const pro = await handleRatingRequest("SHOP", { ...deps, resolveIsPro: async () => true });
  assert.equal(pro.status, 200);
  assert.equal(pro.headers.get("cache-control"), "private, no-store, max-age=0");
});
