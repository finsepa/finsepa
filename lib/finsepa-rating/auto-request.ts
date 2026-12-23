/**
 * Automatic on-demand Preview request when an authorized Pro member opens the Rating tab for an
 * uncovered listing. At most one automatic request per listing per page session: a request still
 * pending or already answered is joined (switching tabs, remounts and navigation back reuse it), one
 * bounded retry on a transient error only while the page is visible, never for limits.
 */

import type { RatingCoverageRequestResult } from "@/lib/finsepa-rating/rating-client";

export const AUTO_REQUEST_MAX_ATTEMPTS = 2;
export const AUTO_REQUEST_RETRY_MS = 5_000;

export function createAutoRequestRegistry() {
  const entries = new Map<string, Promise<RatingCoverageRequestResult>>();
  return {
    get(key: string): Promise<RatingCoverageRequestResult> | undefined {
      return entries.get(key);
    },
    set(key: string, p: Promise<RatingCoverageRequestResult>): void {
      entries.set(key, p);
    },
    release(key: string): void {
      entries.delete(key);
    },
    has(key: string): boolean {
      return entries.has(key);
    },
  };
}

export type AutoRequestRegistry = ReturnType<typeof createAutoRequestRegistry>;

/** Same-tab registry (memory only). */
export const autoRequestRegistry = createAutoRequestRegistry();

/**
 * Returns the listing's request, sending it only if none is pending or answered. Retries once after
 * {@link AUTO_REQUEST_RETRY_MS} on "error" if `canRetry()` (page visible); a final error releases
 * the entry so a later visit may try again. The caller decides whether to apply the result.
 */
export function runAutoRequest(args: {
  key: string;
  registry: AutoRequestRegistry;
  request: () => Promise<RatingCoverageRequestResult>;
  canRetry: () => boolean;
  sleep?: (ms: number) => Promise<void>;
}): Promise<RatingCoverageRequestResult> {
  const existing = args.registry.get(args.key);
  if (existing) return existing;
  const sleep = args.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const run = (async () => {
    let result: RatingCoverageRequestResult = "error";
    for (let attempt = 1; attempt <= AUTO_REQUEST_MAX_ATTEMPTS; attempt++) {
      result = await args.request().catch(() => "error" as const);
      if (result !== "error" || attempt === AUTO_REQUEST_MAX_ATTEMPTS || !args.canRetry()) break;
      await sleep(AUTO_REQUEST_RETRY_MS);
      if (!args.canRetry()) break;
    }
    if (result === "error") args.registry.release(args.key);
    return result;
  })();
  args.registry.set(args.key, run);
  return run;
}
