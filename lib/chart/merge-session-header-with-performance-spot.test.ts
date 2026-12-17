/**
 * Phase 2.4.1 — RTH must not paint EOD prior close as live when spot is missing.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { ChartDisplayState } from "@/components/chart/PriceChart";
import { mergeSessionHeaderWithPerformanceSpot } from "@/lib/chart/merge-session-header-with-performance-spot";
import type { StockPerformance } from "@/lib/market/stock-performance-types";

const EMPTY: ChartDisplayState = {
  loading: false,
  empty: false,
  displayPrice: null,
  displayChangeAbs: null,
  displayChangePct: null,
  selectionChangeAbs: null,
  selectionChangePct: null,
  isHovering: false,
  selectionActive: false,
  periodLabelOverride: null,
  priceTimestampLabel: null,
  scrubPeriodLabel: null,
  sessionPhaseLabel: null,
};

const PERF: StockPerformance = {
  ticker: "SPY",
  price: 696.15,
  d1: 0,
  d5: null,
  d7: null,
  m1: null,
  m6: null,
  ytd: null,
  y1: null,
  y5: null,
  y10: null,
  all: null,
  annualReturns: [],
};

/** Thursday 2026-12-17 12:00 ET (RTH). */
function rthNow(): Date {
  return new Date("2026-12-17T17:00:00.000Z");
}

/** Thursday 2026-12-17 17:00 ET (post). */
function postNow(): Date {
  return new Date("2026-12-17T22:00:00.000Z");
}

describe("mergeSessionHeaderWithPerformanceSpot — RTH first paint", () => {
  it("does not use EOD performance.price as live tip when spot is null", () => {
    const out = mergeSessionHeaderWithPerformanceSpot(
      EMPTY,
      PERF,
      "price",
      null,
      rthNow(),
      696.15,
    );
    assert.equal(out.loading, true);
    assert.equal(out.displayPrice, null);
  });

  it("uses live spot when present during RTH", () => {
    const out = mergeSessionHeaderWithPerformanceSpot(
      EMPTY,
      PERF,
      "price",
      715.08,
      rthNow(),
      696.15,
    );
    assert.equal(out.loading, false);
    assert.equal(out.displayPrice, 715.08);
    assert.ok(out.displayChangeAbs != null && out.displayChangeAbs > 0);
  });

  it("outside RTH still shows official close from performance", () => {
    const out = mergeSessionHeaderWithPerformanceSpot(
      EMPTY,
      { ...PERF, d1: 1.5 },
      "price",
      null,
      postNow(),
      680,
    );
    assert.equal(out.loading, false);
    assert.equal(out.displayPrice, 696.15);
  });

  it("rejects chart base that equals EOD prior close during RTH without live spot", () => {
    const base = { ...EMPTY, displayPrice: 696.15 };
    const out = mergeSessionHeaderWithPerformanceSpot(
      base,
      PERF,
      "price",
      null,
      rthNow(),
      696.15,
    );
    assert.equal(out.loading, true);
    assert.equal(out.displayPrice, null);
  });
});
