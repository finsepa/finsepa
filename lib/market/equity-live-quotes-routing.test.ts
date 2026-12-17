import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { equityLiveQuoteBatchSymbols } from "@/lib/market/equity-live-quotes-batch";

describe("equityLiveQuoteBatchSymbols", () => {
  it("excludes Finsepa crypto-catalog tickers from equity tip batches", () => {
    const batch = equityLiveQuoteBatchSymbols([
      "AAPL",
      "BTC",
      "ETH",
      "SOL",
      "SPY",
      "GSPC.INDX",
      "CRYPTO:BTC",
    ]);
    assert.ok(batch.includes("AAPL"));
    assert.ok(batch.includes("SPY"));
    assert.ok(batch.includes("GSPC.INDX") || batch.some((s) => s.includes("GSPC")));
    assert.ok(!batch.includes("BTC"));
    assert.ok(!batch.includes("ETH"));
    assert.ok(!batch.includes("SOL"));
    assert.ok(!batch.includes("CRYPTO:BTC"));
  });

  it("prioritizes extras (portfolio/watchlist) ahead of allowlist fill under the 80 cap", () => {
    // Many unique extras should appear before default mega-cap allowlist fill.
    const extras = Array.from({ length: 70 }, (_, i) => `ZZZ${String(i).padStart(3, "0")}`);
    const batch = equityLiveQuoteBatchSymbols(extras);
    assert.ok(batch.length <= 80);
    // First extras after compact index hubs should still be present.
    assert.ok(batch.includes("ZZZ000"), "first extra must not be starved");
    assert.ok(batch.includes("ZZZ069"), "last of 70 extras must fit when hubs are few");
    // Cap still enforced — overflowing extras are truncated honestly.
    const overflow = Array.from({ length: 100 }, (_, i) => `WWW${String(i).padStart(3, "0")}`);
    const capped = equityLiveQuoteBatchSymbols(overflow);
    assert.equal(capped.length, 80);
    assert.ok(capped.includes("WWW000"));
    assert.ok(!capped.includes("WWW099"), "beyond-cap extras are excluded, not silently zeroed");
  });
});
