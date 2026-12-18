import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  clearInFlightCoalesceForTests,
  coalesceInFlight,
  publicMarketCoalesceKey,
} from "@/lib/market/in-flight-coalesce";

describe("coalesceInFlight", () => {
  it("joins concurrent callers on the same key", async () => {
    clearInFlightCoalesceForTests();
    let runs = 0;
    const factory = async () => {
      runs += 1;
      await new Promise((r) => setTimeout(r, 20));
      return { n: runs };
    };
    const [a, b, c] = await Promise.all([
      coalesceInFlight("k1", factory),
      coalesceInFlight("k1", factory),
      coalesceInFlight("k1", factory),
    ]);
    assert.equal(runs, 1);
    assert.deepEqual(a, b);
    assert.deepEqual(b, c);
  });

  it("does not share across different keys", async () => {
    clearInFlightCoalesceForTests();
    let runs = 0;
    const factory = async () => {
      runs += 1;
      return runs;
    };
    const [a, b] = await Promise.all([
      coalesceInFlight("a", factory),
      coalesceInFlight("b", factory),
    ]);
    assert.equal(runs, 2);
    assert.notEqual(a, b);
  });

  it("one waiter rejecting factory still settles shared promise once", async () => {
    clearInFlightCoalesceForTests();
    let runs = 0;
    const p = coalesceInFlight("err", async () => {
      runs += 1;
      throw new Error("boom");
    });
    await assert.rejects(p, /boom/);
    assert.equal(runs, 1);
    // After settle, a new call may run again.
    await assert.rejects(
      coalesceInFlight("err", async () => {
        runs += 1;
        throw new Error("boom2");
      }),
      /boom2/,
    );
    assert.equal(runs, 2);
  });
});

describe("publicMarketCoalesceKey", () => {
  it("includes identity parts", () => {
    const k = publicMarketCoalesceKey({
      kind: "tip",
      instrument: "AAPL",
      assetClass: "equity",
      provider: "tiingo",
      currency: "USD",
      channel: "regular_live",
      session: "regular",
      tradingDate: "2026-03-18",
      params: "batch",
    });
    assert.match(k, /AAPL/);
    assert.match(k, /tiingo/);
    assert.match(k, /regular_live/);
  });
});
