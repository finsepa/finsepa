import assert from "node:assert/strict";
import { describe, it, beforeEach } from "node:test";

/**
 * Store merge helpers are client-module side-effect heavy; test acceptance merge
 * through the exported ingest path by mocking minimal browser globals.
 */

describe("equity live quote store merge (acceptance)", () => {
  beforeEach(() => {
    (globalThis as { window?: unknown }).window = globalThis;
    (globalThis as { document?: { hidden: boolean; addEventListener: () => void; removeEventListener: () => void } }).document = {
      hidden: false,
      addEventListener() {},
      removeEventListener() {},
    };
  });

  it("ingest keeps newer quote and rejects older", async () => {
    const mod = await import("@/lib/market/use-equity-live-quotes");
    mod.clearEquityLiveQuotesStoreForTests();
    const a = mod.ingestEquityLiveQuote({
      symbol: "AAPL",
      assetClass: "equity",
      channel: "regular_live",
      price: 100,
      previousClose: 99,
      source: "tiingo",
      quotedAtSec: 1_000,
    });
    assert.ok(a);
    assert.equal(a!.price, 100);

    const older = mod.ingestEquityLiveQuote({
      symbol: "AAPL",
      assetClass: "equity",
      channel: "regular_live",
      price: 90,
      previousClose: 99,
      source: "tiingo",
      quotedAtSec: 900,
    });
    assert.equal(older, null);
    assert.equal(mod.getAcceptedEquityLiveQuote("AAPL")?.price, 100);

    const newer = mod.ingestEquityLiveQuote({
      symbol: "AAPL",
      assetClass: "equity",
      channel: "regular_live",
      price: 101,
      previousClose: 99,
      source: "tiingo",
      quotedAtSec: 1_100,
    });
    assert.equal(newer?.price, 101);
    assert.equal(mod.getAcceptedEquityLiveQuote("AAPL")?.price, 101);
  });

  it("keeps regular_live and after_hours channels separate", async () => {
    const mod = await import("@/lib/market/use-equity-live-quotes");
    mod.clearEquityLiveQuotesStoreForTests();
    mod.ingestEquityLiveQuote({
      symbol: "AAPL",
      assetClass: "equity",
      channel: "regular_live",
      price: 100,
      source: "tiingo",
      quotedAtSec: 1_000,
    });
    mod.ingestEquityLiveQuote({
      symbol: "AAPL",
      assetClass: "equity",
      channel: "after_hours",
      price: 102,
      source: "yahoo",
      quotedAtSec: 2_000,
    });
    assert.equal(mod.getAcceptedEquityLiveQuote("AAPL", "regular_live")?.price, 100);
    assert.equal(mod.getAcceptedEquityLiveQuote("AAPL", "after_hours")?.price, 102);
  });
});
