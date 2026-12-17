import assert from "node:assert/strict";
import { describe, it, afterEach, beforeEach, mock } from "node:test";

import { usSessionWallClockUnix, usSessionYmdFromUnixSeconds } from "@/lib/market/chart-timestamp-format";
import { STOCK_DISPLAY_TZ } from "@/lib/market/chart-timestamp-format";
import {
  shouldUseTiingoIntradayCharts,
  loadTiingo1DRegularSessionLinePoints,
  loadTiingoRegularSessionCandles,
} from "@/lib/market/tiingo-intraday-charts";
import {
  fetchTiingo1mBars,
  resetTiingoHttpStateForTests,
  setTiingoUpstreamEnabledForTests,
} from "@/lib/market/tiingo-http";
import { resetTiingoMetricsForTests } from "@/lib/market/tiingo-metrics";

describe("shouldUseTiingoIntradayCharts", () => {
  const prev = process.env.LIVE_TIP_PROVIDER;

  afterEach(() => {
    if (prev === undefined) delete process.env.LIVE_TIP_PROVIDER;
    else process.env.LIVE_TIP_PROVIDER = prev;
  });

  it("is true for mapped equities when tip=tiingo", () => {
    process.env.LIVE_TIP_PROVIDER = "tiingo";
    assert.equal(shouldUseTiingoIntradayCharts("AAPL"), true);
    assert.equal(shouldUseTiingoIntradayCharts("SPY"), true);
    assert.equal(shouldUseTiingoIntradayCharts("BRK.B"), true);
  });

  it("is false for cash indices and when tip≠tiingo", () => {
    process.env.LIVE_TIP_PROVIDER = "tiingo";
    assert.equal(shouldUseTiingoIntradayCharts("GSPC.INDX"), false);
    process.env.LIVE_TIP_PROVIDER = "yahoo";
    assert.equal(shouldUseTiingoIntradayCharts("AAPL"), false);
  });

  it("is false for Finsepa crypto-catalog bare tickers even when tip=tiingo", () => {
    process.env.LIVE_TIP_PROVIDER = "tiingo";
    for (const sym of ["BTC", "ETH", "SOL", "XRP", "ADA", "DOGE", "AVAX", "LINK"]) {
      assert.equal(shouldUseTiingoIntradayCharts(sym), false, sym);
    }
  });
});

describe("Tiingo shared bars → candles", () => {
  const prevKey = process.env.TIINGO_API_KEY;
  const prevTip = process.env.LIVE_TIP_PROVIDER;

  beforeEach(() => {
    process.env.TIINGO_API_KEY = "test-key";
    process.env.LIVE_TIP_PROVIDER = "tiingo";
    resetTiingoHttpStateForTests();
    resetTiingoMetricsForTests();
    setTiingoUpstreamEnabledForTests(true);
  });

  afterEach(() => {
    mock.restoreAll();
    resetTiingoHttpStateForTests();
    resetTiingoMetricsForTests();
    if (prevKey === undefined) delete process.env.TIINGO_API_KEY;
    else process.env.TIINGO_API_KEY = prevKey;
    if (prevTip === undefined) delete process.env.LIVE_TIP_PROVIDER;
    else process.env.LIVE_TIP_PROVIDER = prevTip;
  });

  it("aggregates RTH 5m candles from shared 1m OHLCV", async () => {
    const now = new Date();
    let ymd = usSessionYmdFromUnixSeconds(Math.floor(now.getTime() / 1000));
    // Prefer a weekday: if Sat/Sun ET, step back.
    for (let i = 0; i < 3; i++) {
      const openProbe = usSessionWallClockUnix(ymd, 12, 0, STOCK_DISPLAY_TZ);
      const wd = new Intl.DateTimeFormat("en-US", {
        timeZone: STOCK_DISPLAY_TZ,
        weekday: "short",
      }).format(new Date(openProbe * 1000));
      if (wd !== "Sat" && wd !== "Sun") break;
      const prev = new Date(`${ymd}T12:00:00.000Z`);
      prev.setUTCDate(prev.getUTCDate() - 1);
      ymd = prev.toISOString().slice(0, 10);
    }

    const t930 = usSessionWallClockUnix(ymd, 9, 30, STOCK_DISPLAY_TZ);
    const rows = [
      { date: new Date(t930 * 1000).toISOString(), open: 100, high: 101, low: 99.5, close: 100.5, volume: 100 },
      {
        date: new Date((t930 + 60) * 1000).toISOString(),
        open: 100.5,
        high: 102,
        low: 100,
        close: 101.5,
        volume: 120,
      },
      {
        date: new Date((t930 + 240) * 1000).toISOString(),
        open: 101.5,
        high: 103,
        low: 101,
        close: 102,
        volume: 80,
      },
    ];
    mock.method(globalThis, "fetch", async () => new Response(JSON.stringify(rows), { status: 200 }));

    const candles = await loadTiingoRegularSessionCandles("AAPL", "1D", now);
    assert.ok(candles.length >= 1);
    assert.equal(candles[0]?.open, 100);
    assert.equal(candles[0]?.close, 102);
    assert.equal(candles[0]?.high, 103);
    assert.equal(candles[0]?.low, 99.5);

    let calls = 0;
    mock.restoreAll();
    mock.method(globalThis, "fetch", async () => {
      calls += 1;
      return new Response(JSON.stringify(rows), { status: 200 });
    });
    await fetchTiingo1mBars("AAPL", { rangeDays: 5 });
    assert.equal(calls, 0);
  });

  it("builds RTH 1D line points for the current session day", async () => {
    const now = new Date();
    let ymd = usSessionYmdFromUnixSeconds(Math.floor(now.getTime() / 1000));
    for (let i = 0; i < 3; i++) {
      const openProbe = usSessionWallClockUnix(ymd, 12, 0, STOCK_DISPLAY_TZ);
      const wd = new Intl.DateTimeFormat("en-US", {
        timeZone: STOCK_DISPLAY_TZ,
        weekday: "short",
      }).format(new Date(openProbe * 1000));
      if (wd !== "Sat" && wd !== "Sun") break;
      const prev = new Date(`${ymd}T12:00:00.000Z`);
      prev.setUTCDate(prev.getUTCDate() - 1);
      ymd = prev.toISOString().slice(0, 10);
    }
    const t930 = usSessionWallClockUnix(ymd, 9, 30, STOCK_DISPLAY_TZ);
    const rows = [
      { date: new Date(t930 * 1000).toISOString(), open: 100, high: 101, low: 99, close: 100.2, volume: 10 },
      {
        date: new Date((t930 + 60) * 1000).toISOString(),
        open: 100.2,
        high: 101,
        low: 100,
        close: 100.8,
        volume: 12,
      },
      // Pre-market — must be excluded from RTH line.
      {
        date: new Date(usSessionWallClockUnix(ymd, 8, 0, STOCK_DISPLAY_TZ) * 1000).toISOString(),
        open: 99,
        high: 99,
        low: 99,
        close: 99,
        volume: 1,
      },
    ];
    mock.method(globalThis, "fetch", async () => new Response(JSON.stringify(rows), { status: 200 }));
    const pts = await loadTiingo1DRegularSessionLinePoints("AAPL", new Date((t930 + 120) * 1000));
    assert.equal(pts.length, 2);
    assert.equal(pts[0]?.value, 100.2);
    assert.equal(pts[1]?.value, 100.8);
    assert.equal(pts[0]?.sessionDate, ymd);
  });
});
