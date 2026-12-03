import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { yahooSymbolForEquity, stripEodhdExchangeSuffix } from "@/lib/market/yahoo-equity-symbol";

describe("yahooSymbolForEquity", () => {
  it("maps stocks and ETFs to bare Yahoo tickers", () => {
    assert.equal(yahooSymbolForEquity("TSLA"), "TSLA");
    assert.equal(yahooSymbolForEquity("AAPL.US"), "AAPL");
    assert.equal(yahooSymbolForEquity("IWM.US"), "IWM");
    assert.equal(yahooSymbolForEquity("BRK-B"), "BRK-B");
  });

  it("maps US + international top-10 indices to caret Yahoo symbols", () => {
    assert.equal(yahooSymbolForEquity("GSPC.INDX"), "^GSPC");
    assert.equal(yahooSymbolForEquity("NDX.INDX"), "^NDX");
    assert.equal(yahooSymbolForEquity("DJI.INDX"), "^DJI");
    assert.equal(yahooSymbolForEquity("VIX.INDX"), "^VIX");
    assert.equal(yahooSymbolForEquity("BUK100P.INDX"), "^FTSE");
    assert.equal(yahooSymbolForEquity("GDAXI.INDX"), "^GDAXI");
    assert.equal(yahooSymbolForEquity("N225.INDX"), "^N225");
    assert.equal(yahooSymbolForEquity("FCHI.INDX"), "^FCHI");
    assert.equal(yahooSymbolForEquity("HSI.INDX"), "^HSI");
    assert.equal(yahooSymbolForEquity("^GSPC"), "^GSPC");
  });

  it("strips exchange suffixes", () => {
    assert.equal(stripEodhdExchangeSuffix("GSPC.INDX"), "GSPC");
    assert.equal(stripEodhdExchangeSuffix("TSLA"), "TSLA");
  });
});
