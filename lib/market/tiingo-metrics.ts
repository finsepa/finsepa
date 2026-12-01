/**
 * Process-local Tiingo 24x5 metrics (Vercel instance scope).
 * Read via ops: GET /api/ops/[slug]/tiingo-metrics
 */

import { logTiingoQuotaEvent } from "@/lib/market/tiingo-structured-log";

export type TiingoHttpStatusBucket =
  | "ok"
  | "http_401"
  | "http_403"
  | "http_429"
  | "http_4xx"
  | "http_5xx"
  | "timeout"
  | "network"
  | "circuit_open"
  | "parse"
  | "empty"
  | "kill_switch"
  | "unsupported";

export type TiingoQuotaThresholdPct = 50 | 75 | 90;
export type TiingoQuotaKind = "hourly_requests" | "monthly_bytes";

export type TiingoQuotaAlert = {
  kind: TiingoQuotaKind;
  thresholdPct: TiingoQuotaThresholdPct;
  usagePct: number;
  used: number;
  limit: number;
  firedAt: string;
};

export type TiingoQuotaSnapshot = {
  /** Account hourly request ceiling (default 20_000; override TIINGO_QUOTA_REQUESTS_PER_HOUR). */
  hourlyRequestLimit: number;
  /** Rolling 60m upstream request count on this instance. */
  hourlyRequestsUsed: number;
  hourlyRequestsPct: number | null;
  /** Account monthly bandwidth ceiling in bytes (default 100 GiB; TIINGO_QUOTA_BYTES_PER_MONTH). */
  monthlyBytesLimit: number;
  /** Bytes observed on this instance since start. */
  instanceBytesIn: number;
  /** Extrapolated monthly bytes from instance throughput (best-effort on serverless). */
  projectedMonthlyBytes: number;
  projectedMonthlyBytesPct: number | null;
  thresholdsPct: readonly TiingoQuotaThresholdPct[];
  alerts: TiingoQuotaAlert[];
};

export type TiingoMetricsSnapshot = {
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
  batchRequests: number;
  batchTickersRequested: number;
  batchTickersReturned: number;
  batchCacheHits: number;
  bytesIn: number;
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
  quota: TiingoQuotaSnapshot;
};

const startedAt = Date.now();
const byStatus: Record<string, number> = {};
const symbols = new Set<string>();
const QUOTA_THRESHOLDS = [50, 75, 90] as const satisfies readonly TiingoQuotaThresholdPct[];
const HOUR_MS = 3_600_000;
const MONTH_MS = 30 * 24 * HOUR_MS;
const DEFAULT_HOURLY_REQUEST_LIMIT = 20_000;
const DEFAULT_MONTHLY_BYTES_LIMIT = 100 * 1024 * 1024 * 1024; // 100 GiB

let requests = 0;
let successes = 0;
let failures = 0;
let http429 = 0;
let http403 = 0;
let cacheHits = 0;
let cacheMisses = 0;
let negativeCacheHits = 0;
let lastGoodServed = 0;
let batchRequests = 0;
let batchTickersRequested = 0;
let batchTickersReturned = 0;
let batchCacheHits = 0;
let bytesIn = 0;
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

/** Rolling timestamps of upstream requests (for hourly quota). */
const requestTimesMs: number[] = [];
/** Rolling {atMs, bytes} for bandwidth projection. */
const byteSamples: { atMs: number; bytes: number }[] = [];
const firedQuotaKeys = new Set<string>();
const quotaAlerts: TiingoQuotaAlert[] = [];

function bumpStatus(bucket: TiingoHttpStatusBucket) {
  byStatus[bucket] = (byStatus[bucket] ?? 0) + 1;
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw?.trim()) return fallback;
  const n = Number(raw.trim().replace(/_/g, ""));
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

function parseBytesLimit(raw: string | undefined, fallback: number): number {
  if (!raw?.trim()) return fallback;
  const s = raw.trim().toUpperCase().replace(/_/g, "").replace(/\s+/g, "");
  const m = /^(\d+(?:\.\d+)?)(B|KB|MB|GB|GIB|TB|TIB)?$/.exec(s);
  if (!m) return fallback;
  const n = Number(m[1]);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  const unit = m[2] ?? "B";
  const mult =
    unit === "KB"
      ? 1024
      : unit === "MB"
        ? 1024 ** 2
        : unit === "GB" || unit === "GIB"
          ? 1024 ** 3
          : unit === "TB" || unit === "TIB"
            ? 1024 ** 4
            : 1;
  return Math.floor(n * mult);
}

function hourlyRequestLimit(): number {
  return parsePositiveInt(process.env.TIINGO_QUOTA_REQUESTS_PER_HOUR, DEFAULT_HOURLY_REQUEST_LIMIT);
}

function monthlyBytesLimit(): number {
  return parseBytesLimit(process.env.TIINGO_QUOTA_BYTES_PER_MONTH, DEFAULT_MONTHLY_BYTES_LIMIT);
}

function pruneRequestWindow(now: number): void {
  while (requestTimesMs.length > 0 && now - requestTimesMs[0]! > HOUR_MS) {
    requestTimesMs.shift();
  }
  while (byteSamples.length > 0 && now - byteSamples[0]!.atMs > HOUR_MS) {
    byteSamples.shift();
  }
}

function maybeFireQuota(
  kind: TiingoQuotaKind,
  thresholdPct: TiingoQuotaThresholdPct,
  usagePct: number,
  used: number,
  limit: number,
  now: number,
): void {
  if (usagePct < thresholdPct) return;
  const key = `${kind}:${thresholdPct}`;
  if (firedQuotaKeys.has(key)) return;
  firedQuotaKeys.add(key);
  const alert: TiingoQuotaAlert = {
    kind,
    thresholdPct,
    usagePct: Math.round(usagePct * 10) / 10,
    used,
    limit,
    firedAt: new Date(now).toISOString(),
  };
  quotaAlerts.push(alert);
  logTiingoQuotaEvent({
    kind,
    thresholdPct,
    usagePct: alert.usagePct,
    used,
    limit,
  });
}

function evaluateQuota(now: number = Date.now()): TiingoQuotaSnapshot {
  pruneRequestWindow(now);
  const hourlyLimit = hourlyRequestLimit();
  const monthlyLimit = monthlyBytesLimit();
  const hourlyUsed = requestTimesMs.length;
  const hourlyPct = hourlyLimit > 0 ? (hourlyUsed / hourlyLimit) * 100 : null;

  // Project monthly bandwidth from rolling 60m bytes × hours/month (stable vs short uptime).
  const hourlyBytes = byteSamples.reduce((s, b) => s + b.bytes, 0);
  const projectedMonthly = hourlyBytes * (MONTH_MS / HOUR_MS);
  const monthlyPct = monthlyLimit > 0 ? (projectedMonthly / monthlyLimit) * 100 : null;

  if (hourlyPct != null) {
    for (const t of QUOTA_THRESHOLDS) {
      maybeFireQuota("hourly_requests", t, hourlyPct, hourlyUsed, hourlyLimit, now);
    }
  }
  if (monthlyPct != null) {
    for (const t of QUOTA_THRESHOLDS) {
      maybeFireQuota("monthly_bytes", t, monthlyPct, Math.round(projectedMonthly), monthlyLimit, now);
    }
  }

  return {
    hourlyRequestLimit: hourlyLimit,
    hourlyRequestsUsed: hourlyUsed,
    hourlyRequestsPct: hourlyPct == null ? null : Math.round(hourlyPct * 10) / 10,
    monthlyBytesLimit: monthlyLimit,
    instanceBytesIn: bytesIn,
    projectedMonthlyBytes: Math.round(projectedMonthly),
    projectedMonthlyBytesPct: monthlyPct == null ? null : Math.round(monthlyPct * 10) / 10,
    thresholdsPct: QUOTA_THRESHOLDS,
    alerts: [...quotaAlerts],
  };
}

function noteUpstreamRequestForQuota(now: number = Date.now(), bytes: number = 0): void {
  requestTimesMs.push(now);
  if (bytes > 0) byteSamples.push({ atMs: now, bytes });
  pruneRequestWindow(now);
  evaluateQuota(now);
}

export function tiingoMetricsRecordRequest(args: {
  symbol?: string | null;
  ok: boolean;
  statusBucket: TiingoHttpStatusBucket;
  latencyMs: number | null;
  httpStatus?: number | null;
  bytes?: number | null;
}): void {
  requests += 1;
  const sym = args.symbol?.trim().toUpperCase();
  if (sym) symbols.add(sym);
  bumpStatus(args.statusBucket);

  if (args.httpStatus === 429) http429 += 1;
  if (args.httpStatus === 403) http403 += 1;
  if (args.bytes != null && Number.isFinite(args.bytes) && args.bytes > 0) {
    bytesIn += Math.round(args.bytes);
  }

  if (args.ok) successes += 1;
  else failures += 1;

  // Kill-switch / circuit skips are not upstream quota burn — only count real attempts.
  if (args.statusBucket !== "kill_switch" && args.statusBucket !== "circuit_open" && args.statusBucket !== "unsupported") {
    const b =
      args.bytes != null && Number.isFinite(args.bytes) && args.bytes > 0 ? Math.round(args.bytes) : 0;
    noteUpstreamRequestForQuota(Date.now(), b);
  }

  if (args.latencyMs != null && Number.isFinite(args.latencyMs) && args.latencyMs >= 0) {
    const ms = Math.round(args.latencyMs);
    latencyCount += 1;
    latencySum += ms;
    latencyMin = latencyMin == null ? ms : Math.min(latencyMin, ms);
    latencyMax = latencyMax == null ? ms : Math.max(latencyMax, ms);
  }
}

export function tiingoMetricsRecordCacheHit(): void {
  cacheHits += 1;
}

export function tiingoMetricsRecordCacheMiss(): void {
  cacheMisses += 1;
}

export function tiingoMetricsRecordNegativeCacheHit(): void {
  negativeCacheHits += 1;
}

export function tiingoMetricsRecordLastGoodServed(): void {
  lastGoodServed += 1;
}

export function tiingoMetricsRecordBatch(args: {
  requested: number;
  returned: number;
  cacheHits: number;
}): void {
  batchRequests += 1;
  batchTickersRequested += Math.max(0, args.requested);
  batchTickersReturned += Math.max(0, args.returned);
  batchCacheHits += Math.max(0, args.cacheHits);
}

export function tiingoMetricsRecordKillSwitchSkip(): void {
  killSwitchSkips += 1;
  bumpStatus("kill_switch");
}

export function tiingoMetricsRecordCircuitOpen(untilMs: number): void {
  circuitOpens += 1;
  circuitOpenUntilMs = untilMs;
}

export function tiingoMetricsClearCircuit(): void {
  circuitOpenUntilMs = null;
}

export function tiingoMetricsRecordFreshness(ageSec: number): void {
  if (!Number.isFinite(ageSec) || ageSec < 0) return;
  const v = Math.round(ageSec);
  freshnessCount += 1;
  freshnessSum += v;
  freshnessMin = freshnessMin == null ? v : Math.min(freshnessMin, v);
  freshnessMax = freshnessMax == null ? v : Math.max(freshnessMax, v);
}

export function getTiingoMetricsSnapshot(): TiingoMetricsSnapshot {
  const now = Date.now();
  return {
    at: new Date(now).toISOString(),
    instanceStartedAt: new Date(startedAt).toISOString(),
    requests,
    successes,
    failures,
    successRate: requests > 0 ? successes / requests : null,
    failureRate: requests > 0 ? failures / requests : null,
    http429,
    http403,
    cacheHits,
    cacheMisses,
    negativeCacheHits,
    lastGoodServed,
    batchRequests,
    batchTickersRequested,
    batchTickersReturned,
    batchCacheHits,
    bytesIn,
    killSwitchSkips,
    circuitOpens,
    circuitOpen: circuitOpenUntilMs != null && now < circuitOpenUntilMs,
    circuitOpenUntilMs,
    uniqueSymbols: symbols.size,
    symbolsSample: [...symbols].sort().slice(0, 40),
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
    quota: evaluateQuota(now),
  };
}

export function resetTiingoMetricsForTests(): void {
  for (const k of Object.keys(byStatus)) delete byStatus[k];
  symbols.clear();
  requestTimesMs.length = 0;
  byteSamples.length = 0;
  firedQuotaKeys.clear();
  quotaAlerts.length = 0;
  requests = 0;
  successes = 0;
  failures = 0;
  http429 = 0;
  http403 = 0;
  cacheHits = 0;
  cacheMisses = 0;
  negativeCacheHits = 0;
  lastGoodServed = 0;
  batchRequests = 0;
  batchTickersRequested = 0;
  batchTickersReturned = 0;
  batchCacheHits = 0;
  bytesIn = 0;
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
