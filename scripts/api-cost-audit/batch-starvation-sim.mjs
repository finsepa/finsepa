#!/usr/bin/env node
/**
 * Phase 2.6.1 — isolated simulation of EQUITY_LIVE_QUOTE_MAX_BATCH=80 starvation.
 * No network. Models Phase 2.5 priority: hubs → extras → allowlist fill.
 *
 * Usage: node scripts/api-cost-audit/batch-starvation-sim.mjs
 */

const MAX_BATCH = 80;
const HUB_COUNT = 8; // approximate index hubs + card indices

function batchMembership(extras, allowlistFill = 200) {
  const seen = new Set();
  const out = [];
  const add = (s) => {
    const u = String(s).toUpperCase();
    if (!u || seen.has(u)) return;
    seen.add(u);
    out.push(u);
  };
  for (let i = 0; i < HUB_COUNT; i++) add(`HUB${i}`);
  for (const e of extras) add(e);
  for (let i = 0; i < allowlistFill; i++) add(`FILL${String(i).padStart(3, "0")}`);
  return out.slice(0, MAX_BATCH);
}

function analyze(label, extras) {
  const batch = batchMembership(extras);
  const inBatch = new Set(batch);
  const missed = extras.filter((e) => !inBatch.has(String(e).toUpperCase()));
  const extrasIn = extras.filter((e) => inBatch.has(String(e).toUpperCase()));
  return {
    label,
    extrasRequested: extras.length,
    batchSize: batch.length,
    extrasIncluded: extrasIn.length,
    extrasMissed: missed.length,
    firstMissed: missed[0] ?? null,
    lastIncludedExtra: extrasIn[extrasIn.length - 1] ?? null,
    hubSlots: HUB_COUNT,
    remainingForExtras: Math.max(0, MAX_BATCH - HUB_COUNT),
  };
}

const cases = [
  analyze("watchlist_10", Array.from({ length: 10 }, (_, i) => `W${i}`)),
  analyze("watchlist_30", Array.from({ length: 30 }, (_, i) => `W${i}`)),
  analyze("watchlist_80", Array.from({ length: 80 }, (_, i) => `W${i}`)),
  analyze("watchlist_100", Array.from({ length: 100 }, (_, i) => `W${i}`)),
  analyze("watchlist_150", Array.from({ length: 150 }, (_, i) => `W${i}`)),
  analyze("watchlist_200", Array.from({ length: 200 }, (_, i) => `W${i}`)),
  analyze(
    "portfolio_50_plus_watchlist_100",
    [
      ...Array.from({ length: 50 }, (_, i) => `P${i}`),
      ...Array.from({ length: 100 }, (_, i) => `W${i}`),
    ],
  ),
  analyze(
    "active_plus_portfolio_20_plus_watchlist_80_plus_screener_40",
    [
      "ACTIVE",
      ...Array.from({ length: 20 }, (_, i) => `P${i}`),
      ...Array.from({ length: 80 }, (_, i) => `W${i}`),
      ...Array.from({ length: 40 }, (_, i) => `S${i}`),
    ],
  ),
];

console.log(JSON.stringify({ kind: "batch_starvation_sim", maxBatch: MAX_BATCH, hubCount: HUB_COUNT, cases }, null, 2));
