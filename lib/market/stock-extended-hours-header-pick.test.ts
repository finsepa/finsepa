import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  midBidAskUsdFromQuotes,
  pickExtendedHoursCandidate,
  resolveExtendedHoursPrintFromQuoteFields,
} from "./stock-extended-hours-pick.ts";

describe("midBidAskUsdFromQuotes", () => {
  it("rejects placeholder overnight books (wide bid/ask)", () => {
    assert.equal(
      midBidAskUsdFromQuotes({
        bidPrice: 200,
        askPrice: 264.95,
        lastTradePrice: 261.5,
        ethPrice: 261.5,
      }),
      null,
    );
  });
});

describe("resolveExtendedHoursPrintFromQuoteFields", () => {
  it("uses eth/last trade overnight when bid/ask mid is junk", () => {
    const best = resolveExtendedHoursPrintFromQuoteFields({
      ethPrice: 261.5,
      ethTimeSec: 1_000_100,
      lastTradePrice: 261.5,
      lastTradeTimeSec: 1_000_100,
      bidPrice: 200,
      askPrice: 264.95,
      quoteTimeSec: 1_000_200,
      wall: "closed",
    });
    assert.equal(best?.price, 261.5);
    assert.equal(best?.kind, "trade");
  });
});

describe("pickExtendedHoursCandidate", () => {
  it("overnight prefers last trade over a fresher diverging bid/ask mid", () => {
    const best = pickExtendedHoursCandidate(
      [
        { price: 232.48, timeSec: 1_000_200, kind: "quote" },
        { price: 261.5, timeSec: 1_000_100, kind: "trade" },
      ],
      "closed",
    );
    assert.equal(best?.price, 261.5);
    assert.equal(best?.kind, "trade");
  });

  it("live post keeps a tight mid when it agrees with the last trade", () => {
    const best = pickExtendedHoursCandidate(
      [
        { price: 261.55, timeSec: 1_000_200, kind: "quote" },
        { price: 261.5, timeSec: 1_000_100, kind: "trade" },
      ],
      "post",
    );
    assert.equal(best?.price, 261.55);
    assert.equal(best?.kind, "quote");
  });

  it("live post prefers trade when mid diverges >1%", () => {
    const best = pickExtendedHoursCandidate(
      [
        { price: 232.48, timeSec: 1_000_200, kind: "quote" },
        { price: 261.5, timeSec: 1_000_100, kind: "trade" },
      ],
      "post",
    );
    assert.equal(best?.price, 261.5);
    assert.equal(best?.kind, "trade");
  });

  it("falls back to quote when no trade exists", () => {
    const best = pickExtendedHoursCandidate(
      [{ price: 100.5, timeSec: 1_000_200, kind: "quote" }],
      "closed",
    );
    assert.equal(best?.price, 100.5);
  });
});
