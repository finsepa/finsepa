import assert from "node:assert/strict";
import test from "node:test";

import {
  isStock1DLiveMinuteChartTicker,
  STOCK_1D_LIVE_MINUTE_CHART_DEFAULT_TICKERS,
  usesStock1DLiveFormingSessionChart,
  usesStock1DLiveTiingoRthChart,
  usesStock1DLiveWsMinutePipeline,
  usesStock1DLiveWsPostMarketChart,
} from "@/lib/market/stock-1d-live-minute-chart-tickers";

test("live 1D allowlist covers ~48 mega-caps + core ETFs (EODHD WS budget after crypto carve-out)", () => {
  assert.equal(STOCK_1D_LIVE_MINUTE_CHART_DEFAULT_TICKERS.length, 48);
  assert.deepEqual([...STOCK_1D_LIVE_MINUTE_CHART_DEFAULT_TICKERS], [
    "NVDA",
    "AAPL",
    "GOOGL",
    "QQQ",
    "SPY",
    "MSFT",
    "AMZN",
    "TSM",
    "META",
    "AVGO",
    "TSLA",
    "BRK-B",
    "MU",
    "LLY",
    "JPM",
    "WMT",
    "AMD",
    "V",
    "XOM",
    "JNJ",
    "ASML",
    "INTC",
    "UNH",
    "MA",
    "PG",
    "HD",
    "COST",
    "ABBV",
    "NFLX",
    "CRM",
    "BAC",
    "KO",
    "MRK",
    "ORCL",
    "PEP",
    "CVX",
    "TMO",
    "ACN",
    "CSCO",
    "MCD",
    "ADBE",
    "LIN",
    "DIS",
    "INTU",
    "QCOM",
    "TXN",
    "AMGN",
    "HON",
  ]);
  for (const t of STOCK_1D_LIVE_MINUTE_CHART_DEFAULT_TICKERS) {
    assert.equal(isStock1DLiveMinuteChartTicker(t), true);
  }
  assert.equal(isStock1DLiveMinuteChartTicker("MA"), true);
  assert.equal(isStock1DLiveMinuteChartTicker("GOOG"), false);
  assert.equal(isStock1DLiveMinuteChartTicker("SBUX"), false);
});

test("tip=tiingo disables equity WS minute pipeline for mapped symbols", () => {
  const prev = process.env.LIVE_TIP_PROVIDER;
  const prevPub = process.env.NEXT_PUBLIC_LIVE_TIP_PROVIDER;
  process.env.LIVE_TIP_PROVIDER = "tiingo";
  process.env.NEXT_PUBLIC_LIVE_TIP_PROVIDER = "tiingo";
  try {
    // Wednesday 2026-12-02 15:00 ET ≈ regular session
    const rth = new Date("2026-12-02T20:00:00.000Z");
    assert.equal(usesStock1DLiveWsMinutePipeline("AAPL", rth), false);
    assert.equal(usesStock1DLiveWsPostMarketChart("AAPL", rth), false);
    assert.equal(usesStock1DLiveTiingoRthChart("AAPL", rth), true);
    assert.equal(usesStock1DLiveTiingoRthChart("SPOT", rth), true);
    assert.equal(usesStock1DLiveFormingSessionChart("AAPL", rth), true);
    assert.equal(usesStock1DLiveFormingSessionChart("NFLX", rth), true);
    // Cash indices are not Tiingo-mapped — allowlist gate still applies (AAPL-only default list).
    assert.equal(isStock1DLiveMinuteChartTicker("GSPC.INDX"), false);
    assert.equal(usesStock1DLiveTiingoRthChart("GSPC.INDX", rth), false);
    // Crypto-catalog bare tickers must never own equity forming-session charts.
    for (const sym of ["BTC", "ETH", "SOL", "XRP", "ADA", "DOGE", "AVAX", "LINK"]) {
      assert.equal(usesStock1DLiveTiingoRthChart(sym, rth), false, sym);
      assert.equal(usesStock1DLiveFormingSessionChart(sym, rth), false, sym);
    }
  } finally {
    if (prev === undefined) delete process.env.LIVE_TIP_PROVIDER;
    else process.env.LIVE_TIP_PROVIDER = prev;
    if (prevPub === undefined) delete process.env.NEXT_PUBLIC_LIVE_TIP_PROVIDER;
    else process.env.NEXT_PUBLIC_LIVE_TIP_PROVIDER = prevPub;
  }
});
