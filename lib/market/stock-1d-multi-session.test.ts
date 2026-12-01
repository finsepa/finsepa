import assert from "node:assert/strict";
import test from "node:test";

import { usSessionWallClockUnix } from "./chart-timestamp-format.ts";
import {
  forwardFillStock1DMultiSessionMinutes,
  STOCK_1D_MULTI_SESSION_BAR_INTERVAL_SEC,
} from "./stock-1d-multi-session.ts";
import type { StockChartPoint } from "./stock-chart-types.ts";

const YMD = "2026-12-01";
const TZ = "America/New_York";

test("forward-fills empty minutes with last price (flat step, hoverable)", () => {
  const t0 = usSessionWallClockUnix(YMD, 7, 0, TZ);
  const t1 = usSessionWallClockUnix(YMD, 7, 5, TZ);
  const a: StockChartPoint = {
    time: t0,
    value: 12.5,
    sessionDate: YMD,
    timeZone: TZ,
    sessionPhase: "pre",
  };
  const b: StockChartPoint = {
    time: t1,
    value: 12.9,
    sessionDate: YMD,
    timeZone: TZ,
    sessionPhase: "pre",
  };
  const filled = forwardFillStock1DMultiSessionMinutes([a, b], { allowOvernight: false });
  assert.equal(filled.length, 6);
  assert.ok(filled.slice(0, 5).every((p) => p.value === 12.5));
  assert.equal(filled[5]!.value, 12.9);
  for (let i = 1; i < filled.length; i += 1) {
    assert.equal(filled[i]!.time - filled[i - 1]!.time, STOCK_1D_MULTI_SESSION_BAR_INTERVAL_SEC);
  }
  assert.ok(filled.every((p) => p.sessionPhase === "pre"));
});

test("extends last print through throughSec for trailing quiet minutes", () => {
  const t0 = usSessionWallClockUnix(YMD, 7, 0, TZ);
  const through = usSessionWallClockUnix(YMD, 7, 3, TZ);
  const a: StockChartPoint = {
    time: t0,
    value: 10,
    sessionDate: YMD,
    timeZone: TZ,
    sessionPhase: "pre",
  };
  const filled = forwardFillStock1DMultiSessionMinutes([a], {
    throughSec: through,
    allowOvernight: false,
  });
  assert.equal(filled.length, 4);
  assert.ok(filled.every((p) => p.value === 10 && p.sessionPhase === "pre"));
});
