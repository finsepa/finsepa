/**
 * Process-local in-flight request coalescing for identical public market-data keys.
 *
 * Scope: **one Node isolate / browser tab process** — not cross-Vercel-isolate.
 * Cancellation by one waiter must not abort the shared promise for others.
 */

type Entry<T> = {
  promise: Promise<T>;
  waiters: number;
};

const inflight = new Map<string, Entry<unknown>>();

/**
 * Join or start a single shared promise for `key`. The factory runs at most once
 * until the promise settles; waiters share the same result.
 */
export function coalesceInFlight<T>(key: string, factory: () => Promise<T>): Promise<T> {
  const existing = inflight.get(key) as Entry<T> | undefined;
  if (existing) {
    existing.waiters += 1;
    return existing.promise.finally(() => {
      existing.waiters -= 1;
    });
  }

  const entry: Entry<T> = {
    promise: Promise.resolve().then(factory),
    waiters: 1,
  };
  inflight.set(key, entry as Entry<unknown>);

  return entry.promise.finally(() => {
    entry.waiters -= 1;
    // Only drop when settled; concurrent joiners may still hold the map entry briefly.
    if (inflight.get(key) === (entry as Entry<unknown>)) {
      inflight.delete(key);
    }
  });
}

/** Test helper. */
export function clearInFlightCoalesceForTests() {
  inflight.clear();
}

/**
 * Build a stable coalesce key from public market-data identity parts.
 * Do not include user/session tokens — private data must not share keys.
 */
export function publicMarketCoalesceKey(parts: {
  kind: string;
  instrument?: string;
  assetClass?: string;
  provider?: string;
  currency?: string;
  channel?: string;
  session?: string;
  tradingDate?: string;
  params?: string;
}): string {
  return [
    parts.kind,
    parts.instrument ?? "",
    parts.assetClass ?? "",
    parts.provider ?? "",
    parts.currency ?? "",
    parts.channel ?? "",
    parts.session ?? "",
    parts.tradingDate ?? "",
    parts.params ?? "",
  ].join("|");
}
