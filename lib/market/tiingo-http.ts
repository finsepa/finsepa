/**
 * Tiingo 24x5 Consolidated Real-time HTTP — mirrors yahoo-http reliability patterns:
 * single-flight, concurrency cap, negative cache, circuit breaker, last-good, bounded maps.
 * Native batch snapshots (≤80 tickers) count as one upstream request.
 *
 * @see https://www.tiingo.com/documentation/equity-realtime-stock-data
 */

import type { EquityProviderRoutingOptions } from "@/lib/market/instrument-identity";
import { tiingoSymbolForEquity } from "@/lib/market/tiingo-equity-symbol";
import {
  tiingoMetricsClearCircuit,
  tiingoMetricsRecordBatch,
  tiingoMetricsRecordCacheHit,
  tiingoMetricsRecordCacheMiss,
  tiingoMetricsRecordCircuitOpen,
  tiingoMetricsRecordFreshness,
  tiingoMetricsRecordKillSwitchSkip,
  tiingoMetricsRecordLastGoodServed,
  tiingoMetricsRecordNegativeCacheHit,
  tiingoMetricsRecordRequest,
  type TiingoHttpStatusBucket,
} from "@/lib/market/tiingo-metrics";
import { logTiingoHttpEvent } from "@/lib/market/tiingo-structured-log";

function getTiingoApiKey(): string | undefined {
  const v = process.env.TIINGO_API_KEY?.trim();
  return v || undefined;
}

/** Test override — null = use runtime controls / NODE_ENV=test default enabled. */
let testUpstreamEnabled: boolean | null = null;

export function setTiingoUpstreamEnabledForTests(enabled: boolean | null): void {
  testUpstreamEnabled = enabled;
}

/**
 * Central kill switch for every Tiingo upstream call.
 * Callers may also check earlier; this is the last gate before HTTP.
 */
async function tiingoUpstreamAllowed(symbol: string | null, kind: "batch" | "bars" | "snapshot"): Promise<boolean> {
  if (testUpstreamEnabled != null) {
    if (!testUpstreamEnabled) {
      tiingoMetricsRecordKillSwitchSkip();
      logTiingoHttpEvent({
        ok: false,
        stale: false,
        fromCache: false,
        status: null,
        bucket: "kill_switch",
        kind,
        latencyMs: null,
        bytes: null,
        symbol,
        tickerCount: 0,
        killSwitch: true,
      });
    }
    return testUpstreamEnabled;
  }
  if (process.env.NODE_ENV === "test") return true;
  try {
    const { isTiingoUpstreamEnabled } = await import("@/lib/market/provider-runtime-controls");
    const ok = await isTiingoUpstreamEnabled();
    if (!ok) {
      tiingoMetricsRecordKillSwitchSkip();
      logTiingoHttpEvent({
        ok: false,
        stale: false,
        fromCache: false,
        status: null,
        bucket: "kill_switch",
        kind,
        latencyMs: null,
        bytes: null,
        symbol,
        tickerCount: 0,
        killSwitch: true,
      });
    }
    return ok;
  } catch {
    tiingoMetricsRecordKillSwitchSkip();
    return false;
  }
}

/** Align with Finsepa live-quotes batch cap. */
export const TIINGO_SNAPSHOT_MAX_BATCH = 80;

export type TiingoSnapshotQuote = {
  /** Tiingo ticker (e.g. AAPL). */
  tiingoSymbol: string;
  /** Finsepa/EODHD-style symbol when known. */
  finsepaSymbol: string;
  /** Derived reference (`tngoLast`) — not SIP last trade. */
  price: number;
  previousClose: number | null;
  quotedAtSec: number;
  /** True when the upstream row had no usable event time and `quotedAtSec` is fetch time. */
  quotedAtInferred?: true;
  stale: boolean;
};

export type Tiingo1mBar = {
  time: number;
  open: number | null;
  high: number | null;
  low: number | null;
  close: number;
  volume: number | null;
};

type TiingoIntradayRow = {
  ticker?: string;
  timestamp?: string | null;
  tngoLast?: number | null;
  prevClose?: number | null;
};

type TipCacheEntry = { atMs: number; quote: TiingoSnapshotQuote };
type NegEntry = { untilMs: number; status: number | null; bucket: TiingoHttpStatusBucket };
type LastGoodTip = { atMs: number; quote: TiingoSnapshotQuote };
type LastGoodBars = { atMs: number; bars: Tiingo1mBar[] };
/** Soft bars store shared by tip 1D line + chart/candle paths (per Tiingo symbol). */
type BarsSoftEntry = { atMs: number; bars: Tiingo1mBar[]; rangeDays: number };

const DEFAULT_TIMEOUT_MS = 4_000;
const BARS_TIMEOUT_MS = 8_000;
const DEFAULT_MAX_CONCURRENCY = 8;
const NEG_CACHE_DEFAULT_MS = 8_000;
const NEG_CACHE_429_CAP_MS = 60_000;
const CIRCUIT_FAIL_THRESHOLD = 5;
const CIRCUIT_COOLDOWN_MS = 30_000;
const LAST_GOOD_MAX_AGE_MS = 15 * 60_000;
const TIP_CACHE_TTL_MS = 15_000;
/** Align with {@link REVALIDATE_STOCK_1D_LIVE_CHART} (~30s) — avoid full 5d re-download each poll. */
const BARS_SOFT_TTL_MS = 30_000;
/** Tiingo documents a max of ~10k rows per intraday prices response. */
export const TIINGO_INTRADAY_MAX_ROWS = 10_000;
const MAX_MAP_ENTRIES = 400;

const tipCache = new Map<string, TipCacheEntry>();
const tipInflight = new Map<string, Promise<TiingoSnapshotQuote | null>>();
const batchInflight = new Map<string, Promise<Map<string, TiingoSnapshotQuote>>>();
const barsInflight = new Map<string, Promise<Tiingo1mBar[]>>();
const negativeCache = new Map<string, NegEntry>();
const lastGoodTip = new Map<string, LastGoodTip>();
const lastGoodBars = new Map<string, LastGoodBars>();
const barsSoftCache = new Map<string, BarsSoftEntry>();

let consecutiveHardFailures = 0;
let circuitOpenUntilMs = 0;
let active = 0;
const waitQueue: Array<() => void> = [];

function positive(n: unknown): number | null {
  const v = typeof n === "string" || typeof n === "number" ? Number(n) : NaN;
  return Number.isFinite(v) && v > 0 ? v : null;
}

function quotedAtSecFromIso(raw: unknown, fallbackSec: number): number {
  if (typeof raw !== "string" || !raw.trim()) return fallbackSec;
  const ms = Date.parse(raw);
  if (!Number.isFinite(ms) || ms <= 0) return fallbackSec;
  return Math.floor(ms / 1000);
}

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

function maxConcurrency(): number {
  const raw = Number(process.env.TIINGO_HTTP_MAX_CONCURRENCY ?? DEFAULT_MAX_CONCURRENCY);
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

function noteHardFailure(untilMs: number) {
  consecutiveHardFailures += 1;
  if (consecutiveHardFailures >= CIRCUIT_FAIL_THRESHOLD) {
    circuitOpenUntilMs = Math.max(circuitOpenUntilMs, untilMs, Date.now() + CIRCUIT_COOLDOWN_MS);
    tiingoMetricsRecordCircuitOpen(circuitOpenUntilMs);
  }
}

function noteSuccess() {
  consecutiveHardFailures = 0;
  if (circuitOpenUntilMs > 0 && Date.now() >= circuitOpenUntilMs) {
    circuitOpenUntilMs = 0;
    tiingoMetricsClearCircuit();
  }
}

function statusBucket(status: number | null, kind: "http" | "timeout" | "network" | "circuit" | "parse"): TiingoHttpStatusBucket {
  if (kind === "timeout") return "timeout";
  if (kind === "network") return "network";
  if (kind === "circuit") return "circuit_open";
  if (kind === "parse") return "parse";
  if (status === 401) return "http_401";
  if (status === 403) return "http_403";
  if (status === 429) return "http_429";
  if (status != null && status >= 500) return "http_5xx";
  if (status != null && status >= 400) return "http_4xx";
  return "empty";
}

function parseRetryAfterMs(res: Response, fallbackMs: number): number {
  const raw = res.headers.get("retry-after");
  if (!raw) return fallbackMs;
  const asInt = Number(raw);
  if (Number.isFinite(asInt) && asInt >= 0) return Math.min(NEG_CACHE_429_CAP_MS, asInt * 1000);
  const when = Date.parse(raw);
  if (Number.isFinite(when)) return Math.min(NEG_CACHE_429_CAP_MS, Math.max(0, when - Date.now()));
  return fallbackMs;
}

function tipCacheKey(tiingoSymbol: string): string {
  return tiingoSymbol.trim().toUpperCase();
}

function getFreshTip(tiingoSymbol: string): TiingoSnapshotQuote | null {
  const hit = tipCache.get(tipCacheKey(tiingoSymbol));
  if (!hit) return null;
  if (Date.now() - hit.atMs > TIP_CACHE_TTL_MS) return null;
  return hit.quote;
}

function setTipCache(quote: TiingoSnapshotQuote) {
  tipCache.set(tipCacheKey(quote.tiingoSymbol), { atMs: Date.now(), quote });
  lastGoodTip.set(tipCacheKey(quote.tiingoSymbol), { atMs: Date.now(), quote: { ...quote, stale: true } });
  evictOldestMapEntry(tipCache);
  evictOldestMapEntry(lastGoodTip);
}

function serveLastGoodTip(tiingoSymbol: string): TiingoSnapshotQuote | null {
  const hit = lastGoodTip.get(tipCacheKey(tiingoSymbol));
  if (!hit) return null;
  if (Date.now() - hit.atMs > LAST_GOOD_MAX_AGE_MS) return null;
  tiingoMetricsRecordLastGoodServed();
  return { ...hit.quote, stale: true };
}

function normalizeFinsepaList(symbols: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of symbols) {
    const s = raw.trim().toUpperCase();
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out;
}

function rowToQuote(
  row: TiingoIntradayRow,
  finsepaSymbol: string,
  stale: boolean,
): TiingoSnapshotQuote | null {
  const tiingoSymbol = String(row.ticker ?? "").trim().toUpperCase();
  const price = positive(row.tngoLast);
  if (!tiingoSymbol || price == null) return null;
  const nowSec = Math.floor(Date.now() / 1000);
  const quotedAtSec = quotedAtSecFromIso(row.timestamp, nowSec);
  const quotedAtInferred = quotedAtSecFromIso(row.timestamp, -1) === -1;
  if (!stale) {
    tiingoMetricsRecordFreshness(Math.max(0, nowSec - quotedAtSec));
  }
  return {
    tiingoSymbol,
    finsepaSymbol: finsepaSymbol.trim().toUpperCase() || tiingoSymbol,
    price,
    previousClose: positive(row.prevClose),
    quotedAtSec,
    ...(quotedAtInferred ? { quotedAtInferred: true as const } : {}),
    stale,
  };
}

async function upstreamSnapshotBatch(
  tiingoSymbols: string[],
): Promise<{
  ok: boolean;
  status: number | null;
  rows: TiingoIntradayRow[];
  latencyMs: number;
  bytes: number;
  bucket: TiingoHttpStatusBucket;
}> {
  const key = getTiingoApiKey();
  if (!key) {
    return {
      ok: false,
      status: null,
      rows: [],
      latencyMs: 0,
      bytes: 0,
      bucket: "empty",
    };
  }

  const now = Date.now();
  if (circuitOpenUntilMs > now) {
    return {
      ok: false,
      status: null,
      rows: [],
      latencyMs: 0,
      bytes: 0,
      bucket: "circuit_open",
    };
  }

  const list = tiingoSymbols.map((s) => s.toLowerCase()).join(",");
  const url =
    `https://api.tiingo.com/tiingo/equity/intraday?tickers=${encodeURIComponent(list)}` +
    `&token=${encodeURIComponent(key)}`;

  return withConcurrency(async () => {
    const t0 = Date.now();
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), DEFAULT_TIMEOUT_MS);
    try {
      const res = await fetch(url, {
        signal: ac.signal,
        cache: "no-store",
        headers: { Accept: "application/json" },
      });
      const buf = Buffer.from(await res.arrayBuffer());
      const latencyMs = Date.now() - t0;
      const bytes = buf.length;

      if (res.status === 429 || res.status === 403 || res.status === 401) {
        const backoff = jitterMs(
          res.status === 429 ? parseRetryAfterMs(res, NEG_CACHE_DEFAULT_MS * 2) : CIRCUIT_COOLDOWN_MS,
        );
        noteHardFailure(Date.now() + backoff);
        const bucket = statusBucket(res.status, "http");
        return { ok: false, status: res.status, rows: [], latencyMs, bytes, bucket };
      }

      if (!res.ok) {
        if (res.status >= 500) noteHardFailure(Date.now() + jitterMs(NEG_CACHE_DEFAULT_MS));
        return {
          ok: false,
          status: res.status,
          rows: [],
          latencyMs,
          bytes,
          bucket: statusBucket(res.status, "http"),
        };
      }

      let json: unknown;
      try {
        json = JSON.parse(buf.toString("utf8"));
      } catch {
        return { ok: false, status: res.status, rows: [], latencyMs, bytes, bucket: "parse" };
      }

      const rows = Array.isArray(json) ? (json as TiingoIntradayRow[]) : [];
      noteSuccess();
      return { ok: true, status: res.status, rows, latencyMs, bytes, bucket: "ok" };
    } catch (e) {
      const latencyMs = Date.now() - t0;
      const aborted = e instanceof Error && e.name === "AbortError";
      noteHardFailure(Date.now() + jitterMs(NEG_CACHE_DEFAULT_MS));
      return {
        ok: false,
        status: null,
        rows: [],
        latencyMs,
        bytes: 0,
        bucket: aborted ? "timeout" : "network",
      };
    } finally {
      clearTimeout(timer);
    }
  });
}

/**
 * Batch 24x5 snapshots. Reuses per-ticker tip cache; one upstream call for misses (chunked ≤80).
 * Returns map keyed by Finsepa symbol.
 */
export async function fetchTiingoSnapshotQuotes(
  finsepaSymbols: readonly string[],
  routing?: EquityProviderRoutingOptions,
): Promise<Map<string, TiingoSnapshotQuote>> {
  const out = new Map<string, TiingoSnapshotQuote>();
  const list = normalizeFinsepaList(finsepaSymbols);
  if (!list.length) return out;

  if (!(await tiingoUpstreamAllowed(list[0] ?? null, "batch"))) {
    // Still serve fresh tip-cache / last-good without upstream.
    for (const finsepa of list) {
      const tiingo = tiingoSymbolForEquity(finsepa, routing);
      if (!tiingo) continue;
      const cached = getFreshTip(tiingo);
      if (cached) {
        out.set(finsepa, { ...cached, finsepaSymbol: finsepa });
        continue;
      }
      const stale = serveLastGoodTip(tiingo);
      if (stale) out.set(finsepa, { ...stale, finsepaSymbol: finsepa });
    }
    return out;
  }

  const need: Array<{ finsepa: string; tiingo: string }> = [];
  let cacheHitCount = 0;

  for (const finsepa of list) {
    const tiingo = tiingoSymbolForEquity(finsepa, routing);
    if (!tiingo) continue;
    const cached = getFreshTip(tiingo);
    if (cached) {
      cacheHitCount += 1;
      tiingoMetricsRecordCacheHit();
      out.set(finsepa, { ...cached, finsepaSymbol: finsepa, stale: false });
      continue;
    }
    const neg = negativeCache.get(tipCacheKey(tiingo));
    if (neg && neg.untilMs > Date.now()) {
      tiingoMetricsRecordNegativeCacheHit();
      const stale = serveLastGoodTip(tiingo);
      if (stale) out.set(finsepa, { ...stale, finsepaSymbol: finsepa });
      continue;
    }
    need.push({ finsepa, tiingo });
  }

  if (!need.length) {
    tiingoMetricsRecordBatch({
      requested: list.length,
      returned: out.size,
      cacheHits: cacheHitCount,
    });
    return out;
  }

  // Chunk ≤80 unique Tiingo symbols.
  const uniqueTiingo: string[] = [];
  const tiingoToFinsepa = new Map<string, string[]>();
  for (const row of need) {
    const k = row.tiingo.toUpperCase();
    if (!tiingoToFinsepa.has(k)) {
      tiingoToFinsepa.set(k, []);
      uniqueTiingo.push(k);
    }
    tiingoToFinsepa.get(k)!.push(row.finsepa);
  }

  for (let i = 0; i < uniqueTiingo.length; i += TIINGO_SNAPSHOT_MAX_BATCH) {
    const chunk = uniqueTiingo.slice(i, i + TIINGO_SNAPSHOT_MAX_BATCH);
    const inflightKey = chunk.slice().sort().join(",");
    let promise = batchInflight.get(inflightKey);
    if (!promise) {
      tiingoMetricsRecordCacheMiss();
      promise = (async () => {
        const res = await upstreamSnapshotBatch(chunk);
        const map = new Map<string, TiingoSnapshotQuote>();

        tiingoMetricsRecordRequest({
          ok: res.ok,
          statusBucket: res.bucket,
          latencyMs: res.latencyMs,
          httpStatus: res.status,
          bytes: res.bytes,
          symbol: chunk[0] ?? null,
        });
        logTiingoHttpEvent({
          ok: res.ok,
          stale: false,
          fromCache: false,
          status: res.status,
          bucket: res.bucket,
          kind: "batch",
          latencyMs: res.latencyMs,
          bytes: res.bytes,
          symbol: chunk[0] ?? null,
          tickerCount: chunk.length,
          killSwitch: false,
        });

        if (!res.ok) {
          const until = Date.now() + jitterMs(NEG_CACHE_DEFAULT_MS);
          for (const t of chunk) {
            negativeCache.set(tipCacheKey(t), {
              untilMs: until,
              status: res.status,
              bucket: res.bucket,
            });
            evictOldestMapEntry(negativeCache);
            const stale = serveLastGoodTip(t);
            if (stale) map.set(t, stale);
          }
          return map;
        }

        const byTiingo = new Map<string, TiingoIntradayRow>();
        for (const row of res.rows) {
          const sym = String(row.ticker ?? "").trim().toUpperCase();
          if (sym) byTiingo.set(sym, row);
        }

        for (const t of chunk) {
          const row = byTiingo.get(t);
          if (!row) {
            negativeCache.set(tipCacheKey(t), {
              untilMs: Date.now() + jitterMs(NEG_CACHE_DEFAULT_MS),
              status: 200,
              bucket: "unsupported",
            });
            evictOldestMapEntry(negativeCache);
            const stale = serveLastGoodTip(t);
            if (stale) map.set(t, stale);
            continue;
          }
          const finList = tiingoToFinsepa.get(t) ?? [t];
          const quote = rowToQuote(row, finList[0]!, false);
          if (!quote) {
            const stale = serveLastGoodTip(t);
            if (stale) map.set(t, stale);
            continue;
          }
          setTipCache(quote);
          negativeCache.delete(tipCacheKey(t));
          map.set(t, quote);
        }
        return map;
      })().finally(() => {
        batchInflight.delete(inflightKey);
      });
      batchInflight.set(inflightKey, promise);
    } else {
      tiingoMetricsRecordCacheHit();
    }

    const batchMap = await promise;
    for (const t of chunk) {
      const q = batchMap.get(t);
      if (!q) continue;
      for (const finsepa of tiingoToFinsepa.get(t) ?? []) {
        out.set(finsepa, { ...q, finsepaSymbol: finsepa });
      }
    }
  }

  tiingoMetricsRecordBatch({
    requested: list.length,
    returned: out.size,
    cacheHits: cacheHitCount,
  });
  return out;
}

/** Single-symbol snapshot via batch path (populates shared tip cache). */
export async function fetchTiingoSnapshotQuote(
  finsepaSymbol: string,
  routing?: EquityProviderRoutingOptions,
): Promise<TiingoSnapshotQuote | null> {
  const sym = finsepaSymbol.trim().toUpperCase();
  if (!sym) return null;
  const tiingo = tiingoSymbolForEquity(sym, routing);
  if (!tiingo) return null;

  const key = tipCacheKey(tiingo);
  const existing = tipInflight.get(key);
  if (existing) {
    tiingoMetricsRecordCacheHit();
    return existing;
  }

  const promise = (async () => {
    const map = await fetchTiingoSnapshotQuotes([sym], routing);
    return map.get(sym) ?? null;
  })().finally(() => {
    tipInflight.delete(key);
  });
  tipInflight.set(key, promise);
  return promise;
}

function ymdDaysAgo(days: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}

function ymdFromUnixSec(sec: number): string {
  return new Date(sec * 1000).toISOString().slice(0, 10);
}

function parseTiingo1mRows(json: unknown): Tiingo1mBar[] {
  const rows = Array.isArray(json) ? json : [];
  const bars: Tiingo1mBar[] = [];
  for (const row of rows as Array<{
    date?: string;
    open?: number | null;
    high?: number | null;
    low?: number | null;
    close?: number | null;
    volume?: number | null;
  }>) {
    if (!row?.date) continue;
    const ms = Date.parse(row.date);
    const close = positive(row.close);
    if (!Number.isFinite(ms) || close == null) continue;
    bars.push({
      time: Math.floor(ms / 1000),
      open: positive(row.open),
      high: positive(row.high),
      low: positive(row.low),
      close,
      volume: Number.isFinite(Number(row.volume)) ? Number(row.volume) : null,
    });
  }
  return bars;
}

function mergeTiingo1mBars(prev: readonly Tiingo1mBar[], next: readonly Tiingo1mBar[]): Tiingo1mBar[] {
  if (!prev.length) return [...next];
  if (!next.length) return [...prev];
  const byTime = new Map<number, Tiingo1mBar>();
  for (const b of prev) byTime.set(b.time, b);
  for (const b of next) byTime.set(b.time, b);
  return [...byTime.values()].sort((a, b) => a.time - b.time);
}

function trimTiingo1mBarsToLookback(bars: readonly Tiingo1mBar[], rangeDays: number): Tiingo1mBar[] {
  if (!bars.length) return [];
  const days = Math.max(1, Math.floor(rangeDays));
  const cutoffSec = Math.floor(Date.now() / 1000) - days * 86400;
  return bars.filter((b) => b.time >= cutoffSec);
}

async function upstreamTiingo1mBarsWindow(
  tiingo: string,
  startDate: string,
  key: string,
  timeoutMs: number,
): Promise<{ bars: Tiingo1mBar[]; truncated: boolean; ok: boolean }> {
  const url =
    `https://api.tiingo.com/tiingo/equity/intraday/${encodeURIComponent(tiingo.toLowerCase())}/prices` +
    `?startDate=${encodeURIComponent(startDate)}` +
    `&resampleFreq=1min&afterHours=true` +
    `&columns=date,open,high,low,close,volume` +
    `&token=${encodeURIComponent(key)}`;
  const t0 = Date.now();
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: ac.signal,
      cache: "no-store",
      headers: { Accept: "application/json" },
    });
    const buf = Buffer.from(await res.arrayBuffer());
    const latencyMs = Date.now() - t0;
    const bytes = buf.length;

    if (!res.ok) {
      const bucket = statusBucket(res.status, "http");
      if (res.status === 429 || res.status === 403 || res.status === 401 || res.status >= 500) {
        noteHardFailure(Date.now() + jitterMs(NEG_CACHE_DEFAULT_MS));
      }
      tiingoMetricsRecordRequest({
        symbol: tiingo,
        ok: false,
        statusBucket: bucket,
        latencyMs,
        httpStatus: res.status,
        bytes,
      });
      logTiingoHttpEvent({
        ok: false,
        stale: false,
        fromCache: false,
        status: res.status,
        bucket,
        kind: "bars",
        latencyMs,
        bytes,
        symbol: tiingo,
        tickerCount: 1,
        killSwitch: false,
      });
      return { bars: [], truncated: false, ok: false };
    }

    let json: unknown;
    try {
      json = JSON.parse(buf.toString("utf8"));
    } catch {
      tiingoMetricsRecordRequest({
        symbol: tiingo,
        ok: false,
        statusBucket: "parse",
        latencyMs,
        bytes,
      });
      return { bars: [], truncated: false, ok: false };
    }

    const bars = parseTiingo1mRows(json);
    const truncated = Array.isArray(json) && json.length >= TIINGO_INTRADAY_MAX_ROWS;
    noteSuccess();
    tiingoMetricsRecordRequest({
      symbol: tiingo,
      ok: bars.length > 0,
      statusBucket: bars.length ? "ok" : "empty",
      latencyMs,
      httpStatus: res.status,
      bytes,
    });
    logTiingoHttpEvent({
      ok: bars.length > 0,
      stale: false,
      fromCache: false,
      status: res.status,
      bucket: bars.length ? "ok" : "empty",
      kind: "bars",
      latencyMs,
      bytes,
      symbol: tiingo,
      tickerCount: 1,
      killSwitch: false,
    });
    return { bars, truncated, ok: true };
  } catch (e) {
    const latencyMs = Date.now() - t0;
    const aborted = e instanceof Error && e.name === "AbortError";
    noteHardFailure(Date.now() + jitterMs(NEG_CACHE_DEFAULT_MS));
    tiingoMetricsRecordRequest({
      symbol: tiingo,
      ok: false,
      statusBucket: aborted ? "timeout" : "network",
      latencyMs,
    });
    return { bars: [], truncated: false, ok: false };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 1m OHLCV with after-hours. Shared soft cache (~30s) + incremental merge so line/candle
 * polls do not re-download the full 5d window every time.
 * Historical bars are unadjusted per Tiingo docs. Caps at {@link TIINGO_INTRADAY_MAX_ROWS}.
 */
export async function fetchTiingo1mBars(
  finsepaSymbol: string,
  opts?: { rangeDays?: number; timeoutMs?: number } & EquityProviderRoutingOptions,
): Promise<{ bars: Tiingo1mBar[]; stale: boolean }> {
  const tiingo = tiingoSymbolForEquity(finsepaSymbol, {
    assetClass: opts?.assetClass,
  });
  if (!tiingo) return { bars: [], stale: false };
  const key = getTiingoApiKey();
  if (!key) return { bars: [], stale: false };

  const rangeDays = Math.max(1, Math.floor(opts?.rangeDays ?? 5));
  const softKey = tiingo;
  const lastGoodKey = `bars|${tiingo}|${rangeDays}`;
  const soft = barsSoftCache.get(softKey);

  if (soft && Date.now() - soft.atMs < BARS_SOFT_TTL_MS && soft.rangeDays >= rangeDays) {
    tiingoMetricsRecordCacheHit();
    return { bars: trimTiingo1mBarsToLookback(soft.bars, rangeDays), stale: false };
  }

  if (!(await tiingoUpstreamAllowed(tiingo, "bars"))) {
    if (soft?.bars.length) {
      tiingoMetricsRecordLastGoodServed();
      return { bars: trimTiingo1mBarsToLookback(soft.bars, rangeDays), stale: true };
    }
    const hit = lastGoodBars.get(lastGoodKey);
    if (hit && Date.now() - hit.atMs <= LAST_GOOD_MAX_AGE_MS) {
      tiingoMetricsRecordLastGoodServed();
      return { bars: trimTiingo1mBarsToLookback(hit.bars, rangeDays), stale: true };
    }
    return { bars: [], stale: false };
  }

  const inflightKey = `${softKey}|${rangeDays}`;
  const existing = barsInflight.get(inflightKey);
  if (existing) {
    tiingoMetricsRecordCacheHit();
    const bars = await existing;
    return { bars: trimTiingo1mBarsToLookback(bars, rangeDays), stale: false };
  }

  if (circuitOpenUntilMs > Date.now()) {
    if (soft?.bars.length) {
      tiingoMetricsRecordLastGoodServed();
      return { bars: trimTiingo1mBarsToLookback(soft.bars, rangeDays), stale: true };
    }
    const hit = lastGoodBars.get(lastGoodKey);
    if (hit && Date.now() - hit.atMs <= LAST_GOOD_MAX_AGE_MS) {
      tiingoMetricsRecordLastGoodServed();
      return { bars: trimTiingo1mBarsToLookback(hit.bars, rangeDays), stale: true };
    }
    tiingoMetricsRecordRequest({
      symbol: tiingo,
      ok: false,
      statusBucket: "circuit_open",
      latencyMs: null,
    });
    return { bars: [], stale: false };
  }

  tiingoMetricsRecordCacheMiss();
  const timeoutMs = opts?.timeoutMs ?? BARS_TIMEOUT_MS;
  const promise = withConcurrency(async () => {
    const wantStart = ymdDaysAgo(rangeDays);
    const prior = soft?.bars ?? [];
    const priorCoversWantStart =
      prior.length > 0 &&
      (soft?.rangeDays ?? 0) >= rangeDays &&
      ymdFromUnixSec(prior[0]!.time) <= wantStart;
    // Incremental tip refresh only when soft already spans the requested lookback.
    // Otherwise a prior short window (e.g. tip path rangeDays=5) would never backfill
    // older sessions needed for 5D (lookback expands to ≥7–8 calendar days).
    const incremental =
      priorCoversWantStart && prior.length > 0
        ? ymdFromUnixSec(prior[prior.length - 1]!.time)
        : null;
    const fetchStart = incremental && incremental >= wantStart ? incremental : wantStart;

    let fetched = await upstreamTiingo1mBarsWindow(tiingo, fetchStart, key, timeoutMs);
    if (!fetched.ok && prior.length) {
      return prior;
    }

    // 10k row cap returns oldest→newest from startDate, so a truncated cold fetch can omit
    // the most recent minutes. Pull a later startDate window and merge to recover the tip of the book.
    if (fetched.truncated && !incremental) {
      const recentStart = ymdDaysAgo(Math.max(1, Math.ceil(rangeDays / 2)));
      if (recentStart > wantStart) {
        const recent = await upstreamTiingo1mBarsWindow(tiingo, recentStart, key, timeoutMs);
        if (recent.ok && recent.bars.length) {
          fetched = {
            bars: mergeTiingo1mBars(fetched.bars, recent.bars),
            truncated: false,
            ok: true,
          };
        }
      }
    }

    const merged = trimTiingo1mBarsToLookback(mergeTiingo1mBars(prior, fetched.bars), rangeDays);
    if (merged.length) {
      barsSoftCache.set(softKey, { atMs: Date.now(), bars: merged, rangeDays });
      evictOldestMapEntry(barsSoftCache);
      lastGoodBars.set(lastGoodKey, { atMs: Date.now(), bars: merged });
      evictOldestMapEntry(lastGoodBars);
    }
    return merged;
  }).finally(() => {
    barsInflight.delete(inflightKey);
  });

  barsInflight.set(inflightKey, promise);
  const bars = await promise;
  return { bars: trimTiingo1mBarsToLookback(bars, rangeDays), stale: false };
}

/** Test helpers */
export function resetTiingoHttpStateForTests(): void {
  tipCache.clear();
  tipInflight.clear();
  batchInflight.clear();
  barsInflight.clear();
  negativeCache.clear();
  lastGoodTip.clear();
  lastGoodBars.clear();
  barsSoftCache.clear();
  consecutiveHardFailures = 0;
  circuitOpenUntilMs = 0;
  active = 0;
  waitQueue.length = 0;
  testUpstreamEnabled = null;
}

export function seedTiingoTipCacheForTests(quote: TiingoSnapshotQuote): void {
  setTipCache(quote);
}

/** Expire bars soft TTL without wiping cached bars (incremental-fetch tests). */
export function expireTiingoBarsSoftCacheForTests(): void {
  for (const [k, v] of barsSoftCache) {
    barsSoftCache.set(k, { ...v, atMs: 0 });
  }
}

/** Seed last-good only (tip cache empty) — for stale-fallback tests. */
export function seedTiingoLastGoodForTests(quote: TiingoSnapshotQuote): void {
  lastGoodTip.set(tipCacheKey(quote.tiingoSymbol), {
    atMs: Date.now(),
    quote: { ...quote, stale: true },
  });
}
