/**
 * Phase 2.4.1 — controlled-clock full trading-cycle header presentation.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { presentUsEquitySessionHeader } from "@/lib/market/stock-session-header-presentation";

const PREV = 100;
const TODAY_CLOSE = 105;
const CLOSE_UNIX = 1_700_000_000; // arbitrary fixed close stamp

describe("presentUsEquitySessionHeader — approved product matrix", () => {
  it("after-hours: primary $105 (+5%), secondary $107 (+1.90%)", () => {
    const p = presentUsEquitySessionHeader({
      wallSession: "post",
      previousOfficialClose: PREV,
      latestOfficialClose: TODAY_CLOSE,
      regularLive: null,
      extended: { price: 107, timeSec: CLOSE_UNIX + 3600, session: "post" },
      officialCloseUnix: CLOSE_UNIX,
    });
    assert.equal(p.primaryPrice, 105);
    assert.equal(p.primaryChangeAbs, 5);
    assert.equal(p.primaryChangePct, 5);
    assert.equal(p.secondaryVisible, true);
    assert.equal(p.secondaryPrice, 107);
    assert.ok(Math.abs((p.secondaryChangePct ?? 0) - (2 / 105) * 100) < 1e-9);
    assert.equal(p.secondaryLabel, "After-hours");
    assert.equal(p.chartShowsCompletedRegular, true);
  });

  it("overnight: primary $105 (+5%), secondary $108 (+2.86%)", () => {
    const p = presentUsEquitySessionHeader({
      wallSession: "overnight",
      previousOfficialClose: PREV,
      latestOfficialClose: TODAY_CLOSE,
      regularLive: null,
      extended: { price: 108, timeSec: CLOSE_UNIX + 20_000, session: "overnight" },
      officialCloseUnix: CLOSE_UNIX,
    });
    assert.equal(p.primaryPrice, 105);
    assert.equal(p.primaryChangePct, 5);
    assert.equal(p.secondaryVisible, true);
    assert.equal(p.secondaryPrice, 108);
    assert.ok(Math.abs((p.secondaryChangePct ?? 0) - (3 / 105) * 100) < 1e-9);
    assert.equal(p.secondaryLabel, "Overnight");
  });

  it("next pre-market: primary $105 (+5%), secondary $106 (+0.95%)", () => {
    const p = presentUsEquitySessionHeader({
      wallSession: "pre",
      previousOfficialClose: PREV,
      latestOfficialClose: TODAY_CLOSE,
      regularLive: null,
      // 05:00 ET-ish stamp relative to close — use minutes in pre window via absolute sec
      // CLOSE_UNIX + small offset that isExtendedHoursQuoteTimeSec treats as post would fail pre;
      // use a synthetic pre stamp: build via known-good helper path — timeSec with pre day minutes.
      extended: {
        price: 106,
        // 2026-12-18 05:00 ET = 2026-12-18T10:00:00.000Z
        timeSec: Math.floor(new Date("2026-12-18T10:00:00.000Z").getTime() / 1000),
        session: "pre",
      },
      officialCloseUnix: CLOSE_UNIX,
    });
    assert.equal(p.primaryPrice, 105);
    assert.equal(p.secondaryVisible, true);
    assert.equal(p.secondaryPrice, 106);
    assert.ok(Math.abs((p.secondaryChangePct ?? 0) - (1 / 105) * 100) < 1e-9);
    assert.equal(p.secondaryLabel, "Pre-market");
  });

  it("next regular open: primary $109 (+3.81%), secondary hidden", () => {
    const p = presentUsEquitySessionHeader({
      wallSession: "regular",
      previousOfficialClose: TODAY_CLOSE,
      latestOfficialClose: null,
      regularLive: 109,
      extended: { price: 106, timeSec: CLOSE_UNIX + 100, session: "pre" },
      officialCloseUnix: CLOSE_UNIX,
    });
    assert.equal(p.primaryPrice, 109);
    assert.ok(Math.abs((p.primaryChangePct ?? 0) - (4 / 105) * 100) < 1e-9);
    assert.equal(p.secondaryVisible, false);
    assert.equal(p.chartShowsCompletedRegular, false);
  });

  it("RTH without live quote → loading, never prior close", () => {
    const p = presentUsEquitySessionHeader({
      wallSession: "regular",
      previousOfficialClose: PREV,
      latestOfficialClose: null,
      regularLive: null,
      extended: null,
      officialCloseUnix: CLOSE_UNIX,
    });
    assert.equal(p.primaryLoading, true);
    assert.equal(p.primaryPrice, null);
  });

  it("genuine EH trade at same price as close remains visible (0.00%)", () => {
    const p = presentUsEquitySessionHeader({
      wallSession: "post",
      previousOfficialClose: PREV,
      latestOfficialClose: TODAY_CLOSE,
      regularLive: null,
      extended: { price: TODAY_CLOSE, timeSec: CLOSE_UNIX + 1800, session: "post" },
      officialCloseUnix: CLOSE_UNIX,
    });
    assert.equal(p.secondaryVisible, true);
    assert.equal(p.secondaryPrice, 105);
    assert.equal(p.secondaryChangeAbs, 0);
    assert.equal(p.secondaryChangePct, 0);
  });

  it("frozen RTH close stamp is not a live overnight print", () => {
    const p = presentUsEquitySessionHeader({
      wallSession: "overnight",
      previousOfficialClose: PREV,
      latestOfficialClose: TODAY_CLOSE,
      regularLive: null,
      extended: { price: 108, timeSec: CLOSE_UNIX, session: "overnight" },
      officialCloseUnix: CLOSE_UNIX,
    });
    assert.equal(p.secondaryVisible, false);
  });

  it("missing overnight quote hides secondary", () => {
    const p = presentUsEquitySessionHeader({
      wallSession: "overnight",
      previousOfficialClose: PREV,
      latestOfficialClose: TODAY_CLOSE,
      regularLive: null,
      extended: null,
      officialCloseUnix: CLOSE_UNIX,
    });
    assert.equal(p.secondaryVisible, false);
    assert.equal(p.primaryPrice, 105);
  });
});
