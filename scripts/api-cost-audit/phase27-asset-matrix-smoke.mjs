#!/usr/bin/env node
/**
 * Phase 2.7 — bounded asset-matrix smoke against local Next (authenticated cookie optional).
 * Uses LIVE provider sparingly: one tip batch + selective page-initial probes.
 * Does NOT fan out full chart ranges for every ticker.
 *
 * Usage:
 *   node --env-file=.env.local scripts/api-cost-audit/phase27-asset-matrix-smoke.mjs
 *   COOKIE='...' BASE=http://localhost:3000 node ...
 */

const BASE = (process.env.BASE || "http://localhost:3000").replace(/\/$/, "");
const COOKIE = process.env.COOKIE || "";

const STOCKS = [
  "AAPL", "NVDA", "MSFT", "META", "GOOGL", "AMZN", "TSLA", "NFLX",
  "GLXY", "RACE", "SPOT", "PYPL", "COIN", "MSTR", "HOOD",
];
const ETFS = ["SPY", "QQQ", "VOO", "VTI", "IBIT", "GLD", "TQQQ", "SQQQ"];
const CRYPTO = ["BTC", "ETH", "SOL", "XRP", "DOGE", "ADA", "LINK", "AVAX"];
const INDICES = [
  { id: "GSPC.INDX", label: "S&P 500", path: "/index/GSPC.INDX" },
  { id: "IXIC.INDX", label: "Nasdaq Composite", path: "/index/IXIC.INDX" },
  { id: "NDX.INDX", label: "Nasdaq 100", path: "/index/NDX.INDX" },
  { id: "DJI.INDX", label: "Dow Jones", path: "/index/DJI.INDX" },
  { id: "VIX.INDX", label: "VIX", path: "/index/VIX.INDX" },
  { id: "IWM", label: "Russell 2000 proxy", path: "/stock/IWM" },
];

async function get(path) {
  const res = await fetch(`${BASE}${path}`, {
    headers: COOKIE ? { cookie: COOKIE } : {},
    redirect: "manual",
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* html or empty */
  }
  return { status: res.status, json, bytes: text.length, path };
}

function priceFromLive(json) {
  if (!json || typeof json !== "object") return null;
  const p = json.price ?? json.last ?? json.tngoLast ?? null;
  return typeof p === "number" && Number.isFinite(p) ? p : null;
}

async function main() {
  const out = {
    kind: "phase27_asset_matrix_smoke",
    base: BASE,
    hasCookie: Boolean(COOKIE),
    at: new Date().toISOString(),
    rows: [],
  };

  // One equity tip batch for stocks+ETFs (bounded).
  const tipSymbols = [...STOCKS, ...ETFS].slice(0, 40).join(",");
  const tip = await get(`/api/equities/live-quotes?symbols=${encodeURIComponent(tipSymbols)}`);
  out.tipBatch = {
    status: tip.status,
    bytes: tip.bytes,
    quoteCount: tip.json?.quotes ? Object.keys(tip.json.quotes).length : tip.json ? Object.keys(tip.json).length : 0,
  };

  for (const sym of STOCKS.concat(ETFS)) {
    const live = await get(`/api/stocks/${encodeURIComponent(sym)}/live-price`);
    const eh = await get(`/api/stocks/${encodeURIComponent(sym)}/extended-hours`);
    const price = priceFromLive(live.json);
    const ehPrice =
      typeof eh.json?.price === "number"
        ? eh.json.price
        : typeof eh.json?.last === "number"
          ? eh.json.last
          : null;
    out.rows.push({
      class: STOCKS.includes(sym) ? "stock" : "etf",
      symbol: sym,
      liveStatus: live.status,
      livePrice: price,
      ehStatus: eh.status,
      ehPrice,
      ok: live.status === 200 && price != null && price > 0,
    });
    await new Promise((r) => setTimeout(r, 40));
  }

  for (const sym of CRYPTO) {
    const live = await get(`/api/crypto/${encodeURIComponent(sym)}/live-price`);
    const price = priceFromLive(live.json);
    // Bleed check: equity tip for bare crypto must NOT be used as crypto price here.
    out.rows.push({
      class: "crypto",
      symbol: sym,
      liveStatus: live.status,
      livePrice: price,
      ok: live.status === 200 && price != null && price > 0 && !(sym === "BTC" && price < 100),
      note: sym === "BTC" && price != null && price < 100 ? "possible equity bleed" : undefined,
    });
    await new Promise((r) => setTimeout(r, 40));
  }

  for (const idx of INDICES) {
    // Indices tip via equities batch hubs / yahoo path — probe live-quotes single if available
    const tipOne = await get(`/api/equities/live-quotes?symbols=${encodeURIComponent(idx.id)}`);
    const q = tipOne.json?.quotes?.[idx.id] ?? tipOne.json?.[idx.id] ?? null;
    const price = q && typeof q.price === "number" ? q.price : null;
    out.rows.push({
      class: "index",
      symbol: idx.id,
      label: idx.label,
      tipStatus: tipOne.status,
      tipPrice: price,
      ok: tipOne.status === 200 || tipOne.status === 401,
      authRequired: tipOne.status === 401,
    });
    await new Promise((r) => setTimeout(r, 40));
  }

  const fails = out.rows.filter((r) => r.ok === false);
  out.summary = {
    total: out.rows.length,
    ok: out.rows.filter((r) => r.ok).length,
    fail: fails.length,
    authBlocked: out.rows.filter((r) => r.liveStatus === 401 || r.tipStatus === 401 || r.ehStatus === 401).length,
    fails: fails.slice(0, 20),
  };

  console.log(JSON.stringify(out, null, 2));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
