import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  mergePortfolioQuoteSessionPrices,
  portfolioQuoteSessionIsFresh,
  portfolioSliceHasSessionMarks,
  readPortfolioQuoteSession,
  writePortfolioQuoteSession,
  type PortfolioQuoteSessionPayload,
} from "./portfolio-quote-session.ts";

describe("portfolioQuoteSessionIsFresh", () => {
  it("requires matching ledger and TTL", () => {
    const session: PortfolioQuoteSessionPayload = {
      ledger: "abc",
      at: 1_000,
      prices: { AAPL: 100 },
    };
    assert.equal(portfolioQuoteSessionIsFresh(session, "abc", 1_000 + 60_000, 180_000), true);
    assert.equal(portfolioQuoteSessionIsFresh(session, "abc", 1_000 + 200_000, 180_000), false);
    assert.equal(portfolioQuoteSessionIsFresh(session, "other", 1_000 + 60_000, 180_000), false);
    assert.equal(portfolioQuoteSessionIsFresh(null, "abc", 1_000, 180_000), false);
  });
});

describe("portfolioSliceHasSessionMarks", () => {
  it("requires every holding symbol", () => {
    const slice = { p1: [{ symbol: "AAPL" }, { symbol: "MSFT" }] };
    assert.equal(portfolioSliceHasSessionMarks(slice, { AAPL: 1, MSFT: 2 }), true);
    assert.equal(portfolioSliceHasSessionMarks(slice, { AAPL: 1 }), false);
    assert.equal(portfolioSliceHasSessionMarks({ p1: [] }, {}), true);
  });
});

describe("mergePortfolioQuoteSessionPrices", () => {
  it("updates hits, drops misses for quoted symbols, keeps others", () => {
    const prev = { AAPL: 100, GOOGL: 167.47, MSFT: 400 };
    const next = mergePortfolioQuoteSessionPrices(prev, ["AAPL", "GOOGL"], {
      AAPL: 190,
    });
    assert.deepEqual(next, { AAPL: 190, MSFT: 400 });
  });

  it("handles empty prev", () => {
    assert.deepEqual(mergePortfolioQuoteSessionPrices(null, ["AAPL"], { AAPL: 10 }), {
      AAPL: 10,
    });
  });
});

describe("quote session marks round-trip", () => {
  const AAPL_T = Math.floor(Date.parse("2026-12-14T15:00:00Z") / 1000);
  it("persists session-tagged marks, drops reference and price-mismatched marks", () => {
    const store = new Map<string, string>();
    const g = globalThis as { sessionStorage?: unknown };
    const prior = g.sessionStorage;
    g.sessionStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    };
    try {
      writePortfolioQuoteSession("k", {
        ledger: "L",
        at: 5,
        prices: { AAPL: 210, MSFT: 400, BTC: 60_000 },
        marks: {
          AAPL: { price: 210, kind: "regular_live", sessionYmd: "2026-12-14", asOfSec: AAPL_T },
          MSFT: { price: 400, kind: "reference", sessionYmd: null, asOfSec: null },
          BTC: { price: 59_000, kind: "crypto_live", sessionYmd: null, asOfSec: 1_000 },
        },
      });
      const read = readPortfolioQuoteSession("k");
      assert.deepEqual(read?.prices, { AAPL: 210, MSFT: 400, BTC: 60_000 });
      assert.deepEqual(read?.marks, {
        AAPL: { price: 210, kind: "regular_live", sessionYmd: "2026-12-14", asOfSec: AAPL_T },
      });
      store.set("old", JSON.stringify({ ledger: "L", at: 1, prices: { AAPL: 1 } }));
      assert.deepEqual(readPortfolioQuoteSession("old")?.marks, {});
    } finally {
      g.sessionStorage = prior;
    }
  });
});
