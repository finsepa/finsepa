/**
 * Process-local TTL + single-flight cache for live equity tip / 1D bar fetches.
 * Many concurrent asset-page polls for the same symbol share one upstream call.
 */

type Entry<T> = {
  at: number;
  promise: Promise<T>;
  value?: T;
};

const entries = new Map<string, Entry<unknown>>();
const MAX_ENTRIES = 400;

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

/**
 * Fresh cached value for `key`, or one shared in-flight `loader`.
 * Failed loads are not retained (so the next caller retries).
 */
export function sharedLiveCacheGet<T>(
  key: string,
  ttlMs: number,
  loader: () => Promise<T>,
  isUsable?: (value: T) => boolean,
): Promise<T> {
  const hit = entries.get(key) as Entry<T> | undefined;
  if (hit && Date.now() - hit.at < ttlMs) {
    return hit.promise;
  }

  const entry: Entry<T> = {
    at: Date.now(),
    promise: Promise.resolve(null as T),
  };
  const promise = loader().then(
    (value) => {
      if (entries.get(key) !== entry) return value;
      if (isUsable && !isUsable(value)) {
        entries.delete(key);
        return value;
      }
      entry.value = value;
      return value;
    },
    (err: unknown) => {
      if (entries.get(key) === entry) entries.delete(key);
      throw err;
    },
  );
  entry.promise = promise;
  entries.set(key, entry as Entry<unknown>);
  evictOldest();
  return promise;
}

/** Test / diagnostics — clear all shared live entries. */
export function clearSharedLiveCache(): void {
  entries.clear();
}

/** Test / diagnostics — number of retained keys. */
export function sharedLiveCacheSize(): number {
  return entries.size;
}
