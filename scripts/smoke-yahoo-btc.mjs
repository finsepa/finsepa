#!/usr/bin/env node
/**
 * Smoke: Yahoo chart API for BTC-USD (what a Finsepa Node adapter would call —
 * same endpoints yfinance wraps, no Python).
 */
const url =
  "https://query1.finance.yahoo.com/v8/finance/chart/BTC-USD?interval=1m&range=1d";

const res = await fetch(url, {
  headers: {
    "User-Agent": "Mozilla/5.0 (compatible; FinsepaSmoke/1.0)",
    Accept: "application/json",
  },
});
const json = await res.json();
if (!res.ok) {
  console.error("HTTP", res.status, json);
  process.exit(1);
}

const result = json?.chart?.result?.[0];
const meta = result?.meta ?? {};
const closes = result?.indicators?.quote?.[0]?.close ?? [];
let lastClose = null;
for (let i = closes.length - 1; i >= 0; i--) {
  const v = closes[i];
  if (typeof v === "number" && Number.isFinite(v) && v > 0) {
    lastClose = v;
    break;
  }
}

const price =
  (typeof meta.regularMarketPrice === "number" && meta.regularMarketPrice > 0
    ? meta.regularMarketPrice
    : null) ?? lastClose;

console.log(
  JSON.stringify(
    {
      ok: price != null,
      symbol: "BTC-USD",
      source: "yahoo-chart-http",
      price,
      previousClose:
        typeof meta.chartPreviousClose === "number" ? meta.chartPreviousClose : null,
      currency: meta.currency ?? null,
    },
    null,
    2,
  ),
);
