/**
 * Phase 2.5 — deterministic financial fixtures (A–G).
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { applyLivePricesToHoldings } from "@/lib/portfolio/apply-live-prices-to-holdings";
import {
  averageCostFromLots,
  holdingDailyPnlUnchanged,
  holdingMarketValue,
  holdingUnrealizedPnl,
  holdingUnrealizedPnlPct,
} from "@/lib/portfolio/portfolio-holding-math";
import {
  portfolioEquityMarkKind,
  portfolioEquityTipOverlayEnabled,
  resolvePortfolioEquityMarkUsd,
} from "@/lib/portfolio/portfolio-mark-policy";
import { computeModifiedDietzReturn } from "@/lib/portfolio/returns/modified-dietz";
import type { PortfolioHolding } from "@/components/portfolio/portfolio-types";

describe("TEST PORTFOLIO A — simple long", () => {
  it("10 AAPL @ $185, cost $150, prev $180", () => {
    const qty = 10;
    const mark = 185;
    const avg = 150;
    const prev = 180;
    assert.equal(holdingMarketValue(qty, mark), 1850);
    assert.equal(holdingUnrealizedPnl(qty, mark, avg), 350);
    assert.ok(Math.abs((holdingUnrealizedPnlPct(qty, mark, avg) ?? 0) - 23.3333) < 0.001);
    assert.equal(holdingDailyPnlUnchanged(qty, mark, prev), 50);
  });
});

describe("TEST PORTFOLIO B — multiple assets + cash", () => {
  it("totals securities + cash", () => {
    const aapl = holdingMarketValue(10, 185);
    const nvda = holdingMarketValue(5, 140);
    const spy = holdingMarketValue(2, 600);
    const cash = 500;
    assert.equal(aapl, 1850);
    assert.equal(nvda, 700);
    assert.equal(spy, 1200);
    assert.equal(aapl + nvda + spy, 3750);
    assert.equal(aapl + nvda + spy + cash, 4250);
  });
});

describe("TEST PORTFOLIO C — multiple purchases", () => {
  it("average cost and unrealized", () => {
    const avg = averageCostFromLots([
      { qty: 10, price: 100 },
      { qty: 10, price: 120 },
    ]);
    assert.equal(avg, 110);
    assert.equal(holdingMarketValue(20, 130), 2600);
    assert.equal(holdingUnrealizedPnl(20, 130, 110!), 400);
  });
});

describe("TEST PORTFOLIO D — intraday purchase", () => {
  it("does not attribute pre-purchase move to the user", () => {
    // Bought 10 @ 110; current 115 → trading gain since purchase = $50
    // Pre-purchase move 100→110 is not portfolio P&L.
    const purchase = 110;
    const mark = 115;
    const qty = 10;
    assert.equal(holdingMarketValue(qty, mark), 1150);
    assert.equal(holdingUnrealizedPnl(qty, mark, purchase), 50);
    // Daily P&L vs previous close would wrongly include pre-purchase gap — not used for buys today.
    assert.notEqual(holdingDailyPnlUnchanged(qty, mark, 100), 50);
  });
});

describe("TEST PORTFOLIO E — extended hours primary valuation", () => {
  it("primary mark stays at official close through AH/overnight", () => {
    const kindAh = portfolioEquityMarkKind(new Date("2026-12-17T22:00:00.000Z")); // 17:00 ET post
    assert.equal(kindAh, "official_close");
    assert.equal(portfolioEquityTipOverlayEnabled(new Date("2026-12-17T22:00:00.000Z")), false);

    const mark = resolvePortfolioEquityMarkUsd({
      kind: "official_close",
      livePrice: 108, // overnight print
      previousClose: 100,
      officialClose: 100,
      lastKnownGood: 100,
    });
    assert.equal(mark, 100);
    assert.equal(holdingMarketValue(10, mark!), 1000);
  });
});

describe("TEST PORTFOLIO F — Modified Dietz deposit", () => {
  it("gain $500 and ~4% with 0.5 weight", () => {
    const r = computeModifiedDietzReturn({
      vStart: 10_000,
      vEnd: 15_500,
      startYmd: "2026-01-01",
      endYmd: "2026-01-31",
      flows: [{ date: "2026-01-16", amount: 5_000 }],
    });
    assert.equal(r.gainUsd, 500);
    // CD = 30 days Jan 1→31; flow on Jan 16 → weight = (31-16)/30 = 0.5
    // denom = 10000 + 5000*0.5 = 12500; R = 500/12500 = 4%
    assert.ok(r.pct != null && Math.abs(r.pct - 4) < 0.05);
  });
});

describe("TEST PORTFOLIO G — missing quote", () => {
  it("does not zero a holding when provider returns null", () => {
    const holdings: PortfolioHolding[] = [
      {
        id: "1",
        symbol: "AAPL",
        name: "Apple",
        logoUrl: null,
        shares: 10,
        avgPrice: 150,
        costBasis: 1500,
        marketPrice: 185,
        currentValue: 1850,
      },
    ];
    const next = applyLivePricesToHoldings(holdings, { AAPL: null });
    assert.equal(next[0]!.marketPrice, 185);
    assert.equal(next[0]!.currentValue, 1850);

    const zeroed = applyLivePricesToHoldings(holdings, { AAPL: 0 });
    assert.equal(zeroed[0]!.marketPrice, 185);
  });
});

describe("portfolio mark policy — RTH", () => {
  it("uses live tip during regular", () => {
    const kind = portfolioEquityMarkKind(new Date("2026-12-17T17:00:00.000Z")); // 12:00 ET
    assert.equal(kind, "regular_live");
    assert.equal(
      resolvePortfolioEquityMarkUsd({
        kind: "regular_live",
        livePrice: 185,
        previousClose: 180,
        officialClose: 180,
      }),
      185,
    );
  });
});
