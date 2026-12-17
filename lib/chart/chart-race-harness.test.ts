/**
 * Deterministic race harness — simulates out-of-order chart responses without network.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { applyChartPointsIfCurrent } from "@/lib/chart/chart-request-identity";
import type { StockChartPoint } from "@/lib/market/stock-chart-types";

describe("chart race harness", () => {
  it("AAPL → TSLA → AAPL: obsolete first AAPL cannot overwrite", () => {
    let gen = 0;
    let points: StockChartPoint[] = [];

    // Navigate AAPL
    const aapl1 = ++gen;
    const aaplPayload: StockChartPoint[] = [{ time: 1, value: 100 }];

    // Navigate TSLA before AAPL resolves
    const tsla = ++gen;
    const tslaPayload: StockChartPoint[] = [{ time: 1, value: 200 }];

    // TSLA completes
    {
      const applied = applyChartPointsIfCurrent({
        generation: tsla,
        currentGeneration: gen,
        prev: points,
        next: tslaPayload,
      });
      assert.ok(applied);
      points = applied;
    }
    assert.equal(points[0]!.value, 200);

    // Late AAPL completes — must not apply
    {
      const applied = applyChartPointsIfCurrent({
        generation: aapl1,
        currentGeneration: gen,
        prev: points,
        next: aaplPayload,
      });
      assert.equal(applied, null);
    }
    assert.equal(points[0]!.value, 200);

    // Navigate back to AAPL
    const aapl2 = ++gen;
    const aapl2Payload: StockChartPoint[] = [{ time: 1, value: 101 }];
    {
      const applied = applyChartPointsIfCurrent({
        generation: aapl2,
        currentGeneration: gen,
        prev: [],
        next: aapl2Payload,
      });
      assert.ok(applied);
      points = applied;
    }
    assert.equal(points[0]!.value, 101);
  });

  it("1D → 1Y → 1D: obsolete first 1D cannot overwrite", () => {
    let gen = 0;
    let points: StockChartPoint[] = [];

    const d1a = ++gen;
    const y1 = ++gen;
    const d1Late = d1a;

    const y1Applied = applyChartPointsIfCurrent({
      generation: y1,
      currentGeneration: gen,
      prev: [],
      next: [{ time: 10, value: 50 }],
    });
    assert.ok(y1Applied);
    points = y1Applied;

    const late = applyChartPointsIfCurrent({
      generation: d1Late,
      currentGeneration: gen,
      prev: points,
      next: [{ time: 1, value: 999 }],
    });
    assert.equal(late, null);
    assert.equal(points[0]!.value, 50);

    const d1b = ++gen;
    const fresh = applyChartPointsIfCurrent({
      generation: d1b,
      currentGeneration: gen,
      prev: [],
      next: [{ time: 2, value: 55 }],
    });
    assert.ok(fresh);
    assert.equal(fresh![0]!.value, 55);
  });
});
