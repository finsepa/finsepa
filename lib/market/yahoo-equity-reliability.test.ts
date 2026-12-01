import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  equityLiveChangePct,
  equityLiveQuotesFromPayload,
  equityLiveQuotesToPayload,
} from "@/lib/market/equity-live-quotes-shared";
import { yahooSymbolForEquity } from "@/lib/market/yahoo-equity-symbol";

/** Mirror of `isStockLiveChartTipSource` — keep in sync (avoid importing server-only chart-data). */
function isLiveTipSource(source: string | null | undefined, opts?: { stale?: boolean | null }): boolean {
  if (opts?.stale) return false;
  return source === "ws" || source === "massive" || source === "yahoo" || source === "tiingo";
}

describe("yahoo reliability correctness helpers", () => {
  it("maps EODHD index symbols for Yahoo candles/tips", () => {
    assert.equal(yahooSymbolForEquity("GSPC.INDX"), "^GSPC");
    assert.equal(yahooSymbolForEquity("AAPL.US"), "AAPL");
    assert.equal(yahooSymbolForEquity("IWM.US"), "IWM");
  });

  it("round-trips stale + quotedAtSec on tip batch payload", () => {
    const payload = equityLiveQuotesToPayload(
      {
        AAPL: {
          price: 190,
          previousClose: 188,
          source: "yahoo",
          stale: true,
          quotedAtSec: 1_700_000_000,
        },
      },
      1_700_000_010,
    );
    const back = equityLiveQuotesFromPayload(payload);
    assert.equal(back.AAPL?.stale, true);
    assert.equal(back.AAPL?.quotedAtSec, 1_700_000_000);
    assert.equal(back.AAPL?.source, "yahoo");
  });

  it("does not treat stale Yahoo as a live tip source", () => {
    assert.equal(isLiveTipSource("yahoo"), true);
    assert.equal(isLiveTipSource("yahoo", { stale: true }), false);
    assert.equal(isLiveTipSource("ws", { stale: false }), true);
    assert.equal(isLiveTipSource("tiingo"), true);
    assert.equal(isLiveTipSource("tiingo", { stale: true }), false);
  });

  it("round-trips Tiingo tip batch payload with previousClose", () => {
    const payload = equityLiveQuotesToPayload(
      {
        AAPL: {
          price: 190.5,
          previousClose: 189,
          source: "tiingo",
          stale: false,
          quotedAtSec: 1_700_000_222,
        },
      },
      1_700_000_230,
    );
    const back = equityLiveQuotesFromPayload(payload);
    assert.equal(back.AAPL?.source, "tiingo");
    assert.equal(back.AAPL?.previousClose, 189);
    assert.equal(back.AAPL?.quotedAtSec, 1_700_000_222);
    assert.equal(equityLiveChangePct(190.5, 189) != null, true);
  });

  it("preserves original quotedAtSec when stale tips round-trip", () => {
    const quotedAtSec = 1_699_999_111;
    const payload = equityLiveQuotesToPayload(
      {
        SPY: {
          price: 500,
          previousClose: 499,
          source: "yahoo",
          stale: true,
          quotedAtSec,
        },
      },
      Math.floor(Date.now() / 1000),
    );
    assert.equal(payload.quotes.SPY?.t, quotedAtSec);
    assert.equal(equityLiveQuotesFromPayload(payload).SPY?.quotedAtSec, quotedAtSec);
  });
});
