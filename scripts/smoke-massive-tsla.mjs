#!/usr/bin/env node
/**
 * Smoke: Massive SIP snapshot for TSLA (same path as live-price tip).
 * Usage: node --env-file=.env.local scripts/smoke-massive-tsla.mjs
 */
const key = process.env.MASSIVE_API_KEY?.trim();
if (!key) {
  console.error("MASSIVE_API_KEY missing");
  process.exit(1);
}

const sym = (process.argv[2] || "TSLA").toUpperCase();
const url =
  `https://api.massive.com/v2/snapshot/locale/us/markets/stocks/tickers/` +
  `${encodeURIComponent(sym)}?apiKey=${encodeURIComponent(key)}`;

const res = await fetch(url, { cache: "no-store" });
const json = await res.json();
if (!res.ok) {
  console.error("HTTP", res.status, json);
  process.exit(1);
}

const row = json.ticker ?? {};
const trade = row.lastTrade?.p;
const prev = row.prevDay?.c;
const t = row.lastTrade?.t;
const quotedAtSec =
  typeof t === "number" && t > 1e15 ? Math.floor(t / 1e9) : typeof t === "number" ? Math.floor(t / 1e3) : null;

console.log({
  ok: json.status === "OK",
  ticker: sym,
  source: "massive",
  price: trade,
  previousClose: prev,
  quotedAtSec,
  quotedAtIso: quotedAtSec ? new Date(quotedAtSec * 1000).toISOString() : null,
});
