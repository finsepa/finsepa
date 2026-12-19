import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { PortfolioHolding, PortfolioTransaction } from "@/components/portfolio/portfolio-types";
import { applyPortfolioChartLiveTail } from "@/lib/portfolio/portfolio-chart-live-tail";
import type { PortfolioValueHistoryPoint } from "@/lib/portfolio/portfolio-chart-types";
import { computeModifiedDietzReturn } from "@/lib/portfolio/returns/modified-dietz";

const sec = (iso: string) => Math.floor(Date.parse(iso) / 1000);
const MON_RTH = new Date("2026-12-14T16:00:00Z");

function tx(p: Partial<PortfolioTransaction> & Pick<PortfolioTransaction, "id" | "date" | "kind" | "sum">): PortfolioTransaction {
  return {
    portfolioId: "p1",
    operation: p.kind === "cash" ? (p.sum >= 0 ? "Cash In" : "Cash Out") : "Buy",
    symbol: "USD",
    name: "USD",
    logoUrl: null,
    shares: Math.abs(p.sum),
    price: 1,
    fee: 0,
    profitPct: null,
    profitUsd: null,
    sequence: 1,
    ...p,
  };
}

/** Mixed ledger: $10k deposit, 10 AAPL @ $200, 0.1 BTC @ $50k → $3k cash. */
const LEDGER: PortfolioTransaction[] = [
  tx({ id: "c1", date: "2026-11-02", kind: "cash", sum: 10_000 }),
  tx({ id: "b1", date: "2026-11-03", kind: "trade", operation: "Buy", symbol: "AAPL", name: "Apple", shares: 10, price: 200, sum: -2_000 }),
  tx({ id: "b2", date: "2026-11-03", kind: "trade", operation: "Buy", symbol: "BTC", name: "Bitcoin", shares: 0.1, price: 50_000, sum: -5_000, sequence: 2 }),
];

function holdingsAt(aaplPx: number, btcPx: number): PortfolioHolding[] {
  return [
    { id: "h1", symbol: "AAPL", name: "Apple", logoUrl: null, shares: 10, avgPrice: 200, costBasis: 2_000, currentValue: 10 * aaplPx, marketPrice: aaplPx },
    { id: "h2", symbol: "BTC", name: "Bitcoin", logoUrl: null, shares: 0.1, avgPrice: 50_000, costBasis: 5_000, currentValue: 0.1 * btcPx, marketPrice: btcPx },
  ];
}

// 1M window on Mon Dec 14 → start 2026-11-14, V_B session 2026-11-13.
const DAILY_1M: PortfolioValueHistoryPoint[] = [
  { t: "2026-11-13", value: 10_200, profit: 0, returnPct: 0 },
  { t: "2026-12-11", value: 10_500, profit: 300, returnPct: (300 / 10_200) * 100 },
];

describe("applyPortfolioChartLiveTail — daily ranges", () => {
  it("appends today's live point with Dietz gain from the inferred V_B", () => {
    const { points, mode } = applyPortfolioChartLiveTail(DAILY_1M, {
      range: "1m",
      transactions: LEDGER,
      holdings: holdingsAt(230, 51_000),
      valuation: { navUsd: 10_400, tailYmd: "2026-12-14", tailTimeSec: sec("2026-12-14T16:00:00Z") },
      now: MON_RTH,
    });
    assert.equal(mode, "append");
    assert.equal(points.length, 3);
    assert.deepEqual(points.slice(0, 2), DAILY_1M, "history untouched");
    const tail = points[2]!;
    assert.equal(tail.t, "2026-12-14");
    assert.equal(tail.time, undefined);
    assert.equal(tail.value, 10_400);
    assert.equal(tail.profit, 200);
    assert.ok(Math.abs(tail.returnPct! - (200 / 10_200) * 100) < 1e-9);
  });

  it("replace with an unchanged NAV is idempotent (same length, same profit / return)", () => {
    const { points, mode } = applyPortfolioChartLiveTail(DAILY_1M, {
      range: "1m",
      transactions: LEDGER,
      holdings: holdingsAt(230, 51_000),
      valuation: { navUsd: 10_500, tailYmd: "2026-12-11", tailTimeSec: sec("2026-12-11T21:00:00Z") },
      now: MON_RTH,
    });
    assert.equal(mode, "replace");
    assert.equal(points.length, DAILY_1M.length);
    assert.notEqual(points, DAILY_1M);
    assert.equal(points[1]!.profit, 300);
    assert.ok(Math.abs(points[1]!.returnPct! - DAILY_1M[1]!.returnPct!) < 1e-9);
  });

  it("same-day deposit is a cash flow, not profit (no double counting)", () => {
    const ledger = [...LEDGER, tx({ id: "c2", date: "2026-12-14", kind: "cash", sum: 1_000 })];
    const { points } = applyPortfolioChartLiveTail(DAILY_1M, {
      range: "1m",
      transactions: ledger,
      holdings: holdingsAt(230, 51_000),
      valuation: { navUsd: 11_400, tailYmd: "2026-12-14", tailTimeSec: sec("2026-12-14T16:00:00Z") },
      now: MON_RTH,
    });
    const tail = points.at(-1)!;
    assert.equal(tail.profit, 200);
    const expected = computeModifiedDietzReturn({
      vStart: 10_200,
      vEnd: 11_400,
      startYmd: "2026-11-13",
      endYmd: "2026-12-14",
      flows: [{ date: "2026-12-14", amount: 1_000 }],
    });
    assert.ok(Math.abs(tail.returnPct! - expected.pct!) < 1e-9);
  });

  it("inception (ALL) uses lifetime equity P/L and inception Dietz", () => {
    const pts: PortfolioValueHistoryPoint[] = [
      { t: "2026-11-02", value: 10_000, profit: 0, returnPct: 0 },
      { t: "2026-12-11", value: 10_500, profit: 500, returnPct: 5 },
    ];
    const holdings = holdingsAt(230, 51_000); // +300 AAPL, +100 BTC
    const nav = 2_300 + 5_100 + 3_000;
    const { points } = applyPortfolioChartLiveTail(pts, {
      range: "all",
      transactions: LEDGER,
      holdings,
      valuation: { navUsd: nav, tailYmd: "2026-12-14", tailTimeSec: sec("2026-12-14T16:00:00Z") },
      now: MON_RTH,
    });
    const tail = points.at(-1)!;
    assert.equal(tail.profit, 400);
    const expected = computeModifiedDietzReturn({
      vStart: 0,
      vEnd: nav,
      startYmd: "2026-11-01",
      endYmd: "2026-12-14",
      flows: [{ date: "2026-11-02", amount: 10_000 }],
    });
    assert.ok(Math.abs(tail.returnPct! - expected.pct!) < 1e-9);
  });

  it("guards: no valuation, future-dated activity, valuation older than chart", () => {
    const base = {
      range: "1m" as const,
      holdings: holdingsAt(230, 51_000),
      now: MON_RTH,
    };
    const none = applyPortfolioChartLiveTail(DAILY_1M, { ...base, transactions: LEDGER, valuation: null });
    assert.equal(none.points, DAILY_1M);
    const future = applyPortfolioChartLiveTail(DAILY_1M, {
      ...base,
      transactions: [...LEDGER, tx({ id: "c9", date: "2026-12-20", kind: "cash", sum: 5 })],
      valuation: { navUsd: 10_400, tailYmd: "2026-12-14", tailTimeSec: sec("2026-12-14T16:00:00Z") },
    });
    assert.equal(future.mode, "none");
    const older = applyPortfolioChartLiveTail(DAILY_1M, {
      ...base,
      transactions: LEDGER,
      valuation: { navUsd: 10_400, tailYmd: "2026-12-10", tailTimeSec: sec("2026-12-10T21:00:00Z") },
    });
    assert.equal(older.mode, "none");
    assert.equal(older.points, DAILY_1M);
  });
});

describe("applyPortfolioChartLiveTail — intraday ranges", () => {
  const INTRADAY_1D: PortfolioValueHistoryPoint[] = [
    { t: "2026-12-14", time: sec("2026-12-14T14:30:00Z"), value: 10_450, profit: -50, returnPct: -0.4 },
    { t: "2026-12-14", time: sec("2026-12-14T15:00:00Z"), value: 10_480, profit: -20, returnPct: -0.2 },
  ];
  // 1D on Mon Dec 14: window start Dec 13, V_B Dec 12.
  const opts = { range: "1d" as const, transactions: LEDGER, holdings: holdingsAt(230, 51_000), now: MON_RTH };

  it("appends at the valuation instant when newer than the last sample", () => {
    const { points, mode } = applyPortfolioChartLiveTail(INTRADAY_1D, {
      ...opts,
      valuation: { navUsd: 10_520, tailYmd: "2026-12-14", tailTimeSec: sec("2026-12-14T16:00:00Z") },
    });
    assert.equal(mode, "append");
    assert.equal(points.at(-1)!.time, sec("2026-12-14T16:00:00Z"));
    assert.equal(points.at(-1)!.profit, 20);
  });

  it("replaces (keeping x) within the min gap — same-length update", () => {
    const { points, mode } = applyPortfolioChartLiveTail(INTRADAY_1D, {
      ...opts,
      valuation: { navUsd: 10_490, tailYmd: "2026-12-14", tailTimeSec: sec("2026-12-14T15:00:30Z") },
    });
    assert.equal(mode, "replace");
    assert.equal(points.length, INTRADAY_1D.length);
    assert.equal(points.at(-1)!.time, INTRADAY_1D.at(-1)!.time);
    assert.equal(points.at(-1)!.value, 10_490);
    assert.equal(points.at(-1)!.profit, -10);
  });

  it("weekend equity-only closes Friday's line at the official close instant", () => {
    const friday: PortfolioValueHistoryPoint[] = [
      { t: "2026-12-18", time: sec("2026-12-18T19:00:00Z"), value: 10_450, profit: -50, returnPct: -0.4 },
      { t: "2026-12-18", time: sec("2026-12-18T20:00:00Z"), value: 10_480, profit: -20, returnPct: -0.2 },
    ];
    const { points, mode } = applyPortfolioChartLiveTail(friday, {
      ...opts,
      now: new Date("2026-12-19T14:00:00Z"),
      valuation: { navUsd: 10_470, tailYmd: "2026-12-18", tailTimeSec: sec("2026-12-18T21:00:00Z") },
    });
    assert.equal(mode, "append");
    assert.equal(points.at(-1)!.t, "2026-12-18");
    assert.equal(points.at(-1)!.time, sec("2026-12-18T21:00:00Z"));
  });
});

describe("applyPortfolioChartLiveTail — repeated live updates keep point count", () => {
  it("1D: successive marks move only the tail point (value, x, profit) — count unchanged", () => {
    const server: PortfolioValueHistoryPoint[] = [
      { t: "2026-12-14", time: sec("2026-12-14T14:30:00Z"), value: 10_450, profit: -50, returnPct: -0.4 },
      { t: "2026-12-14", time: sec("2026-12-14T15:00:00Z"), value: 10_480, profit: -20, returnPct: -0.2 },
    ];
    const base = { range: "1d" as const, transactions: LEDGER, holdings: holdingsAt(230, 51_000), now: MON_RTH };
    const ticks = [
      { nav: 10_520, at: sec("2026-12-14T15:30:00Z") },
      { nav: 10_555, at: sec("2026-12-14T15:30:15Z") },
      { nav: 10_430, at: sec("2026-12-14T15:45:00Z") },
    ];
    let prevTail: PortfolioValueHistoryPoint | null = null;
    for (const { nav, at } of ticks) {
      const { points, mode } = applyPortfolioChartLiveTail(server, {
        ...base,
        valuation: { navUsd: nav, tailYmd: "2026-12-14", tailTimeSec: at },
      });
      assert.equal(mode, "append");
      assert.equal(points.length, server.length + 1);
      assert.deepEqual(points.slice(0, server.length), server, "history / scrub points untouched");
      const tail = points.at(-1)!;
      assert.equal(tail.time, at);
      assert.equal(tail.value, nav);
      // V_B = 10_500 (no flows in window) → profit tracks NAV exactly.
      assert.equal(tail.profit, nav - 10_500);
      assert.ok(Math.abs(tail.returnPct! - ((nav - 10_500) / 10_500) * 100) < 1e-9);
      if (prevTail) assert.notDeepEqual(tail, prevTail);
      prevTail = tail;
    }
  });

  it("1Y: same-day ticks replace today's point in place; Dietz includes in-window deposits", () => {
    // Ledger older than the window → true 1Y period (start 2025-12-14, V_B 2025-12-13).
    const ledger: PortfolioTransaction[] = [
      tx({ id: "c1", date: "2025-06-02", kind: "cash", sum: 10_000 }),
      tx({ id: "b1", date: "2025-06-03", kind: "trade", operation: "Buy", symbol: "AAPL", name: "Apple", shares: 10, price: 200, sum: -2_000 }),
      tx({ id: "c2", date: "2026-11-02", kind: "cash", sum: 1_000 }),
    ];
    const server: PortfolioValueHistoryPoint[] = [
      { t: "2025-12-13", value: 9_000, profit: 0, returnPct: 0 },
      { t: "2026-11-02", value: 10_100, profit: 100, returnPct: 1 },
      { t: "2026-12-14", value: 10_500, profit: 500, returnPct: 5 },
    ];
    const base = { range: "1y" as const, transactions: ledger, holdings: holdingsAt(230, 51_000), now: MON_RTH };
    let prevPct: number | null = null;
    for (const nav of [10_400, 10_650, 10_650]) {
      const { points, mode } = applyPortfolioChartLiveTail(server, {
        ...base,
        valuation: { navUsd: nav, tailYmd: "2026-12-14", tailTimeSec: sec("2026-12-14T15:59:00Z") },
      });
      assert.equal(mode, "replace");
      assert.equal(points.length, server.length);
      assert.deepEqual(points.slice(0, -1), server.slice(0, -1));
      const tail = points.at(-1)!;
      assert.equal(tail.t, "2026-12-14");
      assert.equal(tail.time, undefined);
      assert.equal(tail.value, nav);
      // Implied V_B 9_000; the $1k deposit in the window is a flow, not profit.
      assert.equal(tail.profit, nav - 9_000 - 1_000);
      const expected = computeModifiedDietzReturn({
        vStart: 9_000,
        vEnd: nav,
        startYmd: "2025-12-13",
        endYmd: "2026-12-14",
        flows: [{ date: "2026-11-02", amount: 1_000 }],
      });
      assert.ok(Math.abs(tail.returnPct! - expected.pct!) < 1e-9);
      if (prevPct != null && nav === 10_650) assert.ok(tail.returnPct! >= prevPct);
      prevPct = tail.returnPct;
    }
  });
});

