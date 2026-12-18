import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { usSessionWallClockUnix } from "@/lib/market/chart-timestamp-format";
import { pinCompletedSession1DOfficialClose } from "@/lib/market/stock-1d-official-close-shared";
import type { StockChartPoint } from "@/lib/market/stock-chart-types";

function pt(time: number, value: number, sessionDate: string): StockChartPoint {
  return { time, value, sessionDate, timeZone: "America/New_York" };
}

describe("pinCompletedSession1DOfficialClose", () => {
  const ymd = "2026-12-17";
  const closeSec = usSessionWallClockUnix(ymd, 16, 0);
  const afterClose = new Date((closeSec + 3600) * 1000);

  it("pins a near-close last bar to the official close at 16:00", () => {
    const session = [pt(closeSec - 3600, 320, ymd), pt(closeSec - 60, 326.76, ymd)];
    const out = pinCompletedSession1DOfficialClose(session, 328.73, afterClose);
    assert.equal(out.at(-1)?.value, 328.73);
    assert.equal(out.at(-1)?.time, closeSec);
    assert.equal(out.length, session.length + 1);
  });

  it("replaces an existing 16:00 bar instead of duplicating", () => {
    const session = [pt(closeSec - 60, 326.5, ymd), pt(closeSec, 326.76, ymd)];
    const out = pinCompletedSession1DOfficialClose(session, 328.73, afterClose);
    assert.equal(out.length, 2);
    assert.equal(out.at(-1)?.time, closeSec);
    assert.equal(out.at(-1)?.value, 328.73);
  });

  it("leaves mid-session sparse tails alone", () => {
    const session = [pt(closeSec - 3600, 320, ymd)]; // 15:00 — more than 15m from close
    const out = pinCompletedSession1DOfficialClose(session, 328.73, afterClose);
    assert.deepEqual(out, session);
  });

  it("does not overwrite during a still-open session", () => {
    const beforeClose = new Date((closeSec - 120) * 1000);
    const session = [pt(closeSec - 180, 326.76, ymd)];
    const out = pinCompletedSession1DOfficialClose(session, 328.73, beforeClose);
    assert.deepEqual(out, session);
  });

  it("ignores non-positive official closes", () => {
    const session = [pt(closeSec - 60, 326.76, ymd)];
    assert.deepEqual(pinCompletedSession1DOfficialClose(session, 0, afterClose), session);
  });
});
