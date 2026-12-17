import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  allowsEquityProviderRouting,
  equityProviderCacheSegment,
  resolveInstrumentIdentity,
} from "@/lib/market/instrument-identity";
import {
  tiingoSymbolForEquity,
  tiingoSymbolForEquityRoute,
} from "@/lib/market/tiingo-equity-symbol";

describe("resolveInstrumentIdentity", () => {
  it("classifies US stocks and ETFs as equity", () => {
    for (const sym of ["AAPL", "NVDA", "TSLA", "MSFT", "GLXY", "RACE", "SPOT", "NFLX", "SPY", "QQQ", "IBIT"]) {
      const id = resolveInstrumentIdentity(sym);
      assert.equal(id.assetClass, "equity", sym);
      assert.equal(id.resolution, "assumed_equity", sym);
      assert.equal(id.canonicalId, `equity:${sym}`);
      assert.equal(allowsEquityProviderRouting(sym), true, sym);
    }
  });

  it("classifies Finsepa crypto catalog bare tickers as crypto", () => {
    for (const sym of ["BTC", "ETH", "SOL", "XRP", "ADA", "DOGE", "AVAX", "LINK"]) {
      const id = resolveInstrumentIdentity(sym);
      assert.equal(id.assetClass, "crypto", sym);
      assert.equal(id.resolution, "crypto_catalog", sym);
      assert.equal(id.canonicalId, `crypto:${sym}`);
      assert.equal(allowsEquityProviderRouting(sym), false, sym);
    }
  });

  it("classifies crypto via suffix, pair, and watchlist prefix", () => {
    assert.equal(resolveInstrumentIdentity("BTC-USD.CC").assetClass, "crypto");
    assert.equal(resolveInstrumentIdentity("ETH-USDT").assetClass, "crypto");
    assert.equal(resolveInstrumentIdentity("CRYPTO:SOL").assetClass, "crypto");
    assert.equal(resolveInstrumentIdentity("crypto:ada").symbol, "ADA");
  });

  it("classifies cash indices", () => {
    assert.equal(resolveInstrumentIdentity("GSPC.INDX").assetClass, "index");
    assert.equal(resolveInstrumentIdentity("NDX.INDX").assetClass, "index");
    assert.equal(resolveInstrumentIdentity("DJI.INDX").assetClass, "index");
    assert.equal(resolveInstrumentIdentity("VIX.INDX").assetClass, "index");
    assert.equal(resolveInstrumentIdentity("^GSPC").assetClass, "index");
    assert.equal(resolveInstrumentIdentity("GSPC").assetClass, "index");
    assert.equal(resolveInstrumentIdentity("INDEX:GSPC.INDX").assetClass, "index");
    assert.equal(allowsEquityProviderRouting("GSPC.INDX"), false);
    assert.equal(allowsEquityProviderRouting("GSPC"), false);
  });

  it("classifies forex", () => {
    assert.equal(resolveInstrumentIdentity("EURUSD.FOREX").assetClass, "forex");
    assert.equal(resolveInstrumentIdentity("FOREX:EURUSD.FOREX").assetClass, "forex");
    assert.equal(allowsEquityProviderRouting("EURUSD.FOREX"), false);
  });

  it("honors explicit equity class for crypto-catalog collision", () => {
    const id = resolveInstrumentIdentity({ symbol: "BTC", assetClass: "equity" });
    assert.equal(id.assetClass, "equity");
    assert.equal(id.resolution, "explicit");
    assert.equal(id.canonicalId, "equity:BTC");
    assert.equal(allowsEquityProviderRouting("BTC", { assetClass: "equity" }), true);
    assert.equal(allowsEquityProviderRouting("BTC", { assetClass: "crypto" }), false);
  });

  it("honors explicit crypto class for the same ticker", () => {
    const id = resolveInstrumentIdentity({ symbol: "BTC", assetClass: "crypto" });
    assert.equal(id.assetClass, "crypto");
    assert.equal(id.canonicalId, "crypto:BTC");
  });

  it("isolates cache segments across asset classes", () => {
    assert.equal(equityProviderCacheSegment("BTC"), null);
    assert.equal(equityProviderCacheSegment("BTC", { assetClass: "equity" }), "equity:BTC");
    assert.equal(equityProviderCacheSegment("AAPL"), "equity:AAPL");
    assert.notEqual(
      equityProviderCacheSegment("BTC", { assetClass: "equity" }),
      resolveInstrumentIdentity("BTC").canonicalId,
    );
  });

  it("handles missing and malformed metadata", () => {
    assert.equal(resolveInstrumentIdentity("").resolution, "empty");
    assert.equal(resolveInstrumentIdentity("   ").resolution, "empty");
    assert.equal(allowsEquityProviderRouting(""), false);
    assert.equal(allowsEquityProviderRouting("!!!"), false);
    assert.equal(resolveInstrumentIdentity("!!!").resolution, "malformed");
  });

  it("treats .US suffix as explicit US equity listing", () => {
    const id = resolveInstrumentIdentity("AAPL.US");
    assert.equal(id.assetClass, "equity");
    assert.equal(id.resolution, "suffix");
    assert.equal(allowsEquityProviderRouting("AAPL.US"), true);
  });
});

describe("tiingoSymbolForEquity routing", () => {
  it("maps stocks and ETFs", () => {
    assert.equal(tiingoSymbolForEquity("AAPL"), "AAPL");
    assert.equal(tiingoSymbolForEquity("SPY"), "SPY");
    assert.equal(tiingoSymbolForEquity("IBIT"), "IBIT");
    assert.equal(tiingoSymbolForEquity("BRK.B"), "BRK-B");
    assert.equal(tiingoSymbolForEquity("AAPL.US"), "AAPL");
  });

  it("refuses crypto catalog, indices, forex without equity class", () => {
    for (const sym of ["BTC", "ETH", "SOL", "XRP", "ADA", "DOGE", "AVAX", "LINK"]) {
      assert.equal(tiingoSymbolForEquity(sym), null, sym);
    }
    assert.equal(tiingoSymbolForEquity("GSPC.INDX"), null);
    assert.equal(tiingoSymbolForEquity("GSPC"), null);
    assert.equal(tiingoSymbolForEquity("BTC-USD.CC"), null);
    assert.equal(tiingoSymbolForEquity("CRYPTO:BTC"), null);
    assert.equal(tiingoSymbolForEquity("EURUSD.FOREX"), null);
  });

  it("allows explicit equity collision mapping", () => {
    assert.equal(tiingoSymbolForEquity("BTC", { assetClass: "equity" }), "BTC");
    assert.equal(tiingoSymbolForEquityRoute("BTC"), "BTC");
    assert.equal(tiingoSymbolForEquity("ETH", { assetClass: "etf" }), "ETH");
  });
});
