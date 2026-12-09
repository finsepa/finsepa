import assert from "node:assert/strict";
import test from "node:test";

import { usSessionWallClockUnix } from "./chart-timestamp-format.ts";
import {
  buildStock1DMultiSessionPointsOrLastCompleted,
  forwardFillStock1DMultiSessionMinutes,
  stock1DMultiSessionAxisFromPre,
  stock1DMultiSessionAxisSlots,
  STOCK_1D_MULTI_SESSION_BAR_INTERVAL_SEC,
  STOCK_1D_MULTI_SESSION_PRE_START_HOUR,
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

test("pre-market with only prior-day bars falls back to completed session day", () => {
  // Tue Dec 2 2026 07:00 ET = pre-market; bars only from Mon Dec 1 RTH.
  const preNow = new Date("2026-12-02T12:00:00.000Z");
  const open = usSessionWallClockUnix(YMD, 9, 30, TZ);
  const mid = usSessionWallClockUnix(YMD, 12, 0, TZ);
  const close = usSessionWallClockUnix(YMD, 16, 0, TZ);
  const bars = [
    { time: open, value: 7300 },
    { time: mid, value: 7350 },
    { time: close, value: 7400 },
  ];
  const pts = buildStock1DMultiSessionPointsOrLastCompleted(bars, preNow);
  assert.ok(pts.length >= 2);
  assert.ok(pts.some((p) => p.sessionPhase === "regular"));
  assert.equal(pts.at(-1)?.value, 7400);
});

test("RTH uses 4a–8p axis (no overnight gutter)", () => {
  // Wed Dec 9 2026 09:44 ET = 14:44 UTC
  const rthNow = new Date("2026-12-09T14:44:00.000Z");
  assert.equal(stock1DMultiSessionAxisFromPre(rthNow), true);
  const slots = stock1DMultiSessionAxisSlots({ now: rthNow });
  assert.equal(slots[0]?.hour, STOCK_1D_MULTI_SESSION_PRE_START_HOUR);
  assert.ok(slots.every((s) => s.hour >= STOCK_1D_MULTI_SESSION_PRE_START_HOUR));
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
