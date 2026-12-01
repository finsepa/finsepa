/**
 * Process-local Yahoo chart HTTP metrics (Vercel serverless instance scope).
 * Read via ops: GET /api/ops/[slug]/yahoo-metrics
 */

export type YahooHttpStatusBucket =
  | "ok"
  | "http_403"
  | "http_429"
  | "http_4xx"
  | "http_5xx"
  | "timeout"
  | "network"
  | "circuit_open"
  | "parse"
  | "empty";

export type YahooMetricsSnapshot = {
  at: string;
  instanceStartedAt: string;
  requests: number;
  successes: number;
  failures: number;
  successRate: number | null;
  failureRate: number | null;
  http429: number;
  http403: number;
  cacheHits: number;
  cacheMisses: number;
  negativeCacheHits: number;
  lastGoodServed: number;
  fallbackMassiveTips: number;
  fallbackYahooAfterMassive: number;
  upstreamSkippedClosedSession: number;
  killSwitchSkips: number;
  circuitOpens: number;
  circuitOpen: boolean;
  circuitOpenUntilMs: number | null;
  uniqueSymbols: number;
  symbolsSample: string[];
  latencyMs: {
    count: number;
    sum: number;
    min: number | null;
    max: number | null;
    avg: number | null;
  };
  freshnessSec: {
    count: number;
    sum: number;
    min: number | null;
    max: number | null;
    avg: number | null;
  };
  byStatus: Record<string, number>;
};

const startedAt = Date.now();
const byStatus: Record<string, number> = {};
const symbols = new Set<string>();

let requests = 0;
let successes = 0;
let failures = 0;
let http429 = 0;
let http403 = 0;
let cacheHits = 0;
let cacheMisses = 0;
let negativeCacheHits = 0;
let lastGoodServed = 0;
let fallbackMassiveTips = 0;
let fallbackYahooAfterMassive = 0;
let upstreamSkippedClosedSession = 0;
let killSwitchSkips = 0;
let circuitOpens = 0;
let circuitOpenUntilMs: number | null = null;

let latencyCount = 0;
let latencySum = 0;
let latencyMin: number | null = null;
let latencyMax: number | null = null;

let freshnessCount = 0;
let freshnessSum = 0;
let freshnessMin: number | null = null;
let freshnessMax: number | null = null;

function bumpStatus(bucket: YahooHttpStatusBucket) {
  byStatus[bucket] = (byStatus[bucket] ?? 0) + 1;
}

export function yahooMetricsRecordRequest(args: {
  symbol: string;
  ok: boolean;
  statusBucket: YahooHttpStatusBucket;
  latencyMs: number | null;
  httpStatus?: number | null;
}): void {
  requests += 1;
  const sym = args.symbol.trim().toUpperCase();
  if (sym) symbols.add(sym);
  bumpStatus(args.statusBucket);

  if (args.httpStatus === 429) http429 += 1;
  if (args.httpStatus === 403) http403 += 1;

  if (args.ok) successes += 1;
  else failures += 1;

  if (args.latencyMs != null && Number.isFinite(args.latencyMs) && args.latencyMs >= 0) {
    const ms = Math.round(args.latencyMs);
    latencyCount += 1;
    latencySum += ms;
    latencyMin = latencyMin == null ? ms : Math.min(latencyMin, ms);
    latencyMax = latencyMax == null ? ms : Math.max(latencyMax, ms);
  }
}

export function yahooMetricsRecordCacheHit(): void {
  cacheHits += 1;
}

export function yahooMetricsRecordCacheMiss(): void {
  cacheMisses += 1;
}

export function yahooMetricsRecordNegativeCacheHit(): void {
  negativeCacheHits += 1;
}

export function yahooMetricsRecordLastGoodServed(): void {
  lastGoodServed += 1;
}

export function yahooMetricsRecordMassiveTip(): void {
  fallbackMassiveTips += 1;
}

export function yahooMetricsRecordYahooAfterMassive(): void {
  fallbackYahooAfterMassive += 1;
}

export function yahooMetricsRecordSkippedClosedSession(): void {
  upstreamSkippedClosedSession += 1;
}

export function yahooMetricsRecordKillSwitchSkip(): void {
  killSwitchSkips += 1;
}

export function yahooMetricsRecordCircuitOpen(untilMs: number): void {
  circuitOpens += 1;
  circuitOpenUntilMs = untilMs;
}

export function yahooMetricsClearCircuit(): void {
  circuitOpenUntilMs = null;
}

export function yahooMetricsRecordFreshness(ageSec: number): void {
  if (!Number.isFinite(ageSec) || ageSec < 0) return;
  const v = Math.round(ageSec);
  freshnessCount += 1;
  freshnessSum += v;
  freshnessMin = freshnessMin == null ? v : Math.min(freshnessMin, v);
  freshnessMax = freshnessMax == null ? v : Math.max(freshnessMax, v);
}

export function getYahooMetricsSnapshot(): YahooMetricsSnapshot {
  const now = Date.now();
  const successRate = requests > 0 ? successes / requests : null;
  const failureRate = requests > 0 ? failures / requests : null;
  const sample = [...symbols].sort().slice(0, 40);
  return {
    at: new Date(now).toISOString(),
    instanceStartedAt: new Date(startedAt).toISOString(),
    requests,
    successes,
    failures,
    successRate,
    failureRate,
    http429,
    http403,
    cacheHits,
    cacheMisses,
    negativeCacheHits,
    lastGoodServed,
    fallbackMassiveTips,
    fallbackYahooAfterMassive,
    upstreamSkippedClosedSession,
    killSwitchSkips,
    circuitOpens,
    circuitOpen: circuitOpenUntilMs != null && now < circuitOpenUntilMs,
    circuitOpenUntilMs,
    uniqueSymbols: symbols.size,
    symbolsSample: sample,
    latencyMs: {
      count: latencyCount,
      sum: latencySum,
      min: latencyMin,
      max: latencyMax,
      avg: latencyCount > 0 ? latencySum / latencyCount : null,
    },
    freshnessSec: {
      count: freshnessCount,
      sum: freshnessSum,
      min: freshnessMin,
      max: freshnessMax,
      avg: freshnessCount > 0 ? freshnessSum / freshnessCount : null,
    },
    byStatus: { ...byStatus },
  };
}

/** Test helper */
export function resetYahooMetricsForTests(): void {
  for (const k of Object.keys(byStatus)) delete byStatus[k];
  symbols.clear();
  requests = 0;
  successes = 0;
  failures = 0;
  http429 = 0;
  http403 = 0;
  cacheHits = 0;
  cacheMisses = 0;
  negativeCacheHits = 0;
  lastGoodServed = 0;
  fallbackMassiveTips = 0;
  fallbackYahooAfterMassive = 0;
  upstreamSkippedClosedSession = 0;
  killSwitchSkips = 0;
  circuitOpens = 0;
  circuitOpenUntilMs = null;
  latencyCount = 0;
  latencySum = 0;
  latencyMin = null;
  latencyMax = null;
  freshnessCount = 0;
  freshnessSum = 0;
  freshnessMin = null;
  freshnessMax = null;
}
