"use client";

import type { RatingPayload } from "@/lib/finsepa-rating/types";

export type RatingFetchResult =
  | { kind: "ok"; payload: RatingPayload }
  | { kind: "unauthorized" }
  | { kind: "error"; message: string };

export function stockRatingEndpoint(ticker: string): string {
  return `/api/stocks/${encodeURIComponent(ticker)}/rating`;
}

/** Same-tab memory only (per endpoint); private data is never persisted to storage. */
const memory = new Map<string, RatingPayload>();

export function peekRating(endpoint: string): RatingPayload | null {
  return memory.get(endpoint) ?? null;
}

export async function fetchRating(endpoint: string, signal?: AbortSignal): Promise<RatingFetchResult> {
  try {
    const res = await fetch(endpoint, { cache: "no-store", credentials: "same-origin", signal });
    if (res.status === 401) return { kind: "unauthorized" };
    if (res.status === 200 || res.status === 403) {
      const payload = (await res.json()) as RatingPayload;
      if (payload && typeof payload === "object" && "access" in payload) {
        memory.set(endpoint, payload);
        return { kind: "ok", payload };
      }
    }
    return { kind: "error", message: `Request failed (${res.status})` };
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") throw e;
    return { kind: "error", message: "Network error" };
  }
}

export type RatingCoverageRequestResult = "queued" | "already_queued" | "covered" | "daily_limit" | "queue_full" | "error";

/** Pro on-demand Preview request (POST to the same endpoint). */
export async function requestRatingCoverage(endpoint: string): Promise<RatingCoverageRequestResult> {
  try {
    const res = await fetch(endpoint, { method: "POST", cache: "no-store", credentials: "same-origin" });
    const body = (await res.json().catch(() => null)) as { status?: RatingCoverageRequestResult } | null;
    memory.delete(endpoint);
    return body?.status ?? "error";
  } catch {
    return "error";
  }
}
