import "server-only";

import { getEodhdApiKey } from "@/lib/env/server";
import { traceEodhdHttp } from "@/lib/market/provider-trace";

/**
 * Minimal EODHD JSON client for rating generation (scripts / dev scheduler only — never page
 * views). Goes through the app request budget gate; never logs URLs, keys or payloads.
 */
const TIMEOUT_MS = 45_000;

export type ProviderCallCounter = { calls: number; credits: number };

/** EODHD credit cost per endpoint family (fundamentals = 10, others = 1). */
const COST: Record<string, number> = { fundamentals: 10, eod: 1, splits: 1, user: 0 };

export async function eodhdJson<T = unknown>(
  endpoint: "fundamentals" | "eod" | "splits" | "user",
  symbol: string,
  params: Record<string, string> = {},
  counter?: ProviderCallCounter,
): Promise<T | null> {
  const key = getEodhdApiKey();
  if (!key) return null;
  if (endpoint !== "user" && !traceEodhdHttp(`finsepaRating.${endpoint}`, { symbol })) return null;
  const qs = new URLSearchParams({ ...params, api_token: key, fmt: "json" });
  const path = endpoint === "user" ? "user" : `${endpoint}/${encodeURIComponent(symbol)}`;
  try {
    if (counter) {
      counter.calls++;
      counter.credits += COST[endpoint] ?? 1;
    }
    const res = await fetch(`https://eodhd.com/api/${path}?${qs}`, { cache: "no-store", signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

/** Exchange-wide EOD for one session (EODHD bulk: 100 credits). Rows are returned, never stored as-is. */
export async function eodhdBulkLastDay(date: string, counter?: ProviderCallCounter): Promise<Record<string, unknown>[] | null> {
  const key = getEodhdApiKey();
  if (!key) return null;
  if (!traceEodhdHttp("finsepaRating.bulkEod", { symbol: "US" })) return null;
  const qs = new URLSearchParams({ date, api_token: key, fmt: "json" });
  try {
    if (counter) {
      counter.calls++;
      counter.credits += 100;
    }
    const res = await fetch(`https://eodhd.com/api/eod-bulk-last-day/US?${qs}`, { cache: "no-store", signal: AbortSignal.timeout(120_000) });
    if (!res.ok) return null;
    const rows = (await res.json()) as unknown;
    return Array.isArray(rows) ? (rows as Record<string, unknown>[]) : null;
  } catch {
    return null;
  }
}

export type EodhdQuota = { used: number; limit: number; extra: number; date: string | null };

export async function eodhdQuota(): Promise<EodhdQuota | null> {
  const u = await eodhdJson<Record<string, unknown>>("user", "");
  if (!u) return null;
  return {
    used: Number(u.apiRequests ?? 0),
    limit: Number(u.dailyRateLimit ?? 0),
    extra: Number(u.extraLimit ?? 0),
    date: typeof u.apiRequestsDate === "string" ? u.apiRequestsDate : null,
  };
}
