import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  priorSessionDayChangeFromCloseAndPrior,
  priorSessionDayChangeFromPerformance,
} from "./prior-session-day-change.ts";

describe("priorSessionDayChangeFromCloseAndPrior", () => {
  it("matches Yahoo/Delta cash-day move (META)", () => {
    const day = priorSessionDayChangeFromCloseAndPrior(646.3, 647.97);
    assert.ok(day);
    assert.equal(day!.closePrice, 646.3);
    assert.ok(Math.abs(day!.changeAbs - (646.3 - 647.97)) < 1e-9);
    assert.ok(Math.abs(day!.changePct - ((646.3 - 647.97) / 647.97) * 100) < 1e-9);
    assert.ok(day!.changePct < 0);
  });
});

describe("priorSessionDayChangeFromPerformance", () => {
  it("prefers explicit prior over stale d1 when close is cash close", () => {
    const day = priorSessionDayChangeFromPerformance(
      { ticker: "META", price: 646.3, d1: 2.29 },
      647.97,
    );
    assert.ok(day);
    assert.ok(day!.changePct < 0);
    assert.ok(Math.abs(day!.changePct - ((646.3 - 647.97) / 647.97) * 100) < 1e-9);
  });

  it("rejects rolled-forward prior (equals close) and uses d1", () => {
    const day = priorSessionDayChangeFromPerformance(
      { ticker: "META", price: 647.97, d1: 2.29 },
      647.97,
    );
    assert.ok(day);
    assert.equal(day!.closePrice, 647.97);
    assert.ok(Math.abs(day!.changePct - 2.29) < 1e-9);
  });

  it("returns null from close+prior when prior equals close", () => {
    assert.equal(priorSessionDayChangeFromCloseAndPrior(266, 266), null);
  });
});
