import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import { loadUsCashIndexLive1D, usesUsCashIndexLive1D } from "@/lib/market/index-live-1d";

const saved = { indices: process.env.YAHOO_LIVE_INDICES, stocks: process.env.YAHOO_LIVE_STOCKS };

afterEach(() => {
  if (saved.indices === undefined) delete process.env.YAHOO_LIVE_INDICES;
  else process.env.YAHOO_LIVE_INDICES = saved.indices;
  if (saved.stocks === undefined) delete process.env.YAHOO_LIVE_STOCKS;
  else process.env.YAHOO_LIVE_STOCKS = saved.stocks;
});

describe("usesUsCashIndexLive1D", () => {
  it("defaults on for GSPC/NDX/DJI/VIX; never IWM proxy, non-US or stocks", () => {
    delete process.env.YAHOO_LIVE_INDICES;
    delete process.env.YAHOO_LIVE_STOCKS;
    for (const s of ["GSPC.INDX", "NDX.INDX", "DJI.INDX", "VIX.INDX"]) assert.equal(usesUsCashIndexLive1D(s), true, s);
    for (const s of ["IWM.US", "GDAXI.INDX", "HSI.INDX", "AAPL.US"]) assert.equal(usesUsCashIndexLive1D(s), false, s);
  });

  it("honors YAHOO_LIVE_INDICES (empty disables, list narrows)", () => {
    process.env.YAHOO_LIVE_INDICES = "";
    assert.equal(usesUsCashIndexLive1D("GSPC.INDX"), false);
    process.env.YAHOO_LIVE_INDICES = "NDX.INDX";
    assert.equal(usesUsCashIndexLive1D("NDX.INDX"), true);
    assert.equal(usesUsCashIndexLive1D("GSPC.INDX"), false);
  });
});

describe("loadUsCashIndexLive1D", () => {
  it("returns null outside RTH without touching providers", async () => {
    delete process.env.YAHOO_LIVE_INDICES;
    const satNoon = new Date("2026-12-19T17:00:00Z");
    const postClose = new Date("2026-12-21T21:30:00Z");
    assert.equal(await loadUsCashIndexLive1D("GSPC.INDX", satNoon), null);
    assert.equal(await loadUsCashIndexLive1D("GSPC.INDX", postClose), null);
  });

  it("returns null for disabled / ineligible symbols", async () => {
    process.env.YAHOO_LIVE_INDICES = "";
    assert.equal(await loadUsCashIndexLive1D("GSPC.INDX", new Date("2026-12-21T15:00:00Z")), null);
    delete process.env.YAHOO_LIVE_INDICES;
    assert.equal(await loadUsCashIndexLive1D("IWM.US", new Date("2026-12-21T15:00:00Z")), null);
  });
});
