import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { shouldApplyChartResize } from "@/lib/chart/chart-resize-recovery";

describe("chart resize recovery contract", () => {
  it("skips zero-width and zero-height frames", () => {
    assert.equal(shouldApplyChartResize(0, 220), false);
    assert.equal(shouldApplyChartResize(390, 0), false);
    assert.equal(shouldApplyChartResize(0, 0), false);
  });

  it("applies when both dimensions are positive", () => {
    assert.equal(shouldApplyChartResize(390, 220), true);
    assert.equal(shouldApplyChartResize(1440, 280), true);
  });
});
