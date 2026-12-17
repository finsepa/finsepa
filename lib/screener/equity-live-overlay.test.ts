import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { EquityLiveQuote } from "@/lib/market/equity-live-quotes-shared";
import { overlayEquityScreenerRows } from "@/lib/screener/equity-live-overlay";
import type { ScreenerTableRow } from "@/lib/screener/screener-static";

function row(partial: Partial<ScreenerTableRow> & Pick<ScreenerTableRow, "ticker">): ScreenerTableRow {
  return {
    id: 1,
    name: partial.ticker,
    logoUrl: "",
    price: 100,
    change1D: 1.5,
    change1M: null,
    changeYTD: null,
    marketCap: "-",
    pe: "-",
    trend: [],
    ...partial,
  };
}

function quote(partial: Partial<EquityLiveQuote> & Pick<EquityLiveQuote, "price">): EquityLiveQuote {
  return {
    previousClose: 100,
    source: "tiingo",
    stale: false,
    quotedAtSec: 1,
    ...partial,
  };
}

describe("overlayEquityScreenerRows", () => {
  it("during pre: price = close, ext % from tip, keeps snapshot 1D %", () => {
    // Wed Dec 17 2026 05:30 ET = 10:30 UTC
    const pre = new Date("2026-12-17T10:30:00.000Z");
    const rows = overlayEquityScreenerRows(
      [row({ ticker: "GOOGL", price: 266, change1D: 1.28 })],
      { GOOGL: quote({ price: 272.25, previousClose: 266 }) },
      pre,
    );
    assert.equal(rows[0]!.price, 266);
    assert.equal(rows[0]!.change1D, 1.28);
    assert.equal(rows[0]!.extSession, "pre");
    assert.ok(rows[0]!.extChangePct != null);
    assert.ok(Math.abs(rows[0]!.extChangePct! - ((272.25 - 266) / 266) * 100) < 1e-9);
  });

  it("during pre: tip equals close → sun + 0.00%", () => {
    const pre = new Date("2026-12-17T10:30:00.000Z");
    const rows = overlayEquityScreenerRows(
      [row({ ticker: "AAPL", price: 200, change1D: 0.5 })],
      { AAPL: quote({ price: 200, previousClose: 200 }) },
      pre,
    );
    assert.equal(rows[0]!.price, 200);
    assert.equal(rows[0]!.extSession, "pre");
    assert.equal(rows[0]!.extChangePct, 0);
  });

  it("during pre: missing tip → sun + 0.00%", () => {
    const pre = new Date("2026-12-17T10:30:00.000Z");
    const rows = overlayEquityScreenerRows(
      [row({ ticker: "ANT", price: 129.22, change1D: 4.88 })],
      {},
      pre,
    );
    assert.equal(rows[0]!.price, 129.22);
    assert.equal(rows[0]!.extSession, "pre");
    assert.equal(rows[0]!.extChangePct, 0);
  });

  it("null quotes (SSR) does not invent sun/moon", () => {
    const pre = new Date("2026-12-17T10:30:00.000Z");
    const rows = overlayEquityScreenerRows(
      [row({ ticker: "ANT", price: 129.22, change1D: 4.88, extSession: "pre", extChangePct: 1 })],
      null,
      pre,
    );
    assert.equal(rows[0]!.extSession, null);
    assert.equal(rows[0]!.extChangePct, null);
  });

  it("during RTH: overlays live tip and clears ext fields", () => {
    // Wed Dec 17 2026 10:00 ET = 15:00 UTC
    const rth = new Date("2026-12-17T15:00:00.000Z");
    const rows = overlayEquityScreenerRows(
      [row({ ticker: "MSFT", price: 400, change1D: 0.2, extSession: "pre", extChangePct: 1 })],
      { MSFT: quote({ price: 410, previousClose: 400 }) },
      rth,
    );
    assert.equal(rows[0]!.price, 410);
    assert.ok(rows[0]!.change1D != null);
    assert.ok(Math.abs(rows[0]!.change1D! - 2.5) < 1e-9);
    assert.equal(rows[0]!.extSession, null);
    assert.equal(rows[0]!.extChangePct, null);
  });

  it("during closed: close price + moon AH %, keeps snapshot 1D %", () => {
    // Wed Dec 16 2026 21:00 ET = Thu 02:00 UTC
    const closed = new Date("2026-12-17T02:00:00.000Z");
    const rows = overlayEquityScreenerRows(
      [row({ ticker: "COST", price: 1013.51, change1D: -0.4 })],
      { COST: quote({ price: 1007, previousClose: 1013.51 }) },
      closed,
    );
    assert.equal(rows[0]!.price, 1013.51);
    assert.equal(rows[0]!.change1D, -0.4);
    assert.equal(rows[0]!.extSession, "post");
    assert.ok(rows[0]!.extChangePct != null);
    assert.ok(rows[0]!.extChangePct! < 0);
  });
});
