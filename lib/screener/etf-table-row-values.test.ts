import assert from "node:assert/strict";
import { test } from "node:test";

import {
  buildEtfTableRow,
  formatEtfPriceCell,
  normalizeEtfTableRows,
} from "@/lib/screener/etf-table-row-values";
import {
  CURATED_US_ETFS_TOP100,
  resolveEtfsDerivedForRequest,
} from "@/lib/screener/screener-etfs-universe-model";

const NO_META = { adjustedClose: null, refund1dP: null, refund1mP: null, refundYtdP: null };

/** 100 ETFs: every 7th has no quote and no screener close; every 5th has no 1M / YTD anywhere. */
function build100() {
  return CURATED_US_ETFS_TOP100.map(({ ticker, name }, i) => {
    const missingQuote = i % 7 === 0;
    const missingDerived = i % 5 === 0;
    return buildEtfTableRow({
      ticker,
      name,
      quote: missingQuote ? null : { price: 100 + i, changePercent1D: i % 2 ? 0.5 : -0.25 },
      derived: missingDerived ? null : { changePercent1M: 1.5, changePercentYTD: 9.25 },
      meta: NO_META,
    });
  });
}

test("100 rows including missing quotes: missing price / 1D are NaN (never 0), 1M / YTD null", () => {
  const rows = build100();
  assert.equal(rows.length, 100);
  const missing = rows.filter((_, i) => i % 7 === 0);
  assert.equal(missing.length, 15);
  for (const r of missing) {
    assert.ok(Number.isNaN(r.value), `${r.symbol} value`);
    assert.ok(Number.isNaN(r.change1D), `${r.symbol} change1D`);
  }
  for (const r of rows) {
    assert.notEqual(r.value, 0);
    assert.ok(r.change1M == null || Number.isFinite(r.change1M));
  }
  assert.equal(rows.filter((r) => r.change1M == null).length, 20);
});

test("JSON round trip: NaN → null → normalized back; no row dropped, no fake zero, cells render '-'", () => {
  const wire = JSON.parse(JSON.stringify(build100())) as unknown[];
  assert.equal((wire[0] as { value: unknown }).value, null);
  const rows = normalizeEtfTableRows(wire);
  assert.equal(rows.length, 100);
  for (const [i, r] of rows.entries()) {
    if (i % 7 === 0) {
      assert.ok(Number.isNaN(r.value));
      assert.ok(Number.isNaN(r.change1D));
      assert.equal(formatEtfPriceCell(r.value), "-");
    } else {
      assert.equal(r.value, 100 + i);
      assert.notEqual(formatEtfPriceCell(r.value), "-");
    }
    if (i % 5 === 0) {
      assert.equal(r.change1M, null);
      assert.equal(r.changeYTD, null);
    }
  }
});

test("price 0 and non-finite inputs are treated as missing", () => {
  const r = buildEtfTableRow({
    ticker: "spy",
    name: "SPDR S&P 500",
    quote: { price: 0, changePercent1D: 0 },
    derived: { changePercent1M: Number.NaN, changePercentYTD: Number.POSITIVE_INFINITY },
    meta: NO_META,
  });
  assert.equal(r.symbol, "SPY");
  assert.ok(Number.isNaN(r.value));
  assert.ok(Number.isNaN(r.change1D), "1D 0% is not shown without a price");
  assert.equal(r.change1M, null);
  assert.equal(r.changeYTD, null);
  assert.equal(formatEtfPriceCell(null), "-");
  assert.equal(formatEtfPriceCell(undefined), "-");
});

test("screener fallback: close + returns fill when live quote is missing", () => {
  const r = buildEtfTableRow({
    ticker: "QQQ",
    name: "Invesco QQQ",
    quote: null,
    derived: null,
    meta: { adjustedClose: 512.3, refund1dP: -0.4, refund1mP: 2.1, refundYtdP: 18 },
  });
  assert.equal(r.value, 512.3);
  assert.equal(r.change1D, -0.4);
  assert.equal(r.change1M, 2.1);
  assert.equal(r.changeYTD, 18);
});

test("live price without live 1D falls back to the screener 1D; 0% is kept when it is real", () => {
  const r = buildEtfTableRow({
    ticker: "VTI",
    name: "Vanguard Total",
    quote: { price: 290, changePercent1D: null },
    meta: { adjustedClose: 289, refund1dP: 0, refund1mP: null, refundYtdP: null },
  });
  assert.equal(r.value, 290);
  assert.equal(r.change1D, 0);
});

test("normalize drops symbol-less rows and defaults name to symbol", () => {
  const rows = normalizeEtfTableRows([null, 5, { name: "x" }, { symbol: " iwm ", value: "12", change1D: null }]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.symbol, "IWM");
  assert.equal(rows[0]!.name, "IWM");
  assert.ok(Number.isNaN(rows[0]!.value), "string price is not trusted");
  assert.deepEqual(normalizeEtfTableRows(undefined), []);
});

// --- Request-path derived resolution (no provider dependency) ---

const UNIVERSE = CURATED_US_ETFS_TOP100.map((e) => e.ticker);

test("cold miss with no blob and no bar snapshots: one batched read, zero history fetches, rows still render", async () => {
  let blobReads = 0;
  const barBatches: string[][] = [];
  const res = await resolveEtfsDerivedForRequest<{ m: number }, number[]>({
    universe: UNIVERSE,
    readBlob: async () => {
      blobReads += 1;
      return null;
    },
    readBarSnapshots: async (t) => {
      barBatches.push([...t]);
      return new Map();
    },
    toDerived: (b) => ({ m: b.length }),
  });
  assert.equal(blobReads, 1);
  assert.equal(barBatches.length, 1, "single batched snapshot query, not 100 calls");
  assert.equal(barBatches[0]!.length, 100);
  assert.equal(res.source, "none");
  assert.equal(res.missing.length, 100);
  assert.deepEqual(res.derived, {});
});

test("full blob: no bar snapshot read at all", async () => {
  const blob = Object.fromEntries(UNIVERSE.map((t) => [t, { m: 1 }]));
  let barReads = 0;
  const res = await resolveEtfsDerivedForRequest<{ m: number }, number[]>({
    universe: UNIVERSE,
    readBlob: async () => blob,
    readBarSnapshots: async () => {
      barReads += 1;
      return new Map();
    },
    toDerived: () => ({ m: 0 }),
  });
  assert.equal(barReads, 0);
  assert.equal(res.source, "blob");
  assert.equal(Object.keys(res.derived).length, 100);
});

test("partial blob: only the gap goes to the batched bar snapshot read", async () => {
  const blob = Object.fromEntries(UNIVERSE.slice(0, 90).map((t) => [t, { m: 1 }]));
  let asked: string[] = [];
  const res = await resolveEtfsDerivedForRequest<{ m: number }, number[]>({
    universe: UNIVERSE,
    readBlob: async () => blob,
    readBarSnapshots: async (t) => {
      asked = [...t];
      return new Map(t.slice(0, 6).map((x) => [x, [1, 2, 3]]));
    },
    toDerived: (b) => ({ m: b.length }),
  });
  assert.deepEqual(asked, UNIVERSE.slice(90));
  assert.equal(res.source, "blob+bar_snapshots");
  assert.equal(Object.keys(res.derived).length, 96);
  assert.deepEqual(res.missing, UNIVERSE.slice(96));
  assert.deepEqual(res.derived[UNIVERSE[90]!], { m: 3 });
});
