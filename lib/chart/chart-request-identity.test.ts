import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  applyChartPointsIfCurrent,
  buildChartRequestIdentity,
  chartPointsMatchSessionYmd,
  chartRequestIdentitiesMatch,
  chartRequestIdentityKey,
  shouldAcceptLiveSpotForChartTail,
} from "@/lib/chart/chart-request-identity";
import type { StockChartPoint } from "@/lib/market/stock-chart-types";

describe("buildChartRequestIdentity", () => {
  it("isolates stock vs crypto canonical ids for the same ticker string", () => {
    const equity = buildChartRequestIdentity({
      kind: "stock",
      symbol: "BTC",
      range: "1D",
      series: "price",
    });
    const crypto = buildChartRequestIdentity({
      kind: "crypto",
      symbol: "BTC",
      range: "1D",
      series: "price",
    });
    assert.equal(equity.canonicalId, "equity:BTC");
    assert.equal(crypto.canonicalId, "crypto:BTC");
    assert.notEqual(chartRequestIdentityKey(equity), chartRequestIdentityKey(crypto));
  });

  it("includes range and series in the identity key", () => {
    const a = buildChartRequestIdentity({
      kind: "stock",
      symbol: "AAPL",
      range: "1D",
      series: "price",
      sessionYmd: "2026-12-17",
    });
    const b = buildChartRequestIdentity({
      kind: "stock",
      symbol: "AAPL",
      range: "1Y",
      series: "price",
    });
    assert.ok(chartRequestIdentitiesMatch(a, a, { requireSessionYmd: true }));
    assert.equal(chartRequestIdentitiesMatch(a, b), false);
  });
});

describe("applyChartPointsIfCurrent", () => {
  const pts: StockChartPoint[] = [{ time: 1, value: 10 }];

  it("applies when generation matches", () => {
    assert.deepEqual(
      applyChartPointsIfCurrent({
        generation: 3,
        currentGeneration: 3,
        prev: [],
        next: pts,
      }),
      pts,
    );
  });

  it("rejects obsolete generations (out-of-order A then B)", () => {
    assert.equal(
      applyChartPointsIfCurrent({
        generation: 1,
        currentGeneration: 2,
        prev: [],
        next: pts,
      }),
      null,
    );
  });

  it("does not keep previous points across empty next unless keepPrevOnEmpty", () => {
    assert.deepEqual(
      applyChartPointsIfCurrent({
        generation: 1,
        currentGeneration: 1,
        prev: pts,
        next: [],
        keepPrevOnEmpty: false,
      }),
      [],
    );
    assert.deepEqual(
      applyChartPointsIfCurrent({
        generation: 1,
        currentGeneration: 1,
        prev: pts,
        next: [],
        keepPrevOnEmpty: true,
      }),
      pts,
    );
  });

  it("same-symbol re-entry still drops obsolete generation", () => {
    // AAPL → TSLA → AAPL: first AAPL gen must not win.
    assert.equal(
      applyChartPointsIfCurrent({
        generation: 5,
        currentGeneration: 9,
        prev: [{ time: 1, value: 100 }],
        next: [{ time: 2, value: 200 }],
      }),
      null,
    );
  });
});

describe("chartPointsMatchSessionYmd", () => {
  it("rejects prior-session points during forming day", () => {
    const points: StockChartPoint[] = [
      { time: 1, value: 10, sessionDate: "2026-12-16" },
      { time: 2, value: 11, sessionDate: "2026-12-16" },
    ];
    assert.equal(
      chartPointsMatchSessionYmd(points, "2026-12-17", () => "2026-12-16"),
      false,
    );
    assert.equal(
      chartPointsMatchSessionYmd(points, "2026-12-16", () => "2026-12-16"),
      true,
    );
  });
});

describe("shouldAcceptLiveSpotForChartTail", () => {
  it("rejects clearly older quotes", () => {
    assert.equal(
      shouldAcceptLiveSpotForChartTail({ liveQuotedAtSec: 100, lastPointTimeSec: 200 }),
      false,
    );
    assert.equal(
      shouldAcceptLiveSpotForChartTail({ liveQuotedAtSec: 200, lastPointTimeSec: 200 }),
      true,
    );
    assert.equal(
      shouldAcceptLiveSpotForChartTail({ liveQuotedAtSec: null, lastPointTimeSec: 200 }),
      true,
    );
  });
});
