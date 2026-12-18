import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  selectFairBatchExtras,
  simulateFairBatchRotation,
} from "@/lib/market/equity-live-quotes-rotation";
import {
  EQUITY_LIVE_QUOTE_MAX_BATCH,
  equityLiveQuoteHubSlotCount,
  equityLiveQuoteMaxExtrasSlots,
} from "@/lib/market/equity-live-quotes-batch";

const POLL_MS = 15_000;
const HUBS = equityLiveQuoteHubSlotCount();
const MAX_EXTRAS = equityLiveQuoteMaxExtrasSlots(true);

function watchlistTiers(n: number) {
  return [
    {
      priority: 2,
      symbols: Array.from({ length: n }, (_, i) => `W${String(i).padStart(3, "0")}`),
    },
  ];
}

describe("selectFairBatchExtras", () => {
  it("dedupes across tiers and prefers priority 0–1", () => {
    const batch = selectFairBatchExtras({
      tiers: [
        { priority: 0, symbols: ["AAPL"] },
        { priority: 1, symbols: ["MSFT", "AAPL"] },
        { priority: 2, symbols: ["MSFT", "GOOG"] },
      ],
      lastIncludedAtMs: new Map(),
      nowMs: 1_000,
      maxExtras: 10,
      rotationEpoch: 0,
    });
    assert.deepEqual(batch.slice(0, 2).sort(), ["AAPL", "MSFT"].sort());
    assert.ok(batch.includes("GOOG"));
  });

  it("reserves slots so a large portfolio cannot permanently starve watchlist", () => {
    const portfolio = Array.from({ length: 100 }, (_, i) => `P${String(i).padStart(3, "0")}`);
    const watchlist = Array.from({ length: 50 }, (_, i) => `W${String(i).padStart(3, "0")}`);
    const batch = selectFairBatchExtras({
      tiers: [
        { priority: 1, symbols: portfolio },
        { priority: 2, symbols: watchlist },
      ],
      lastIncludedAtMs: new Map(),
      nowMs: 1_000,
      maxExtras: MAX_EXTRAS,
      rotationEpoch: 0,
    });
    assert.ok(batch.length <= MAX_EXTRAS);
    assert.ok(batch.some((s) => s.startsWith("W")), "watchlist must get reserved rotation slots");
    assert.ok(batch.some((s) => s.startsWith("P")), "portfolio still included");
  });

  it("rotates equal-age extras across epochs", () => {
    const symbols = Array.from({ length: 20 }, (_, i) => `X${String(i).padStart(2, "0")}`);
    const a = selectFairBatchExtras({
      tiers: [{ priority: 2, symbols }],
      lastIncludedAtMs: new Map(),
      nowMs: 1,
      maxExtras: 5,
      rotationEpoch: 0,
    });
    const b = selectFairBatchExtras({
      tiers: [{ priority: 2, symbols }],
      lastIncludedAtMs: new Map(),
      nowMs: 1,
      maxExtras: 5,
      rotationEpoch: 5,
    });
    assert.notDeepEqual(a, b);
  });
});

describe("fair batch rotation simulations (Phase 2.6.2)", () => {
  const cases = [20, 80, 100, 150, 200, 500] as const;

  for (const n of cases) {
    it(`n=${n}: zero permanent starvation under supported ticks`, () => {
      // Enough ticks for every symbol to enter at least once when rotating ≤ MAX_EXTRAS.
      const ticks = Math.max(40, Math.ceil((n / Math.max(1, MAX_EXTRAS)) * 8) + 10);
      const sim = simulateFairBatchRotation({
        tiers: watchlistTiers(n),
        maxExtras: MAX_EXTRAS,
        ticks,
        pollIntervalMs: POLL_MS,
      });
      assert.equal(sim.eligibleCount, n);
      assert.equal(sim.neverIncluded.length, 0, `starved: ${sim.neverIncluded.join(",")}`);
      assert.ok(sim.maxBatchExtras <= MAX_EXTRAS);
      assert.ok(sim.maxBatchExtras <= EQUITY_LIVE_QUOTE_MAX_BATCH);
      // Opportunity interval bounded: worst gap should be O(ceil(n/maxExtras)) ticks.
      const bound = Math.ceil(n / Math.max(1, MAX_EXTRAS)) + 2;
      assert.ok(
        sim.maxGapTicks <= bound + 5,
        `maxGapTicks=${sim.maxGapTicks} expected ≤ ~${bound + 5} (hubs=${HUBS} maxExtras=${MAX_EXTRAS})`,
      );
    });
  }

  it("partial success: missing symbols stay preferred next tick", () => {
    const last = new Map<string, number>([
      ["A", 100],
      ["B", 100],
      // C never included
    ]);
    const batch = selectFairBatchExtras({
      tiers: [{ priority: 2, symbols: ["A", "B", "C", "D"] }],
      lastIncludedAtMs: last,
      nowMs: 200,
      maxExtras: 2,
      rotationEpoch: 0,
    });
    assert.ok(batch.includes("C"));
    assert.ok(batch.includes("D"));
  });

  it("changing priorities: demoted symbols still rotate later", () => {
    const sim = simulateFairBatchRotation({
      tiers: [
        { priority: 0, symbols: ["FOCUS"] },
        { priority: 1, symbols: Array.from({ length: 40 }, (_, i) => `P${i}`) },
        { priority: 2, symbols: Array.from({ length: 80 }, (_, i) => `W${i}`) },
      ],
      maxExtras: MAX_EXTRAS,
      ticks: 60,
      pollIntervalMs: POLL_MS,
    });
    assert.equal(sim.neverIncluded.length, 0);
    assert.ok((sim.inclusionCounts.FOCUS ?? 0) > 0);
  });
});
