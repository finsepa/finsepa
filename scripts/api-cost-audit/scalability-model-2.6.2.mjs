#!/usr/bin/env node
/**
 * Phase 2.6.2 — updated scalability model after fair rotation, chart prefetch removal,
 * portfolio coalescing, and in-process batch coalescing.
 *
 * Labels: ESTIMATED / SIMULATED. Tiingo Commercial public docs remain UNVERIFIED for account.
 */

const TIINGO_HOUR = 20_000;
const TIINGO_DAY = 150_000;
const TIINGO_GB_MO = 100;
const EODHD_TARGET = 80_000;
const EODHD_CEILING = 100_000;

/**
 * Phase 2.6.1 base peak-hour Tiingo per concurrent user, then 2.6.2 deltas:
 * - Remove idle multi-range chart prefetch (~6–7 chart GETs/idle asset) → fewer bars cold opens
 * - Fair rotation: same 1 batch/15s (no fan-out increase)
 * - In-process coalesce: identical batch keys join (helps multi-tab same isolate)
 * Still: serverless isolates do NOT share tip cache cross-instance.
 */
const perUserPeakHourTiingoBefore = {
  optimistic: 60,
  base: 280,
  conservative: 520,
};

/** After 2.6.2 — chart idle prefetch gone; modest coalesce improvement on same isolate. */
const perUserPeakHourTiingoAfter = {
  optimistic: 48, // ~20% less from prefetch + coalesce
  base: 230, // ~18% less
  conservative: 450, // ~13% less (weak coalesce on serverless)
};

const eodhdPerUserDay = {
  optimistic: 25,
  base: 39,
  conservative: 83,
};

const fixedDailyEodhd = {
  optimistic: 12_000,
  base: 14_480,
  conservative: 20_000,
};

const daus = [50, 100, 250, 500, 1000, 2000, 5000];

function model(kind, dau, perUser) {
  const concurrentFrac = { optimistic: 0.05, base: 0.1, conservative: 0.2 }[kind];
  const concurrent = Math.max(1, Math.round(dau * concurrentFrac));
  const shareFactor = { optimistic: 0.35, base: 0.55, conservative: 0.85 }[kind];
  const tiingoPeakHour = concurrent * perUser[kind] * shareFactor + 240;
  const tiingoDay =
    tiingoPeakHour * 6.5 * { optimistic: 0.6, base: 0.75, conservative: 0.9 }[kind] +
    dau * { optimistic: 20, base: 40, conservative: 80 }[kind];
  const eodhdDay = fixedDailyEodhd[kind] + dau * eodhdPerUserDay[kind];
  const gbMonth =
    (tiingoDay * 30 * { optimistic: 2_000, base: 8_000, conservative: 22_000 }[kind]) /
    1024 ** 3;

  let firstLimiter = "none_within_model";
  if (tiingoPeakHour > TIINGO_HOUR) firstLimiter = "tiingo_hour";
  else if (gbMonth > TIINGO_GB_MO) firstLimiter = "tiingo_bandwidth";
  else if (tiingoDay > TIINGO_DAY) firstLimiter = "tiingo_day";
  else if (eodhdDay > EODHD_CEILING) firstLimiter = "eodhd_ceiling";
  else if (eodhdDay > EODHD_TARGET) firstLimiter = "eodhd_target";

  return {
    dau,
    concurrentPeak: concurrent,
    tiingoRequestsPerHourPeak: Math.round(tiingoPeakHour),
    tiingoRequestsPerDay: Math.round(tiingoDay),
    tiingoGbPerMonth: Number(gbMonth.toFixed(2)),
    eodhdCreditsPerDay: Math.round(eodhdDay),
    firstLimiter,
    remainingTiingoHourHeadroom: Math.max(0, Math.round(TIINGO_HOUR - tiingoPeakHour)),
    hitsTiingoHour: tiingoPeakHour > TIINGO_HOUR,
    hitsTiingoDay: tiingoDay > TIINGO_DAY,
    hitsTiingoBw: gbMonth > TIINGO_GB_MO,
    hitsEodhdTarget: eodhdDay > EODHD_TARGET,
    hitsEodhdCeiling: eodhdDay > EODHD_CEILING,
  };
}

function table(perUser) {
  const results = {};
  for (const kind of ["optimistic", "base", "conservative"]) {
    results[kind] = daus.map((d) => model(kind, d, perUser));
  }
  return results;
}

const before = table(perUserPeakHourTiingoBefore);
const after = table(perUserPeakHourTiingoAfter);

console.log(
  JSON.stringify(
    {
      kind: "scalability_model_2_6_2",
      label: "SIMULATED",
      assumptions: {
        TIINGO_HOUR,
        TIINGO_DAY,
        TIINGO_GB_MO,
        EODHD_TARGET,
        EODHD_CEILING,
        accountLimits: "UNVERIFIED — public docs only",
        perUserPeakHourTiingoBefore,
        perUserPeakHourTiingoAfter,
        eodhdPerUserDay,
        fixedDailyEodhd,
        note: "Cross-isolate tip cache still absent without new infra; savings are same-isolate + less chart idle traffic",
      },
      before,
      after,
    },
    null,
    2,
  ),
);
