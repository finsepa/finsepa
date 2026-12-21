/**
 * Run: npx tsx --test lib/screener/top500-snapshot-normalize.test.ts
 */

import assert from "node:assert/strict";
import test from "node:test";

import {
  filterScreenerTop500ExcludedTickers,
  normalizeTop500SnapshotRows,
  top500RowsFromUsEquityMcap,
  type TopCompanyUniverseRow,
} from "./top500-snapshot-normalize";

function row(ticker: string, marketCapUsd = 1e9): TopCompanyUniverseRow {
  return {
    ticker,
    name: ticker,
    exchange: "US",
    sector: null,
    industry: null,
    marketCapUsd,
    adjustedClose: null,
    refund1dP: null,
    refund5dP: null,
    refund1mP: null,
    refundYtdP: null,
    closes5d: null,
    earningsShare: null,
  };
}

test("filterScreenerTop500ExcludedTickers drops GOOG and SKHY ADRs", () => {
  const out = filterScreenerTop500ExcludedTickers([
    row("AAPL"),
    row("GOOG"),
    row("GOOGL"),
    row("SKHY"),
    row("SKHYY"),
  ]);
  assert.deepEqual(
    out.map((r) => r.ticker),
    ["AAPL", "GOOGL"],
  );
});

test("normalizeTop500SnapshotRows rejects empty and tiny blobs", () => {
  assert.equal(normalizeTop500SnapshotRows(null), null);
  assert.equal(normalizeTop500SnapshotRows([]), null);
  assert.equal(normalizeTop500SnapshotRows([row("AAPL")]), null);
});

test("normalizeTop500SnapshotRows accepts a usable snapshot and applies exclusions", () => {
  const rows = Array.from({ length: 120 }, (_, i) => row(`T${i}`));
  rows[0] = row("GOOG");
  const normalized = normalizeTop500SnapshotRows(rows);
  assert.ok(normalized);
  assert.equal(normalized!.length, 119);
  assert.ok(!normalized!.some((r) => r.ticker === "GOOG"));
});

test("normalizeTop500SnapshotRows re-sorts by market cap descending", () => {
  const rows = Array.from({ length: 120 }, (_, i) => row(`T${String(i).padStart(3, "0")}`, 1e9 + i));
  rows[10] = row("LRCX", 2e11);
  rows[20] = row("AAPL", 4e12);
  rows[30] = row("MSFT", 3e12);
  const normalized = normalizeTop500SnapshotRows(rows);
  assert.ok(normalized);
  assert.deepEqual(
    normalized!.slice(0, 3).map((r) => r.ticker),
    ["AAPL", "MSFT", "LRCX"],
  );
});

test("top500RowsFromUsEquityMcap builds a market-cap ordered universe and drops ETFs / blanks", () => {
  const entries: [string, { name: string; marketCapUsd: number }][] = Array.from({ length: 600 }, (_, i) => [
    `t${i}`,
    { name: `Company ${i}`, marketCapUsd: 2e9 + i },
  ]);
  entries.push(["NVDA", { name: "NVIDIA Corp", marketCapUsd: 5e12 }]);
  entries.push(["AAPL", { name: "Apple Inc", marketCapUsd: 4e12 }]);
  entries.push(["SPY", { name: "SPDR S&P 500 ETF Trust", marketCapUsd: 6e12 }]);
  entries.push(["ZERO", { name: "No Cap", marketCapUsd: 0 }]);
  const rows = top500RowsFromUsEquityMcap(entries, (name) => /\betf\b/i.test(name));
  assert.ok(rows);
  assert.equal(rows!.length, 500);
  assert.deepEqual(rows!.slice(0, 2).map((r) => r.ticker), ["NVDA", "AAPL"]);
  assert.ok(!rows!.some((r) => r.ticker === "SPY" || r.ticker === "ZERO"));
  assert.equal(rows![2].ticker, "T599");
  assert.equal(rows![0].sector, null);
});

test("top500RowsFromUsEquityMcap returns null when too few usable rows", () => {
  const entries: [string, { name: string; marketCapUsd: number }][] = Array.from({ length: 40 }, (_, i) => [
    `T${i}`,
    { name: `Company ${i}`, marketCapUsd: 2e9 },
  ]);
  assert.equal(top500RowsFromUsEquityMcap(entries, () => false), null);
});
