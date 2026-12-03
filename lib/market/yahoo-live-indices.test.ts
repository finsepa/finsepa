import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { YAHOO_LIVE_CARD_INDICES } from "@/lib/market/yahoo-live-top-stocks";
import {
  usesYahooLiveIndexSpot,
  yahooLiveIndexTickers,
} from "@/lib/market/yahoo-live-indices";

/** Screener / search top-10 — keep YAHOO_LIVE_CARD_INDICES in sync. */
const INDEX_TOP10_SYMBOLS = [
  "GSPC.INDX",
  "NDX.INDX",
  "DJI.INDX",
  "IWM.US",
  "VIX.INDX",
  "BUK100P.INDX",
  "GDAXI.INDX",
  "N225.INDX",
  "FCHI.INDX",
  "HSI.INDX",
] as const;

describe("yahoo live indices allowlist", () => {
  it("defaults to all 10 screener benchmarks", () => {
    const prev = process.env.YAHOO_LIVE_INDICES;
    const prevStocks = process.env.YAHOO_LIVE_STOCKS;
    delete process.env.YAHOO_LIVE_INDICES;
    delete process.env.YAHOO_LIVE_STOCKS;
    try {
      assert.deepEqual([...yahooLiveIndexTickers()], [...INDEX_TOP10_SYMBOLS]);
      assert.equal(YAHOO_LIVE_CARD_INDICES.length, 10);
      for (const sym of INDEX_TOP10_SYMBOLS) {
        assert.equal(usesYahooLiveIndexSpot(sym), true, sym);
      }
      assert.equal(usesYahooLiveIndexSpot("AAPL"), false);
    } finally {
      if (prev === undefined) delete process.env.YAHOO_LIVE_INDICES;
      else process.env.YAHOO_LIVE_INDICES = prev;
      if (prevStocks === undefined) delete process.env.YAHOO_LIVE_STOCKS;
      else process.env.YAHOO_LIVE_STOCKS = prevStocks;
    }
  });

  it("empty YAHOO_LIVE_INDICES disables index Yahoo spot", () => {
    const prev = process.env.YAHOO_LIVE_INDICES;
    const prevStocks = process.env.YAHOO_LIVE_STOCKS;
    process.env.YAHOO_LIVE_INDICES = "";
    delete process.env.YAHOO_LIVE_STOCKS;
    try {
      assert.deepEqual([...yahooLiveIndexTickers()], []);
      assert.equal(usesYahooLiveIndexSpot("GSPC.INDX"), false);
    } finally {
      if (prev === undefined) delete process.env.YAHOO_LIVE_INDICES;
      else process.env.YAHOO_LIVE_INDICES = prev;
      if (prevStocks === undefined) delete process.env.YAHOO_LIVE_STOCKS;
      else process.env.YAHOO_LIVE_STOCKS = prevStocks;
    }
  });
});
