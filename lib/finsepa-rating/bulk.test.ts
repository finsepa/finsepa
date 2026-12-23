/**
 * Bulk Preview backfill helpers: candidate filtering/dedupe/priority, pacing and budget.
 *   npx tsx --test lib/finsepa-rating/bulk.test.ts
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { bulkBudgetAllows, createRequestPacer, dedupeOtcByCompany, isExcludedName, isFundOrShell, previewExchangeOverride, selectExpandCandidates, isRetryableBulkError, selectBulkCandidates, type BulkSymbolRow } from "./bulk";

const sym = (code: string, extra: Partial<BulkSymbolRow> = {}): BulkSymbolRow => ({
  code, name: `${code} Inc`, exchange: "NASDAQ", type: "Common Stock", currency: "USD", isin: `US${code}`, ...extra,
});

test("candidates: common stocks/ADRs on major exchanges only, deduped, liquid first then market cap", () => {
  const symbols = [
    sym("AAA"), sym("BBB"), sym("CCC", { exchange: "NYSE" }), sym("ILLQ"),
    sym("SPY", { type: "ETF" }), sym("XPFD", { type: "Preferred Share" }), sym("OTCX", { exchange: "PINK" }),
    sym("ABCDW"), sym("SPAC", { name: "Blue Acquisition Corp" }), sym("CEF", { name: "Global Income Fund" }),
    sym("BRK-B", { exchange: "NYSE", isin: "USBRKB" }), sym("BAC-PL", { exchange: "NYSE" }),
    sym("DUPE", { isin: "USAAA" }), sym("RATED"), sym("NOMC"), sym("ADR", { name: "Foo plc American Depositary Shares", exchange: "NYSE" }),
  ];
  const screener = ["AAA", "BBB", "CCC", "ILLQ", "SPY", "XPFD", "OTCX", "ABCDW", "SPAC", "CEF", "BRK-B", "BAC-PL", "DUPE", "RATED", "ADR"].map((code, i) => ({
    code, marketCap: (100 - i) * 1e9, close: 50, avgVolume: code === "ILLQ" ? 10 : 1e6,
  }));
  const out = selectBulkCandidates(symbols, screener, (t) => t === "RATED");
  assert.deepEqual(out.map((c) => c.ticker), ["AAA", "BBB", "CCC", "BRK-B", "ADR", "ILLQ", "NOMC"]);
  assert.equal(out.at(-2)!.liquid, false);
  assert.equal(out.at(-1)!.marketCap, 0);
});

test("closed-end funds and SPACs typed as common stock are excluded; operating managers and BDCs kept", () => {
  assert.equal(isFundOrShell("BlackRock Credit Allocation Income Trust", "Asset Management"), true);
  assert.equal(isFundOrShell("Nuveen Select Tax-Free Income Portfolio", "Asset Management"), true);
  assert.equal(isFundOrShell("dMY Squared Technology Group Inc", "Shell Companies"), true);
  assert.equal(isFundOrShell("Churchill Capital Acquisition Corp", ""), true);
  assert.equal(isFundOrShell("Blackstone Inc", "Asset Management"), false);
  assert.equal(isFundOrShell("Ares Capital Corporation", "Asset Management"), false);
  assert.equal(isFundOrShell("Realty Income Corp", "REIT - Retail"), false);
  const otc = selectBulkCandidates(
    [sym("ABCDF", { exchange: "OTCQX" }), sym("PNKKF", { exchange: "PINK" }), sym("QBQBY", { exchange: "OTCQB" }), sym("NOPXF", { exchange: "OTCQX" })],
    [{ code: "ABCDF", marketCap: 5e9, close: 20, avgVolume: 1e5 }, { code: "PNKKF", marketCap: 9e9, close: 20, avgVolume: 1e5 }, { code: "QBQBY", marketCap: 1e9, close: 5, avgVolume: 1e5 }],
    () => false,
    { tier: "otc" },
  );
  assert.deepEqual(otc.map((c) => [c.ticker, c.tier]), [["ABCDF", "otc"], ["QBQBY", "otc"]], "OTCQX/OTCQB with a USD close only; never Pink");
});

test("OTC fallback: one line per company, ADR preferred, no duplicate of a major listing", () => {
  const c = (ticker: string, name: string, marketCap: number) => ({ ticker, name, exchange: "OTCQX", marketCap, liquid: true, tier: "otc" as const });
  const out = dedupeOtcByCompany([c("RHHVF", "Roche Holding AG", 3e11), c("RHHBY", "Roche Holding AG ADR", 2.9e11), c("TSMWF", "Taiwan Semiconductor Manufacturing Co Ltd", 1e12), c("DTEGY", "Deutsche Telekom AG", 1.5e11)], ["Taiwan Semiconductor Manufacturing Company Limited"]);
  assert.deepEqual(out.map((x) => x.ticker), ["RHHBY", "DTEGY"]);
});

test("name exclusions keep operating companies: Preferred Bank, LP common units, ADRs of preferred shares", () => {
  assert.equal(isExcludedName("Preferred Bank"), false);
  assert.equal(isExcludedName("XPLR Infrastructure LP Unit"), false);
  assert.equal(isExcludedName("Companhia Energetica de Minas Gerais CEMIG ADR Preferred"), false);
  assert.equal(isExcludedName("Bank of America Corp Preferred Series L"), true);
  assert.equal(isExcludedName("Blue Ocean Acquisition Corp Units"), true);
  assert.equal(isExcludedName("Foo Holdings Warrants"), true);
});

test("expansion pool: current close + year of history, OTCQX/QB any price, deduped vs rated companies, Pink excluded", () => {
  const symbols = [
    sym("MAJR", { exchange: "NYSE" }), sym("SHRT", { exchange: "NYSE" }), sym("STAL", { exchange: "NYSE" }),
    sym("CHEAF", { exchange: "OTCQB", name: "Cheap Mining Corp" }), sym("PINKF", { exchange: "PINK" }),
    sym("ROCHF", { exchange: "OTCQX", name: "Rated Co AG" }), sym("XFND", { exchange: "NYSE", name: "Global Income Closed Fund" }),
  ];
  const last = ["MAJR", "SHRT", "CHEAF", "PINKF", "ROCHF", "XFND"].map((code) => ({ code, close: code === "CHEAF" ? 0.4 : 20, volume: 1e5 }));
  const history = ["MAJR", "STAL", "CHEAF", "PINKF", "ROCHF", "XFND"].map((code) => ({ code, close: 10, volume: 1e5 }));
  const rejected = new Map<string, string>();
  const out = selectExpandCandidates({ symbols, last, history, isRated: () => false, tried: new Set(), ratedNames: ["Rated Co AG ADR"], rejected });
  assert.deepEqual(out.map((c) => [c.ticker, c.tier]), [["MAJR", "major"], ["CHEAF", "otc"]]);
  assert.equal(rejected.get("SHRT"), "short_history");
  assert.equal(rejected.get("STAL"), "no_current_close");
  assert.equal(rejected.get("ROCHF"), "duplicate_company");
  assert.equal(rejected.get("XFND"), "fund_shell_or_derivative");
  assert.equal(rejected.has("PINKF"), false, "Pink never considered");
});

test("refresh exchange override: only whitelisted tickers with an existing record get OTCQX/OTCQB", () => {
  const wl = new Set(["FNMA", "BRK-B"]);
  const re = previewExchangeOverride("FNMA", true, wl);
  assert.ok(re?.test("OTCQX") && re.test("OTCQB") && re.test("NYSE"));
  assert.equal(re?.test("PINK"), false);
  assert.equal(re?.test("OTCGREY"), false);
  assert.ok(previewExchangeOverride("brk.b", true, wl), "normalized ticker");
  assert.equal(previewExchangeOverride("FNMA", false, wl), undefined, "no record: default policy");
  assert.equal(previewExchangeOverride("ABCDF", true, wl), undefined, "not whitelisted: default policy");
});

test("retryable errors, pacing and budget", async () => {
  assert.equal(isRetryableBulkError("provider_fundamentals_empty"), true);
  assert.equal(isRetryableBulkError("insufficient_price_history"), false);
  const t = 0;
  const slept: number[] = [];
  const p = createRequestPacer(3600, () => t, async (ms) => void slept.push(ms));
  await p.take();
  await p.take();
  p.pause(5000);
  await p.take();
  assert.deepEqual(slept, [1000, 5000]);
  assert.equal(bulkBudgetAllows({ spent: 74_990, inFlight: 0, cap: 75_000, perListing: 14, available: 1e6, reserve: 10_000 }), false);
  assert.equal(bulkBudgetAllows({ spent: 0, inFlight: 15, cap: 75_000, perListing: 14, available: 10_100, reserve: 10_000 }), false);
  assert.equal(bulkBudgetAllows({ spent: 0, inFlight: 0, cap: 75_000, perListing: 14, available: null, reserve: 10_000 }), false);
  assert.equal(bulkBudgetAllows({ spent: 1000, inFlight: 3, cap: 75_000, perListing: 14, available: 800_000, reserve: 10_000 }), true);
});
