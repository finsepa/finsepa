import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

describe("chart prefetch Phase 2.6.2", () => {
  it("PriceChart no longer idle-prefetches all ranges", () => {
    const src = readFileSync(resolve("components/chart/PriceChart.tsx"), "utf8");
    assert.ok(!src.includes("PREFETCH_CHART_RANGES"));
    assert.ok(!src.includes("prefetchChartJsonWhenIdle"));
  });

  it("stock candle chart no longer idle-prefetches all ranges", () => {
    const src = readFileSync(resolve("components/chart/stock-candle-chart.tsx"), "utf8");
    assert.ok(!src.includes("STOCK_CANDLE_PREFETCH_RANGES"));
    assert.ok(!src.includes("prefetchChartJsonWhenIdle"));
  });

  it("crypto candle chart uses intent prefetch, not idle multi-interval", () => {
    const src = readFileSync(resolve("components/chart/crypto-candle-chart.tsx"), "utf8");
    assert.ok(!src.includes("prefetchChartJsonWhenIdle"));
    assert.ok(src.includes("prefetchChartJsonOnIntent"));
  });

  it("client cache exposes debounced intent helper", () => {
    const src = readFileSync(resolve("lib/chart/client-chart-json-cache.ts"), "utf8");
    assert.ok(src.includes("prefetchChartJsonOnIntent"));
    assert.ok(src.includes("INTENT_PREFETCH_DEBOUNCE_MS"));
  });
});
