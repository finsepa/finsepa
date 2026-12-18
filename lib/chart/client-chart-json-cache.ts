/**
 * Browser-side cache for chart API JSON (line ranges + candle intervals).
 * Range/interval switches read a fresh entry (or join the in-flight request) instead of
 * waiting on a new round trip; idle prefetch fills entries before the user clicks.
 * Past `ttlMs` but within `staleMs`, the last good response is returned at once and refreshed
 * in the background (stale-while-revalidate) — unless `allowStale` is false (forming 1D).
 */

type Entry = {
  at: number;
  promise: Promise<unknown>;
  /** Last successful JSON — set once the request resolves. */
  value?: unknown;
  revalidating?: boolean;
};

const entries = new Map<string, Entry>();
const MAX_ENTRIES = 80;

export type FetchChartJsonCachedOptions = {
  signal?: AbortSignal;
  /**
   * When false, never paint a stale cached body — join in-flight or start a new request.
   * Use for forming-session 1D where yesterday’s JSON must not flash.
   */
  allowStale?: boolean;
};

function evictOldest() {
  if (entries.size <= MAX_ENTRIES) return;
  let oldestKey: string | null = null;
  let oldestAt = Infinity;
  for (const [key, entry] of entries) {
    if (entry.at < oldestAt) {
      oldestAt = entry.at;
      oldestKey = key;
    }
  }
  if (oldestKey) entries.delete(oldestKey);
}

async function fetchJson<T>(path: string): Promise<T | null> {
  const res = await fetch(path, { credentials: "include", cache: "no-store" });
  if (!res.ok) return null;
  return (await res.json()) as T;
}

function startRequest<T>(path: string): Promise<T | null> {
  const entry: Entry = { at: Date.now(), promise: Promise.resolve(null) };
  const promise = fetchJson<T>(path).then(
    (json) => {
      if (entries.get(path) !== entry) return json;
      // Do not retain failed/empty bodies — dual mounts must not share a poisoned null.
      const pointsField =
        json && typeof json === "object"
          ? (json as unknown as { points?: unknown }).points
          : undefined;
      const emptyPoints = Array.isArray(pointsField) && pointsField.length === 0;
      if (json == null || emptyPoints) {
        entries.delete(path);
      } else {
        entry.value = json;
      }
      return json;
    },
    (err: unknown) => {
      if (entries.get(path) === entry) entries.delete(path);
      throw err;
    },
  );
  entry.promise = promise;
  entries.set(path, entry);
  evictOldest();
  return promise;
}

/**
 * Abort abandons only this caller's wait. The underlying shared fetch is never cancelled, so
 * dual PriceChart mounts (visible + offscreen header) cannot abort each other's in-flight load.
 */
function abandonOnAbort<T>(promise: Promise<T | null>, signal?: AbortSignal): Promise<T | null> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.resolve(null);
  return new Promise<T | null>((resolve, reject) => {
    const onAbort = () => {
      signal.removeEventListener("abort", onAbort);
      resolve(null);
    };
    signal.addEventListener("abort", onAbort);
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (err: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      },
    );
  });
}

/**
 * Fresh cached JSON for `path`, or a new (shared) request. With `staleMs > ttlMs`, an older
 * successful response is served immediately while a background request refreshes it.
 * Failed loads are not cached.
 *
 * Abort only abandons *this caller’s* wait when starting a dedicated request; shared
 * in-flight promises are not cancelled mid-flight so other consumers can still resolve.
 */
export function fetchChartJsonCached<T>(
  path: string,
  ttlMs: number,
  staleMs = ttlMs,
  opts?: FetchChartJsonCachedOptions,
): Promise<T | null> {
  const allowStale = opts?.allowStale !== false;
  const signal = opts?.signal;
  const hit = entries.get(path);
  if (hit) {
    const age = Date.now() - hit.at;
    if (age < ttlMs) return abandonOnAbort(hit.promise as Promise<T | null>, signal);
    if (allowStale && age < staleMs && hit.value !== undefined) {
      if (!hit.revalidating) {
        hit.revalidating = true;
        void fetchJson<T>(path)
          .then((json) => {
            if (json != null) primeChartJsonCache(path, json);
          })
          .catch(() => {})
          .finally(() => {
            hit.revalidating = false;
          });
      }
      return Promise.resolve(hit.value as T);
    }
  }
  return abandonOnAbort(startRequest<T>(path), signal);
}

/** Store a response fetched outside the cache (e.g. a background refresh) for later reads. */
export function primeChartJsonCache(path: string, json: unknown) {
  entries.set(path, { at: Date.now(), promise: Promise.resolve(json), value: json });
  evictOldest();
}

/** Test helper — drop all cached chart JSON. */
export function clearChartJsonCacheForTests() {
  entries.clear();
}

const PREFETCH_GAP_MS = 150;

/**
 * Warm `paths` one at a time while the browser is idle and the tab is visible.
 * Returns a cancel function (stops paths not yet started).
 *
 * Prefer {@link prefetchChartJsonOnIntent} for timeframe controls — idle multi-range
 * prefetch was removed in Phase 2.6.2 (unnecessary idle asset traffic).
 */
export function prefetchChartJsonWhenIdle(paths: readonly string[], ttlMs: number): () => void {
  let cancelled = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let idleId: number | null = null;
  const queue = [...paths];

  const runNext = () => {
    if (cancelled) return;
    const path = queue.shift();
    if (!path) return;
    if (typeof document !== "undefined" && document.hidden) {
      queue.unshift(path);
      timer = setTimeout(scheduleNext, 2_000);
      return;
    }
    void fetchChartJsonCached(path, ttlMs)
      .catch(() => null)
      .finally(() => {
        if (!cancelled) timer = setTimeout(scheduleNext, PREFETCH_GAP_MS);
      });
  };

  const scheduleNext = () => {
    if (cancelled) return;
    if (typeof window !== "undefined" && "requestIdleCallback" in window) {
      idleId = window.requestIdleCallback(runNext, { timeout: 2_000 });
    } else {
      timer = setTimeout(runNext, 50);
    }
  };

  scheduleNext();
  return () => {
    cancelled = true;
    if (timer) clearTimeout(timer);
    if (idleId != null && typeof window !== "undefined" && "cancelIdleCallback" in window) {
      window.cancelIdleCallback(idleId);
    }
  };
}

/** Debounce window so sweeping a pointer across many range tabs does not fan out. */
const INTENT_PREFETCH_DEBOUNCE_MS = 180;
let intentPrefetchTimer: ReturnType<typeof setTimeout> | null = null;
let intentPrefetchPath: string | null = null;

/**
 * Intent-based single-range warm (hover / keyboard focus on a timeframe control).
 * Debounced: rapid pointer moves across controls only prefetch the last hovered range.
 */
export function prefetchChartJsonOnIntent(path: string, ttlMs: number): void {
  if (typeof document !== "undefined" && document.hidden) return;
  intentPrefetchPath = path;
  if (intentPrefetchTimer) clearTimeout(intentPrefetchTimer);
  intentPrefetchTimer = setTimeout(() => {
    intentPrefetchTimer = null;
    const p = intentPrefetchPath;
    intentPrefetchPath = null;
    if (!p) return;
    void fetchChartJsonCached(p, ttlMs).catch(() => null);
  }, INTENT_PREFETCH_DEBOUNCE_MS);
}

/** Test helper — cancel pending intent prefetch. */
export function clearChartIntentPrefetchForTests() {
  if (intentPrefetchTimer) clearTimeout(intentPrefetchTimer);
  intentPrefetchTimer = null;
  intentPrefetchPath = null;
}
