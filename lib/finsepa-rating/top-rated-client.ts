"use client";

import type { TopRatedResponse } from "@/lib/finsepa-rating/top-rated-handler";
import { getSupabaseBrowserClient } from "@/lib/supabase/browser";

export const TOP_RATED_ENDPOINT = "/api/stocks/top-rated";

/** Same window as iOS: one request per tab per 15 minutes; private data stays in memory only. */
export const TOP_RATED_CLIENT_TTL_MS = 15 * 60_000;

export type TopRatedFetchResult =
  | { kind: "ok"; data: TopRatedResponse }
  | { kind: "unauthorized" }
  | { kind: "error" }
  /** The signed-in account changed while this request was in flight: discard it. */
  | { kind: "superseded" };

let memory: { at: number; data: TopRatedResponse } | null = null;
let inflight: Promise<TopRatedFetchResult> | null = null;
let generation = 0;
let authWatchUid: string | null | undefined;
const resetListeners = new Set<() => void>();

/** Called after an account change cleared the cache (mounted views must drop displayed items). */
export function onTopRatedReset(listener: () => void): () => void {
  resetListeners.add(listener);
  return () => {
    resetListeners.delete(listener);
  };
}

/** Plan-gated data: drop it (and any request in flight) whenever the signed-in account changes. */
function watchAuthOnce(): void {
  if (authWatchUid !== undefined) return;
  authWatchUid = null;
  try {
    getSupabaseBrowserClient().auth.onAuthStateChange((event, session) => {
      const uid = session?.user?.id ?? null;
      if (event === "INITIAL_SESSION") {
        authWatchUid = uid;
        return;
      }
      if (uid === authWatchUid && event !== "SIGNED_OUT") return;
      authWatchUid = uid;
      clearTopRatedClientCache();
    });
  } catch {
    /* no browser client: memory TTL still bounds reuse */
  }
}

export function clearTopRatedClientCache(): void {
  memory = null;
  inflight = null;
  generation++;
  for (const listener of [...resetListeners]) listener();
}

export function topRatedGeneration(): number {
  return generation;
}

export function peekTopRated(now = Date.now()): TopRatedResponse | null {
  return memory && now - memory.at < TOP_RATED_CLIENT_TTL_MS ? memory.data : null;
}

function isTopRatedResponse(v: unknown): v is TopRatedResponse {
  const r = v as TopRatedResponse | null;
  return !!r && (r.access === "full" || r.access === "free") && Array.isArray(r.items);
}

export function fetchTopRated(): Promise<TopRatedFetchResult> {
  watchAuthOnce();
  const cached = peekTopRated();
  if (cached) return Promise.resolve({ kind: "ok", data: cached });
  if (inflight) return inflight;
  const gen = generation;
  const task = load(gen).finally(() => {
    if (inflight === task) inflight = null;
  });
  inflight = task;
  return task;
}

async function load(gen: number): Promise<TopRatedFetchResult> {
  try {
    const res = await fetch(TOP_RATED_ENDPOINT, { cache: "no-store", credentials: "same-origin" });
    if (gen !== generation) return { kind: "superseded" };
    if (res.status === 401) return { kind: "unauthorized" };
    if (!res.ok) return { kind: "error" };
    const body: unknown = await res.json();
    if (gen !== generation) return { kind: "superseded" };
    if (!isTopRatedResponse(body)) return { kind: "error" };
    memory = { at: Date.now(), data: body };
    return { kind: "ok", data: body };
  } catch {
    return gen !== generation ? { kind: "superseded" } : { kind: "error" };
  }
}
