/**
 * Browser-only single-flight + short TTL for portfolio/workspace GETs.
 * Scoped per userId so account switches never share private payloads.
 */

"use client";

type CacheEntry = {
  at: number;
  /** Unconsumed Response — callers always receive `clone()`. */
  responsePromise: Promise<Response>;
};

const workspaceGetByUser = new Map<string, CacheEntry>();
let listingsGet: CacheEntry | null = null;

const WORKSPACE_TTL_MS = 2_500;
const LISTINGS_TTL_MS = 15_000;

/**
 * Coalesce concurrent workspace GETs for the same user; reuse a fresh response briefly
 * so Strict Mode remounts / overlapping providers do not double-hit Supabase.
 *
 * Do not pass AbortSignal into the shared fetch — one consumer abort must not cancel others.
 */
export function fetchPortfolioWorkspaceCoalesced(userId: string): Promise<Response> {
  const uid = userId.trim();
  const now = Date.now();
  const existing = workspaceGetByUser.get(uid);
  if (existing && now - existing.at < WORKSPACE_TTL_MS) {
    return existing.responsePromise.then((r) => r.clone());
  }

  const responsePromise = fetch("/api/portfolio/workspace", {
    credentials: "include",
    cache: "no-store",
  });

  workspaceGetByUser.set(uid, { at: now, responsePromise });
  return responsePromise.then((r) => r.clone());
}

/** Drop workspace GET cache after local edits / logout / account switch. */
export function invalidatePortfolioWorkspaceClientCache(userId?: string) {
  if (userId) workspaceGetByUser.delete(userId.trim());
  else workspaceGetByUser.clear();
}

/** Public listings directory — single-flight + short TTL. */
export function fetchPublicPortfolioListingsCoalesced(): Promise<Response> {
  const now = Date.now();
  if (listingsGet && now - listingsGet.at < LISTINGS_TTL_MS) {
    return listingsGet.responsePromise.then((r) => r.clone());
  }

  const responsePromise = fetch("/api/portfolios/listings", {
    credentials: "include",
    cache: "no-store",
  });
  listingsGet = { at: now, responsePromise };
  return responsePromise.then((r) => r.clone());
}

export function invalidatePublicPortfolioListingsClientCache() {
  listingsGet = null;
}
