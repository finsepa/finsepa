import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  buildUsCashIndexLive1DPoints,
  INDEX_DELAYED_1D_MAX_LAG_SEC,
  INDEX_LIVE_1D_MAX_LAG_SEC,
  indexLive1DMaxLagSec,
  isUsCashIndexLive1DCandidate,
  overlayPerformanceWithLivePrice,
  priorCloseBeforeSession,
  usRegularSessionWindow,
} from "@/lib/market/index-live-1d-shared";
import { usEquityRegularCloseHourMinute } from "@/lib/market/us-equity-exchange-holidays";
import type { StockPerformance } from "@/lib/market/stock-performance-types";

/** Mon 2026-12-21 (EST, UTC-5). */
const et = (h: number, m: number, s = 0, ymd = "2026-12-21") =>
  Math.floor(Date.parse(`${ymd}T${String(h + 5).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}Z`) / 1000);
const at = (sec: number) => new Date(sec * 1000);

describe("isUsCashIndexLive1DCandidate", () => {
  it("covers US cash indices incl VIX; excludes IWM proxy, non-US and stocks", () => {
    for (const s of ["GSPC.INDX", "ndx.indx", "DJI.INDX", "VIX.INDX"]) assert.equal(isUsCashIndexLive1DCandidate(s), true, s);
    for (const s of ["IWM.US", "GDAXI.INDX", "N225.INDX", "BUK100P.INDX", "AAPL.US", "RUT.INDX", ""]) {
      assert.equal(isUsCashIndexLive1DCandidate(s), false, s);
    }
  });
});

describe("buildUsCashIndexLive1DPoints", () => {
  const now = at(et(10, 0, 20));

  it("keeps only today's RTH bars — no prior-day or pre-market points", () => {
    const bars = [
      { time: et(15, 59, 0, "2026-12-18"), value: 7300 },
      { time: et(3, 15), value: 7290 },
      { time: et(9, 29), value: 7295 },
      { time: et(9, 30), value: 7301 },
      { time: et(9, 31), value: 7305 },
      { time: et(10, 0), value: 7310 },
    ];
    const r = buildUsCashIndexLive1DPoints(bars, now);
    assert.equal(r.ok, true);
    if (!r.ok) return;
    assert.deepEqual(r.points.map((p) => p.time), [et(9, 30), et(9, 31), et(10, 0)]);
    assert.ok(r.points.every((p) => p.sessionDate === "2026-12-21"));
    assert.equal(r.sessionYmd, "2026-12-21");
  });

  it("returns a single real point right after the open", () => {
    const r = buildUsCashIndexLive1DPoints([{ time: et(9, 30), value: 7301 }], at(et(9, 30, 40)));
    assert.equal(r.ok, true);
    if (r.ok) assert.equal(r.points.length, 1);
  });

  it("dedups per minute (latest print wins, stamped at minute start) and does not fill gaps", () => {
    const bars = [
      { time: et(9, 58), value: 7306 },
      { time: et(10, 0), value: 7309 },
      { time: et(10, 0, 17), value: 7311 },
      { time: et(10, 0), value: 7309 },
    ];
    const r = buildUsCashIndexLive1DPoints(bars, now);
    assert.equal(r.ok, true);
    if (!r.ok) return;
    assert.deepEqual(
      r.points.map((p) => [p.time, p.value]),
      [
        [et(9, 58), 7306],
        [et(10, 0), 7311],
      ],
    );
    assert.equal(r.lastPrintSec, et(10, 0, 17));
    assert.equal(r.lastValue, 7311);
  });

  it("drops future, non-positive and non-finite bars", () => {
    const bars = [
      { time: et(9, 59), value: 7308 },
      { time: et(10, 5), value: 7400 },
      { time: et(9, 45), value: 0 },
      { time: et(9, 46), value: Number.NaN },
    ];
    const r = buildUsCashIndexLive1DPoints(bars, now);
    assert.equal(r.ok, true);
    if (r.ok) assert.deepEqual(r.points.map((p) => p.value), [7308]);
  });

  it("rejects delayed feeds (VIX-style ~15m lag)", () => {
    const bars = [
      { time: et(9, 30), value: 17.2 },
      { time: et(9, 45, 0), value: 17.1 },
    ];
    const r = buildUsCashIndexLive1DPoints(bars, now);
    assert.deepEqual(r, { ok: false, reason: "delayed" });
    const edge = buildUsCashIndexLive1DPoints([{ time: et(9, 57, 20), value: 1 }], now);
    assert.equal(edge.ok, true, `exactly ${INDEX_LIVE_1D_MAX_LAG_SEC}s is still live`);
    if (edge.ok) assert.equal(edge.delayed, false);
  });

  it("serves VIX's exchange-delayed prints up to their own time, flagged delayed", () => {
    const vixNow = at(et(12, 9, 43));
    const bars = [
      { time: et(3, 15), value: 17.73 },
      { time: et(9, 30), value: 17.5 },
      { time: et(11, 53), value: 17.71 },
      { time: et(11, 54, 31), value: 17.74 },
    ];
    const r = buildUsCashIndexLive1DPoints(bars, vixNow, indexLive1DMaxLagSec("VIX.INDX"));
    assert.equal(r.ok, true);
    if (!r.ok) return;
    assert.equal(r.delayed, true);
    assert.deepEqual(r.points.map((p) => p.time), [et(9, 30), et(11, 53), et(11, 54)], "RTH only, ends at the last print");
    assert.equal(r.lastPrintSec, et(11, 54, 31));
    assert.equal(r.lastValue, 17.74);
  });

  it("still rejects VIX beyond the delayed-feed limit and keeps 180s for the other indices", () => {
    assert.equal(indexLive1DMaxLagSec("GSPC.INDX"), INDEX_LIVE_1D_MAX_LAG_SEC);
    assert.equal(indexLive1DMaxLagSec("vix.indx"), INDEX_DELAYED_1D_MAX_LAG_SEC);
    const bars = [{ time: et(11, 0), value: 17.6 }];
    const late = at(et(11, 0) + INDEX_DELAYED_1D_MAX_LAG_SEC + 1);
    assert.deepEqual(buildUsCashIndexLive1DPoints(bars, late, indexLive1DMaxLagSec("VIX.INDX")), {
      ok: false,
      reason: "delayed",
    });
    assert.deepEqual(buildUsCashIndexLive1DPoints(bars, at(et(11, 15)), indexLive1DMaxLagSec("GSPC.INDX")), {
      ok: false,
      reason: "delayed",
    });
  });

  it("never paints a prior-day VIX series as today", () => {
    const r = buildUsCashIndexLive1DPoints(
      [{ time: et(16, 14, 0, "2026-12-18"), value: 17.39 }],
      at(et(9, 40)),
      indexLive1DMaxLagSec("VIX.INDX"),
    );
    assert.deepEqual(r, { ok: false, reason: "no_session_bars" });
  });

  it("is inactive outside RTH, on weekends and on holidays (completed-session path owns those)", () => {
    const bars = [{ time: et(15, 59), value: 7310 }];
    assert.deepEqual(buildUsCashIndexLive1DPoints(bars, at(et(16, 0, 5))), { ok: false, reason: "not_regular" });
    assert.deepEqual(buildUsCashIndexLive1DPoints(bars, at(et(9, 20))), { ok: false, reason: "not_regular" });
    assert.deepEqual(
      buildUsCashIndexLive1DPoints(bars, at(et(11, 0, 0, "2026-12-19"))),
      { ok: false, reason: "not_regular" },
    );
    assert.deepEqual(
      buildUsCashIndexLive1DPoints(bars, at(et(11, 0, 0, "2026-12-25"))),
      { ok: false, reason: "not_regular" },
    );
  });

  it("reports no_session_bars when Yahoo only has prior-day data", () => {
    const r = buildUsCashIndexLive1DPoints([{ time: et(15, 59, 0, "2026-12-18"), value: 7300 }], at(et(9, 30, 5)));
    assert.deepEqual(r, { ok: false, reason: "no_session_bars" });
  });

  it("caps the window at an early close", () => {
    const ymd = "2026-11-27";
    const { hour, minute } = usEquityRegularCloseHourMinute(ymd);
    assert.ok(hour < 16, "fixture must be an early-close day");
    const w = usRegularSessionWindow(at(et(15, 0, 0, ymd)));
    assert.equal(w.endSec, et(hour, minute, 0, ymd));
    assert.equal(w.openSec, et(9, 30, 0, ymd));
  });
});

describe("priorCloseBeforeSession", () => {
  it("uses the newest close strictly before the session, ignoring today's forming bar", () => {
    const closes = [
      { date: "2026-12-17", close: 7250 },
      { date: "2026-12-18", close: 7301.33 },
      { date: "2026-12-21", close: 7330 },
    ];
    assert.equal(priorCloseBeforeSession(closes, "2026-12-21"), 7301.33);
    assert.equal(priorCloseBeforeSession(closes.slice(0, 2), "2026-12-21"), 7301.33);
    assert.equal(priorCloseBeforeSession([], "2026-12-21"), null);
    assert.equal(priorCloseBeforeSession(undefined, "2026-12-21"), null);
  });
});

describe("overlayPerformanceWithLivePrice", () => {
  const perf = { ticker: "GSPC.INDX", price: 7301.33, d1: 0.4, d5: 1, m1: 2, ytd: 10 } as unknown as StockPerformance;

  it("sets price and d1 (percent) from the live print; keeps other horizons", () => {
    const out = overlayPerformanceWithLivePrice(perf, 7335.95, 7301.33);
    assert.equal(out.price, 7335.95);
    assert.ok(Math.abs((out.d1 ?? 0) - ((7335.95 - 7301.33) / 7301.33) * 100) < 1e-9);
    assert.equal(out.m1, 2);
    assert.equal(out.ytd, 10);
  });

  it("leaves performance untouched without a usable prior close", () => {
    assert.equal(overlayPerformanceWithLivePrice(perf, 7335.95, null), perf);
    assert.equal(overlayPerformanceWithLivePrice(perf, Number.NaN, 7301.33), perf);
  });
});
