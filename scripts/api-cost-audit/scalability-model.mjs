#!/usr/bin/env node
/**
 * Phase 2.6.1 — scalability models from measured/estimated session rates.
 * No live provider load. Labels: ESTIMATED / SIMULATED.
 *
 * Tiingo Commercial public limits (docs, Dec 2026): 20k/hour, 150k/day, 100GB/mo.
 * App defaults match Commercial in tiingo-metrics.ts (UNVERIFIED account entitlement).
 * EODHD: app target 80k/day, plan ceiling 100k (docs) — account plan UNAVAILABLE this run.
 */

const TIINGO_HOUR = 20_000;
const TIINGO_DAY = 150_000;
const TIINGO_GB_MO = 100;
const EODHD_TARGET = 80_000;
const EODHD_CEILING = 100_000;

/** Base-case: one concurrent equity asset page during RTH peak (ESTIMATED upstream). */
const perUserPeakHourTiingo = {
  // live-price every 15s → 240/h browser; tip cache often 1 upstream per ticker coalesced
  // + batch every 15s with ≤80 symbols as 1 Tiingo batch
  // + chart 1D every 30s → often soft-cache hit after first
  optimistic: 60, // high coalescing, popular ticker shared across users on same isolate (rare on serverless)
  base: 280, // ~240 tip attempts coalesced to ~120 + ~40 batch + ~20 bars
  conservative: 520, // weak coalescing, bars refetch, multi-tab
};

/** EODHD credits per user-day from eodhd:estimate moderate / 1000 ≈ 39 */
const eodhdPerUserDay = {
  optimistic: 25,
  base: 39,
  conservative: 83, // heavy scenario / 1000
};

const fixedDailyEodhd = {
  // cron market + hub from moderate estimate
  optimistic: 12_000,
  base: 14_480,
  conservative: 20_000,
};

const daus = [10, 50, 100, 250, 500, 1000, 5000];

function model(kind, dau) {
  // Peak concurrent ≈ 5–20% of DAU during market open (assumption)
  const concurrentFrac = { optimistic: 0.05, base: 0.1, conservative: 0.2 }[kind];
  const concurrent = Math.max(1, Math.round(dau * concurrentFrac));
  // Shared caching factor: popular tickers overlap — not linear
  const shareFactor = { optimistic: 0.35, base: 0.55, conservative: 0.85 }[kind];
  const tiingoPeakHour =
    concurrent * perUserPeakHourTiingo[kind] * shareFactor +
    // fixed batch for markets chrome
    240;

  const tiingoDay =
    // ~6.5 RTH hours weighted + off-hours lighter
    tiingoPeakHour * 6.5 * { optimistic: 0.6, base: 0.75, conservative: 0.9 }[kind] +
    dau * { optimistic: 20, base: 40, conservative: 80 }[kind];

  const eodhdDay = fixedDailyEodhd[kind] + dau * eodhdPerUserDay[kind];

  // Bandwidth: tip batches ~few KB; 1m bars ~0.5–1 MB per 5D cold fetch
  const gbMonth =
    (tiingoDay * 30 * { optimistic: 2_000, base: 8_000, conservative: 25_000 }[kind]) /
    (1024 ** 3);

  return {
    dau,
    concurrentPeak: concurrent,
    tiingoRequestsPerHourPeak: Math.round(tiingoPeakHour),
    tiingoRequestsPerDay: Math.round(tiingoDay),
    tiingoGbPerMonth: Number(gbMonth.toFixed(2)),
    eodhdCreditsPerDay: Math.round(eodhdDay),
    hitsTiingoHour: tiingoPeakHour > TIINGO_HOUR,
    hitsTiingoDay: tiingoDay > TIINGO_DAY,
    hitsTiingoBw: gbMonth > TIINGO_GB_MO,
    hitsEodhdTarget: eodhdDay > EODHD_TARGET,
    hitsEodhdCeiling: eodhdDay > EODHD_CEILING,
  };
}

const results = {};
for (const kind of ["optimistic", "base", "conservative"]) {
  results[kind] = daus.map((d) => model(kind, d));
}

function firstBreach(kind) {
  const rows = results[kind];
  const find = (pred) => rows.find(pred)?.dau ?? null;
  return {
    tiingoHour: find((r) => r.hitsTiingoHour),
    tiingoDay: find((r) => r.hitsTiingoDay),
    tiingoBw: find((r) => r.hitsTiingoBw),
    eodhdTarget: find((r) => r.hitsEodhdTarget),
    eodhdCeiling: find((r) => r.hitsEodhdCeiling),
  };
}

console.log(
  JSON.stringify(
    {
      kind: "scalability_model",
      label: "SIMULATED",
      assumptions: {
        TIINGO_HOUR,
        TIINGO_DAY,
        TIINGO_GB_MO,
        EODHD_TARGET,
        EODHD_CEILING,
        perUserPeakHourTiingo,
        eodhdPerUserDay,
        fixedDailyEodhd,
        note: "Serverless isolates do not share process tip cache across regions/instances",
      },
      results,
      firstBreachByModel: {
        optimistic: firstBreach("optimistic"),
        base: firstBreach("base"),
        conservative: firstBreach("conservative"),
      },
    },
    null,
    2,
  ),
);
