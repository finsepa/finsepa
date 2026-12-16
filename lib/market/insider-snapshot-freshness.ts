/** Skip cron / user rebuild when snapshot write is newer than this. */
export const INSIDER_SNAPSHOT_FRESH_MS = 20 * 60 * 60 * 1000;

/** Canonical 1Y `windowTo` should track ~today; older ends mean a frozen empty/stale snap. */
const INSIDER_WINDOW_TO_MAX_LAG_MS = 2 * 86_400_000;

export function insiderSnapshotIsFresh(updatedAt: string, nowMs = Date.now()): boolean {
  const t = Date.parse(updatedAt);
  if (!Number.isFinite(t)) return false;
  return nowMs - t < INSIDER_SNAPSHOT_FRESH_MS;
}

export function insiderSnapshotWindowIsCurrent(
  windowTo: string,
  nowMs = Date.now(),
): boolean {
  const t = Date.parse(`${windowTo.trim()}T00:00:00.000Z`);
  if (!Number.isFinite(t)) return false;
  return nowMs - t <= INSIDER_WINDOW_TO_MAX_LAG_MS;
}

/**
 * Serve from durable snap only when both write time and window end are current.
 * Otherwise long-tail tickers (outside TOP10 warm) keep an empty Nov snapshot forever.
 */
export function insiderSnapshotIsServable(
  hit: { payload: { windowTo: string }; updatedAt: string },
  nowMs = Date.now(),
): boolean {
  return (
    insiderSnapshotIsFresh(hit.updatedAt, nowMs) &&
    insiderSnapshotWindowIsCurrent(hit.payload.windowTo, nowMs)
  );
}
