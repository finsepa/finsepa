#!/usr/bin/env node
/**
 * Phase 2.6.1 — ESTIMATED browser→backend request rates from poll constants.
 * Does not hit providers. Aligns with lib/chart/stock-live-poll-intervals.ts
 * and lib/market/use-equity-live-quotes.ts.
 *
 * Usage: node scripts/api-cost-audit/session-poll-model.mjs
 */

const LIVE_PRICE_MS = 15_000; // tip=tiingo RTH header (non-WS path uses 15s; WS allowlist 5s)
const LIVE_PRICE_WS_MS = 5_000;
const CHART_1D_MS = 30_000;
const EQUITY_BATCH_MS = 15_000;
const EQUITY_BATCH_CLOSED_MS = 60_000;
const CRYPTO_LIVE_MS = 5_000; // typical crypto header cadence

function pollsInWindow(windowMs, intervalMs) {
  return Math.floor(windowMs / intervalMs);
}

function scenarioAssetOverview(minutes, { wsAllowlist = false } = {}) {
  const w = minutes * 60_000;
  const live = pollsInWindow(w, wsAllowlist ? LIVE_PRICE_WS_MS : LIVE_PRICE_MS);
  const chart = pollsInWindow(w, CHART_1D_MS);
  // Shared batch also registers focused ticker
  const batch = pollsInWindow(w, EQUITY_BATCH_MS);
  return {
    scenario: "asset_overview_idle",
    minutes,
    label: "ESTIMATED",
    browser: {
      live_price: live,
      chart_1d: chart,
      equities_live_quotes: batch,
      totalApprox: live + chart + batch,
    },
    notes: [
      "Assumes RTH tip=tiingo, document.hidden=false",
      "Does not include SSR/hydration one-shots, news, fundamentals",
      "Upstream Tiingo may coalesce tip cache across live-price + batch",
    ],
  };
}

function scenarioIdleDashboard(minutes) {
  const w = minutes * 60_000;
  // Markets chrome often keeps equity batch + crypto quotes + index yahoo
  const batch = pollsInWindow(w, EQUITY_BATCH_MS);
  return {
    scenario: "idle_dashboard",
    minutes,
    label: "ESTIMATED",
    browser: {
      equities_live_quotes: batch,
      crypto_live_quotes: pollsInWindow(w, EQUITY_BATCH_MS), // same-ish cadence when crypto cards present
      totalApprox: batch * 2,
    },
  };
}

function scenarioBackgroundTab(minutes) {
  return {
    scenario: "background_tab_asset",
    minutes,
    label: "ESTIMATED",
    browser: {
      live_price: 0,
      chart_1d: 0,
      equities_live_quotes: 0,
      totalApprox: 0,
    },
    notes: ["useEquityLiveQuotes and stock polls skip when document.hidden"],
  };
}

function scenarioMultiTab(tabs, minutes) {
  const one = scenarioAssetOverview(minutes);
  return {
    scenario: "multi_tab_asset",
    tabs,
    minutes,
    label: "ESTIMATED",
    browser: {
      live_price: one.browser.live_price * tabs,
      chart_1d: one.browser.chart_1d * tabs,
      // Shared store is per-tab JS heap — each tab has its own poller
      equities_live_quotes: one.browser.equities_live_quotes * tabs,
      totalApprox: one.browser.totalApprox * tabs,
    },
    notes: [
      "Client shared store is not cross-tab; subscriptions multiply per tab",
      "Server tip soft-cache may still coalesce upstream within one isolate",
    ],
  };
}

function extrapolate2minFromPhase1() {
  // From MARKET_DATA_AUDIT Phase 1 observation (~2 min)
  return {
    scenario: "phase1_observed_2min_asset",
    label: "MEASURED_HISTORICAL",
    browser: {
      live_price: 24,
      equities_live_quotes: 4,
      chart_1d: 4,
      total: 32,
    },
    source: "MARKET_DATA_AUDIT.md Phase 1 (~2 min on asset page)",
  };
}

const out = {
  kind: "session_poll_model",
  constants: {
    LIVE_PRICE_MS,
    LIVE_PRICE_WS_MS,
    CHART_1D_MS,
    EQUITY_BATCH_MS,
    EQUITY_BATCH_CLOSED_MS,
    CRYPTO_LIVE_MS,
  },
  scenarios: [
    scenarioIdleDashboard(5),
    scenarioAssetOverview(5),
    scenarioAssetOverview(5, { wsAllowlist: true }),
    scenarioBackgroundTab(5),
    scenarioMultiTab(3, 5),
    extrapolate2minFromPhase1(),
    {
      scenario: "chart_range_sequence_cold",
      label: "ESTIMATED",
      browser: {
        chart_fetches: 8, // 1D 5D 1M 6M YTD 1Y 5Y ALL
      },
      notes: ["Second pass may hit client chart JSON cache — MEASURED separately in browser"],
    },
  ],
};

console.log(JSON.stringify(out, null, 2));
