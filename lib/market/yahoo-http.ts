import {
  yahooMetricsClearCircuit,
  yahooMetricsRecordCacheHit,
  yahooMetricsRecordCacheMiss,
  yahooMetricsRecordCircuitOpen,
  yahooMetricsRecordLastGoodServed,
  yahooMetricsRecordNegativeCacheHit,
  yahooMetricsRecordRequest,
  type YahooHttpStatusBucket,
} from "@/lib/market/yahoo-metrics";
import { logYahooHttpEvent } from "@/lib/market/yahoo-structured-log";

export type YahooChartRange = "1d" | "5d";

export type YahooHttpJsonResult = {
  ok: boolean;
  status: number | null;
  json: unknown | null;
  /** Served from negative-cache miss path with last successful body. */
  stale: boolean;
  fromCache: boolean;
  latencyMs: number | null;
  errorBucket: YahooHttpStatusBucket | null;
};

type NegEntry = { untilMs: number; status: number | null; bucket: YahooHttpStatusBucket };
type LastGoodEntry = { atMs: number; json: unknown };

const DEFAULT_TIMEOUT_MS = 4_000;
const DEFAULT_MAX_CONCURRENCY = 8;
const NEG_CACHE_DEFAULT_MS = 8_000;
const NEG_CACHE_429_CAP_MS = 60_000;
const CIRCUIT_FAIL_THRESHOLD = 5;
const CIRCUIT_COOLDOWN_MS = 30_000;
const LAST_GOOD_MAX_AGE_MS = 15 * 60_000;
/** Cap process-local maps (same order as sharedLiveCache). */
const MAX_MAP_ENTRIES = 400;

const inflight = new Map<string, Promise<YahooHttpJsonResult>>();
const negativeCache = new Map<string, NegEntry>();
const lastGood = new Map<string, LastGoodEntry>();

let consecutiveHardFailures = 0;
let circuitOpenUntilMs = 0;
let active = 0;
const waitQueue: Array<() => void> = [];

function evictOldestMapEntry<T extends { atMs?: number; untilMs?: number }>(map: Map<string, T>) {
  if (map.size <= MAX_MAP_ENTRIES) return;
  let oldestKey: string | null = null;
  let oldestAt = Infinity;
  for (const [key, entry] of map) {
    const at = entry.atMs ?? entry.untilMs ?? 0;
    if (at < oldestAt) {
      oldestAt = at;
      oldestKey = key;
    }
  }
  if (oldestKey) map.delete(oldestKey);
}

function setLastGood(key: string, json: unknown) {
  lastGood.set(key, { atMs: Date.now(), json });
  evictOldestMapEntry(lastGood);
}

function setNegative(key: string, entry: NegEntry) {
  negativeCache.set(key, entry);
  evictOldestMapEntry(negativeCache);
}

function maxConcurrency(): number {
  const raw = Number(process.env.YAHOO_HTTP_MAX_CONCURRENCY ?? DEFAULT_MAX_CONCURRENCY);
  if (!Number.isFinite(raw) || raw < 1) return DEFAULT_MAX_CONCURRENCY;
  return Math.min(32, Math.floor(raw));
}

function jitterMs(base: number): number {
  const spread = Math.max(50, Math.floor(base * 0.25));
  return base + Math.floor(Math.random() * spread);
}

async function withConcurrency<T>(fn: () => Promise<T>): Promise<T> {
  const limit = maxConcurrency();
  if (active >= limit) {
    await new Promise<void>((resolve) => waitQueue.push(resolve));
  }
  active += 1;
  try {
    return await fn();
  } finally {
    active -= 1;
    const next = waitQueue.shift();
    if (next) next();
  }
}

function chartUrl(yahooSymbol: string, range: YahooChartRange): string {
  return (
    `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yahooSymbol)}` +
    `?interval=1m&range=${range}&includePrePost=true`
  );
}

function cacheKey(yahooSymbol: string, range: YahooChartRange): string {
  return `yahoo-chart|${range}|${yahooSymbol.trim().toUpperCase()}`;
}

function parseRetryAfterMs(res: Response, fallbackMs: number): number {
  const raw = res.headers.get("retry-after");
  if (!raw) return fallbackMs;
  const asInt = Number(raw);
  if (Number.isFinite(asInt) && asInt >= 0) return Math.min(NEG_CACHE_429_CAP_MS, asInt * 1000);
  const when = Date.parse(raw);
  if (Number.isFinite(when)) {
    return Math.min(NEG_CACHE_429_CAP_MS, Math.max(0, when - Date.now()));
  }
  return fallbackMs;
}

function statusBucket(status: number | null, kind: "http" | "timeout" | "network" | "circuit"): YahooHttpStatusBucket {
  if (kind === "timeout") return "timeout";
  if (kind === "network") return "network";
  if (kind === "circuit") return "circuit_open";
  if (status === 403) return "http_403";
  if (status === 429) return "http_429";
  if (status != null && status >= 500) return "http_5xx";
  if (status != null && status >= 400) return "http_4xx";
  return "empty";
}

function noteHardFailure(untilMs: number) {
  consecutiveHardFailures += 1;
  if (consecutiveHardFailures >= CIRCUIT_FAIL_THRESHOLD) {
    circuitOpenUntilMs = Math.max(circuitOpenUntilMs, untilMs, Date.now() + CIRCUIT_COOLDOWN_MS);
    yahooMetricsRecordCircuitOpen(circuitOpenUntilMs);
  }
}

function noteSuccess() {
  consecutiveHardFailures = 0;
  if (circuitOpenUntilMs > 0 && Date.now() >= circuitOpenUntilMs) {
    circuitOpenUntilMs = 0;
    yahooMetricsClearCircuit();
  }
}

function serveLastGood(key: string, symbol: string, latencyMs: number | null, bucket: YahooHttpStatusBucket): YahooHttpJsonResult | null {
  const hit = lastGood.get(key);
  if (!hit) return null;
  if (Date.now() - hit.atMs > LAST_GOOD_MAX_AGE_MS) return null;
  yahooMetricsRecordLastGoodServed();
  yahooMetricsRecordRequest({
    symbol,
    ok: false,
    statusBucket: bucket,
    latencyMs,
    httpStatus: null,
  });
  return {
    ok: true,
    status: null,
    json: hit.json,
    stale: true,
    fromCache: true,
    latencyMs,
    errorBucket: bucket,
  };
}

async function fetchYahooChartJsonUncached(
  yahooSymbol: string,
  range: YahooChartRange,
  timeoutMs: number,
): Promise<YahooHttpJsonResult> {
  const sym = yahooSymbol.trim();
  const key = cacheKey(sym, range);
  const now = Date.now();

  if (circuitOpenUntilMs > now) {
    const stale = serveLastGood(key, sym, null, "circuit_open");
    if (stale) return stale;
    yahooMetricsRecordRequest({
      symbol: sym,
      ok: false,
      statusBucket: "circuit_open",
      latencyMs: null,
    });
    return {
      ok: false,
      status: null,
      json: null,
      stale: false,
      fromCache: false,
      latencyMs: null,
      errorBucket: "circuit_open",
    };
  }

  const neg = negativeCache.get(key);
  if (neg && neg.untilMs > now) {
    yahooMetricsRecordNegativeCacheHit();
    const stale = serveLastGood(key, sym, null, neg.bucket);
    if (stale) return stale;
    yahooMetricsRecordRequest({
      symbol: sym,
      ok: false,
      statusBucket: neg.bucket,
      latencyMs: null,
      httpStatus: neg.status,
    });
    return {
      ok: false,
      status: neg.status,
      json: null,
      stale: false,
      fromCache: true,
      latencyMs: null,
      errorBucket: neg.bucket,
    };
  }

  return withConcurrency(async () => {
    const url = chartUrl(sym, range);
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    const t0 = Date.now();
    try {
      const res = await fetch(url, {
        signal: ac.signal,
        cache: "no-store",
        headers: {
          Accept: "application/json",
          "User-Agent": "Mozilla/5.0 (compatible; Finsepa/1.0)",
        },
      });
      const latencyMs = Date.now() - t0;

      if (res.status === 429 || res.status === 403) {
        const backoff = jitterMs(
          res.status === 429
            ? parseRetryAfterMs(res, NEG_CACHE_DEFAULT_MS * 2)
            : CIRCUIT_COOLDOWN_MS,
        );
        const until = Date.now() + backoff;
        const bucket = statusBucket(res.status, "http");
        setNegative(key, { untilMs: until, status: res.status, bucket });
        noteHardFailure(until);
        // Access denied / rate limited — stop hammering this symbol (and feed circuit).
        const stale = serveLastGood(key, sym, latencyMs, bucket);
        if (stale) return stale;
        yahooMetricsRecordRequest({
          symbol: sym,
          ok: false,
          statusBucket: bucket,
          latencyMs,
          httpStatus: res.status,
        });
        return {
          ok: false,
          status: res.status,
          json: null,
          stale: false,
          fromCache: false,
          latencyMs,
          errorBucket: bucket,
        };
      }

      if (!res.ok) {
        const bucket = statusBucket(res.status, "http");
        const until = Date.now() + jitterMs(NEG_CACHE_DEFAULT_MS);
        setNegative(key, { untilMs: until, status: res.status, bucket });
        if (res.status >= 500) noteHardFailure(until);
        const stale = serveLastGood(key, sym, latencyMs, bucket);
        if (stale) return stale;
        yahooMetricsRecordRequest({
          symbol: sym,
          ok: false,
          statusBucket: bucket,
          latencyMs,
          httpStatus: res.status,
        });
        return {
          ok: false,
          status: res.status,
          json: null,
          stale: false,
          fromCache: false,
          latencyMs,
          errorBucket: bucket,
        };
      }

      let json: unknown;
      try {
        json = await res.json();
      } catch {
        const bucket: YahooHttpStatusBucket = "parse";
        setNegative(key, {
          untilMs: Date.now() + jitterMs(NEG_CACHE_DEFAULT_MS),
          status: res.status,
          bucket,
        });
        const stale = serveLastGood(key, sym, latencyMs, bucket);
        if (stale) return stale;
        yahooMetricsRecordRequest({
          symbol: sym,
          ok: false,
          statusBucket: bucket,
          latencyMs,
          httpStatus: res.status,
        });
        return {
          ok: false,
          status: res.status,
          json: null,
          stale: false,
          fromCache: false,
          latencyMs,
          errorBucket: bucket,
        };
      }

      const chartErr = (json as { chart?: { error?: unknown } })?.chart?.error;
      if (chartErr) {
        const bucket: YahooHttpStatusBucket = "empty";
        setNegative(key, {
          untilMs: Date.now() + jitterMs(NEG_CACHE_DEFAULT_MS),
          status: res.status,
          bucket,
        });
        const stale = serveLastGood(key, sym, latencyMs, bucket);
        if (stale) return stale;
        yahooMetricsRecordRequest({
          symbol: sym,
          ok: false,
          statusBucket: bucket,
          latencyMs,
          httpStatus: res.status,
        });
        return {
          ok: false,
          status: res.status,
          json: null,
          stale: false,
          fromCache: false,
          latencyMs,
          errorBucket: bucket,
        };
      }

      noteSuccess();
      negativeCache.delete(key);
      setLastGood(key, json);
      yahooMetricsRecordRequest({
        symbol: sym,
        ok: true,
        statusBucket: "ok",
        latencyMs,
        httpStatus: res.status,
      });
      return {
        ok: true,
        status: res.status,
        json,
        stale: false,
        fromCache: false,
        latencyMs,
        errorBucket: null,
      };
    } catch (err) {
      const latencyMs = Date.now() - t0;
      const aborted = err instanceof Error && err.name === "AbortError";
      const bucket = statusBucket(null, aborted ? "timeout" : "network");
      const until = Date.now() + jitterMs(NEG_CACHE_DEFAULT_MS);
      setNegative(key, { untilMs: until, status: null, bucket });
      noteHardFailure(until);
      const stale = serveLastGood(key, sym, latencyMs, bucket);
      if (stale) return stale;
      yahooMetricsRecordRequest({
        symbol: sym,
        ok: false,
        statusBucket: bucket,
        latencyMs,
      });
      return {
        ok: false,
        status: null,
        json: null,
        stale: false,
        fromCache: false,
        latencyMs,
        errorBucket: bucket,
      };
    } finally {
      clearTimeout(timer);
    }
  });
}

/**
 * Yahoo chart JSON with single-flight, concurrency cap, negative cache, circuit breaker,
 * and last-good stale fallback. Tip + extended-hours share the same `1d` key.
 */
export async function fetchYahooChartHttp(
  yahooSymbol: string,
  range: YahooChartRange,
  opts?: { timeoutMs?: number },
): Promise<YahooHttpJsonResult> {
  const sym = yahooSymbol.trim();
  if (!sym) {
    return {
      ok: false,
      status: null,
      json: null,
      stale: false,
      fromCache: false,
      latencyMs: null,
      errorBucket: "empty",
    };
  }

  const key = cacheKey(sym, range);
  const existing = inflight.get(key);
  if (existing) {
    yahooMetricsRecordCacheHit();
    const shared = await existing;
    return { ...shared, fromCache: true };
  }

  yahooMetricsRecordCacheMiss();
  const timeoutMs = opts?.timeoutMs ?? (range === "5d" ? 6_000 : DEFAULT_TIMEOUT_MS);
  const promise = fetchYahooChartJsonUncached(sym, range, timeoutMs)
    .then((res) => {
      logYahooHttpEvent({
        ok: res.ok,
        stale: res.stale,
        fromCache: res.fromCache,
        status: res.status,
        bucket: res.errorBucket ?? (res.ok ? "ok" : null),
        range,
        latencyMs: res.latencyMs,
        symbol: sym,
        killSwitch: false,
      });
      return res;
    })
    .finally(() => {
      inflight.delete(key);
    });
  inflight.set(key, promise);
  return promise;
}

/** Test helpers */
export function resetYahooHttpStateForTests(): void {
  inflight.clear();
  negativeCache.clear();
  lastGood.clear();
  consecutiveHardFailures = 0;
  circuitOpenUntilMs = 0;
  active = 0;
  waitQueue.length = 0;
}

export function seedYahooLastGoodForTests(yahooSymbol: string, range: YahooChartRange, json: unknown): void {
  lastGood.set(cacheKey(yahooSymbol, range), { atMs: Date.now(), json });
}
