import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  acceptLiveQuote,
  equityDailyChangeAbs,
  equityDailyChangePct,
  liveQuoteChannelForUsEquitySession,
  shouldAcceptLiveQuote,
  type AcceptedLiveQuote,
} from "@/lib/market/live-quote-acceptance";

function base(partial: Partial<AcceptedLiveQuote> & Pick<AcceptedLiveQuote, "price">): AcceptedLiveQuote {
  return {
    canonicalId: "equity:AAPL",
    symbol: "AAPL",
    assetClass: "equity",
    channel: "regular_live",
    previousClose: 100,
    previousCloseDate: null,
    source: "tiingo",
    stale: false,
    quotedAtSec: 1_700_000_000,
    currency: "USD",
    ingestedAtMs: 1,
    ...partial,
  };
}

describe("acceptLiveQuote", () => {
  it("rejects invalid / zero prices", () => {
    const r = acceptLiveQuote(null, {
      symbol: "AAPL",
      channel: "regular_live",
      price: 0,
      source: "tiingo",
    });
    assert.equal(r.ok, false);
  });

  it("rejects bare crypto catalog without equity class", () => {
    const r = acceptLiveQuote(null, {
      symbol: "BTC",
      channel: "regular_live",
      price: 20,
      source: "tiingo",
    });
    assert.equal(r.ok, false);
  });

  it("allows explicit equity collision for crypto-catalog ticker", () => {
    const r = acceptLiveQuote(null, {
      symbol: "BTC",
      assetClass: "equity",
      channel: "regular_live",
      price: 20,
      source: "tiingo",
      quotedAtSec: 10,
    });
    assert.equal(r.ok, true);
    if (r.ok) assert.equal(r.quote.canonicalId, "equity:BTC");
  });

  it("rejects older event timestamps", () => {
    const existing = base({ quotedAtSec: 100, price: 200 });
    const r = shouldAcceptLiveQuote(
      existing,
      base({ quotedAtSec: 90, price: 199 }),
    );
    assert.equal(r.ok, false);
    if (!r.ok) assert.equal(r.reason, "older_event_ts");
  });

  it("accepts newer event timestamps", () => {
    const existing = base({ quotedAtSec: 100, price: 200 });
    const r = shouldAcceptLiveQuote(
      existing,
      base({ quotedAtSec: 101, price: 201 }),
    );
    assert.equal(r.ok, true);
    if (r.ok) assert.equal(r.quote.price, 201);
  });

  it("equal timestamps prefer non-stale", () => {
    const existing = base({ quotedAtSec: 100, price: 200, stale: true });
    const r = shouldAcceptLiveQuote(
      existing,
      base({ quotedAtSec: 100, price: 201, stale: false }),
    );
    assert.equal(r.ok, true);
  });

  it("untimed cannot overwrite timed", () => {
    const existing = base({ quotedAtSec: 100, price: 200 });
    const r = shouldAcceptLiveQuote(
      existing,
      base({ quotedAtSec: null, price: 199 }),
    );
    assert.equal(r.ok, false);
  });

  it("does not merge across channels", () => {
    const existing = base({ channel: "regular_live", quotedAtSec: 100 });
    const r = shouldAcceptLiveQuote(
      existing,
      base({ channel: "after_hours", quotedAtSec: 200, price: 205 }),
    );
    assert.equal(r.ok, false);
    if (!r.ok) assert.equal(r.reason, "channel_mismatch");
  });

  it("rejects currency mismatch", () => {
    const existing = base({ currency: "USD", quotedAtSec: 100 });
    const r = shouldAcceptLiveQuote(
      existing,
      base({ currency: "EUR", quotedAtSec: 200, price: 205 }),
    );
    assert.equal(r.ok, false);
  });
});

describe("equityDailyChange", () => {
  it("matches Current - PreviousClose definitions", () => {
    assert.equal(equityDailyChangeAbs(110, 100), 10);
    assert.equal(equityDailyChangePct(110, 100), 10);
    assert.equal(equityDailyChangeAbs(0, 100), null);
    assert.equal(equityDailyChangePct(110, null), null);
  });

  it("Phase 2.4 official-close matrix (AH / overnight / next pre / next RTH)", () => {
    const prevClose = 100;
    const todayClose = 105;
    const ah = 107;
    const overnight = 108;
    const nextPre = 106;
    const nextRth = 109;

    // After-hours / overnight / next pre: primary vs prevClose; secondary vs todayClose.
    assert.equal(equityDailyChangeAbs(todayClose, prevClose), 5);
    assert.equal(equityDailyChangePct(todayClose, prevClose), 5);
    assert.equal(equityDailyChangeAbs(ah, todayClose), 2);
    assert.ok(Math.abs((equityDailyChangePct(ah, todayClose) ?? 0) - (2 / 105) * 100) < 1e-9);
    assert.equal(equityDailyChangeAbs(overnight, todayClose), 3);
    assert.equal(equityDailyChangeAbs(nextPre, todayClose), 1);

    // Next regular: primary vs todayClose (now previous official); secondary hidden.
    assert.equal(equityDailyChangeAbs(nextRth, todayClose), 4);
    assert.ok(Math.abs((equityDailyChangePct(nextRth, todayClose) ?? 0) - (4 / 105) * 100) < 1e-9);
  });
});

describe("liveQuoteChannelForUsEquitySession", () => {
  it("maps extended sessions and hides RTH/closed", () => {
    assert.equal(liveQuoteChannelForUsEquitySession("pre"), "pre_market");
    assert.equal(liveQuoteChannelForUsEquitySession("post"), "after_hours");
    assert.equal(liveQuoteChannelForUsEquitySession("overnight"), "overnight");
    assert.equal(liveQuoteChannelForUsEquitySession("regular"), null);
    assert.equal(liveQuoteChannelForUsEquitySession("closed"), null);
  });
});
