import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  isExtendedHoursQuoteTimeSec,
  isLiveExtendedHoursPrint,
  midBidAskUsdFromQuotes,
  pickExtendedHoursCandidate,
  resolveExtendedHoursPrintFromQuoteFields,
} from "./stock-extended-hours-pick.ts";

/** Unix sec for a known America/New_York winter wall time (EST = UTC-5). */
function nyWallSec(ymd: string, hour: number, minute: number): number {
  const iso = `${ymd}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:00-05:00`;
  return Math.floor(new Date(iso).getTime() / 1000);
}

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

describe("isExtendedHoursQuoteTimeSec", () => {
  it("treats 16:00 ET as cash close, not after-hours", () => {
    assert.equal(isExtendedHoursQuoteTimeSec(nyWallSec("2026-12-11", 16, 0)), false);
  });

  it("treats 16:01 ET as after-hours", () => {
    assert.equal(isExtendedHoursQuoteTimeSec(nyWallSec("2026-12-11", 16, 1)), true);
  });

  it("treats pre-market 9:29 as extended and 9:30 as not", () => {
    assert.equal(isExtendedHoursQuoteTimeSec(nyWallSec("2026-12-11", 9, 29)), true);
    assert.equal(isExtendedHoursQuoteTimeSec(nyWallSec("2026-12-11", 9, 30)), false);
  });
});

describe("isLiveExtendedHoursPrint", () => {
  const close = nyWallSec("2026-12-11", 16, 0);

  it("accepts post print equal to close when stamp is after close", () => {
    assert.equal(
      isLiveExtendedHoursPrint({
        session: "post",
        timeSec: nyWallSec("2026-12-11", 16, 30),
        calendarCloseTs: close,
      }),
      true,
    );
  });

  it("rejects frozen close stamp as overnight", () => {
    assert.equal(
      isLiveExtendedHoursPrint({
        session: "overnight",
        timeSec: close,
        calendarCloseTs: close,
      }),
      false,
    );
  });

  it("accepts pre stamp in pre window", () => {
    assert.equal(
      isLiveExtendedHoursPrint({
        session: "pre",
        timeSec: nyWallSec("2026-12-14", 5, 0),
        calendarCloseTs: close,
      }),
      true,
    );
  });
});
