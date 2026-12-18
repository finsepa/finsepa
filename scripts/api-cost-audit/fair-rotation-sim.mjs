#!/usr/bin/env node
/**
 * Phase 2.6.2 — fair extras rotation simulation (mirrors lib/market/equity-live-quotes-rotation.ts).
 * No network. Outputs metrics for 20/80/100/150/200/500 instruments.
 */

const MAX_BATCH = 80;
const HUB_COUNT = 10; // approximate unique index hubs (MARKET_INDICES + YAHOO_LIVE_CARD)
const MAX_EXTRAS = MAX_BATCH - HUB_COUNT;
const POLL_MS = 15_000;

function selectFairBatchExtras({ tiers, lastIncludedAtMs, maxExtras, rotationEpoch }) {
  const seen = new Set();
  const high = [];
  const low = [];
  const sorted = [...tiers].sort((a, b) => a.priority - b.priority);
  for (const tier of sorted) {
    for (const raw of tier.symbols) {
      const s = String(raw).trim().toUpperCase();
      if (!s || seen.has(s)) continue;
      seen.add(s);
      if (tier.priority <= 1) high.push(s);
      else low.push(s);
    }
  }
  const rotationReserve =
    low.length === 0 ? 0 : Math.min(low.length, Math.max(4, Math.floor(maxExtras * 0.2)));
  const highCap = Math.max(0, maxExtras - rotationReserve);
  const out = [];
  for (const s of high) {
    if (out.length >= highCap) break;
    out.push(s);
  }
  const remaining = maxExtras - out.length;
  if (remaining <= 0 || low.length === 0) return out;
  const ranked = low
    .map((s, index) => ({ s, index, last: lastIncludedAtMs.get(s) ?? 0 }))
    .sort((a, b) => {
      if (a.last !== b.last) return a.last - b.last;
      return (a.index + rotationEpoch) % low.length - ((b.index + rotationEpoch) % low.length);
    });
  for (const row of ranked.slice(0, remaining)) out.push(row.s);
  return out;
}

function simulate(n) {
  const tiers = [{ priority: 2, symbols: Array.from({ length: n }, (_, i) => `W${String(i).padStart(3, "0")}`) }];
  const ticks = Math.max(40, Math.ceil((n / MAX_EXTRAS) * 8) + 10);
  const lastIncluded = new Map();
  const inclusionCounts = Object.fromEntries(tiers[0].symbols.map((s) => [s, 0]));
  const gaps = [];
  const lastTick = new Map();
  let maxBatch = 0;
  let sumBatch = 0;
  const start = 1_000_000;
  for (let tick = 0; tick < ticks; tick++) {
    const nowMs = start + tick * POLL_MS;
    const batch = selectFairBatchExtras({
      tiers,
      lastIncludedAtMs: lastIncluded,
      maxExtras: MAX_EXTRAS,
      rotationEpoch: tick,
    });
    maxBatch = Math.max(maxBatch, batch.length);
    sumBatch += batch.length;
    for (const s of batch) {
      inclusionCounts[s] += 1;
      lastIncluded.set(s, nowMs);
      const prev = lastTick.get(s);
      gaps.push(prev != null ? tick - prev : tick);
      lastTick.set(s, tick);
    }
  }
  const neverIncluded = Object.keys(inclusionCounts).filter((s) => inclusionCounts[s] === 0);
  const sortedGaps = [...gaps].sort((a, b) => a - b);
  const pct = (p) => {
    if (!sortedGaps.length) return ticks;
    return sortedGaps[Math.min(sortedGaps.length - 1, Math.floor((p / 100) * sortedGaps.length))];
  };
  const reqPerMin = (60_000 / POLL_MS) * 1; // one batch poll
  return {
    instruments: n,
    ticks,
    maxExtras: MAX_EXTRAS,
    hubSlots: HUB_COUNT,
    neverIncluded: neverIncluded.length,
    maxGapTicks: sortedGaps.at(-1) ?? ticks,
    p95GapTicks: pct(95),
    medianGapTicks: pct(50),
    maxGapMs: (sortedGaps.at(-1) ?? ticks) * POLL_MS,
    p95GapMs: pct(95) * POLL_MS,
    medianGapMs: pct(50) * POLL_MS,
    maxBatchExtras: maxBatch,
    meanBatchExtras: sumBatch / ticks,
    requestsPerMinute: reqPerMin,
    providerCreditsPerMinute: reqPerMin, // 1 tip batch ≈ 1 Tiingo snapshot request
  };
}

const cases = [20, 80, 100, 150, 200, 500].map(simulate);
console.log(
  JSON.stringify(
    {
      kind: "fair_rotation_sim",
      maxBatch: MAX_BATCH,
      hubCount: HUB_COUNT,
      maxExtras: MAX_EXTRAS,
      cases,
    },
    null,
    2,
  ),
);
