import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { portfolioHoldingAssetHref } from "../crypto/crypto-picker-universe.ts";
import {
  portfolioHoldingRouteHref,
  portfolioHoldingRouteKey,
  portfolioHoldingRouteKind,
} from "./portfolio-holding-route-kind.ts";

describe("portfolio holding routing — explicit assetKind", () => {
  it("same-ticker BTC ETF routes to the stock page, the coin to crypto", () => {
    const etf = { symbol: "BTC", assetKind: "etf" };
    const coin = { symbol: "BTC", assetKind: "crypto" };
    assert.equal(portfolioHoldingRouteKind(etf), "stock");
    assert.equal(portfolioHoldingRouteHref(etf), "/stock/BTC");
    assert.equal(portfolioHoldingRouteHref(etf, { tab: "holdings" }), "/stock/BTC?tab=holdings");
    assert.equal(portfolioHoldingRouteKind(coin), "crypto");
    assert.equal(portfolioHoldingRouteKey(coin), "BTC");
    assert.equal(portfolioHoldingRouteHref(coin), portfolioHoldingAssetHref("BTC"));
  });

  it("rows without assetKind (private books) route exactly as before", () => {
    for (const symbol of ["BTC", "BTC-USD", "ETH", "AAPL", "IBIT"]) {
      assert.equal(portfolioHoldingRouteHref({ symbol }), portfolioHoldingAssetHref(symbol), symbol);
    }
    assert.equal(portfolioHoldingRouteKind({ symbol: "BTC" }), "crypto");
    assert.equal(portfolioHoldingRouteKind({ symbol: "AAPL" }), "stock");
  });
});
