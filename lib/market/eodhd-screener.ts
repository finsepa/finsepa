import "server-only";

import { unstable_cache } from "next/cache";

import { REVALIDATE_SCREENER_FILTERED, REVALIDATE_STATIC } from "@/lib/data/cache-policy";

import { traceEodhdHttp } from "@/lib/market/provider-trace";
import { getEodhdApiKey } from "@/lib/env/server";
import { fetchEodhd } from "@/lib/market/eodhd-fetch";

export type EodhdScreenerRow = {
  code?: string;
  name?: string;
  exchange?: string;
  sector?: string;
  industry?: string;
  /** When present, often `"ETF"` / `"Common Stock"` (not in all docs). */
  type?: string;
  Type?: string;
  market_capitalization?: number | string;
  adjusted_close?: number | string;
  refund_1d_p?: number | string;
  refund_5d_p?: number | string;
  /** When present on screener rows — 1-month total return % (signal field name may vary by package). */
  refund_1m_p?: number | string;
  refund_1M_p?: number | string;
  /** Year-to-date total return % when provided. */
  refund_ytd_p?: number | string;
  refund_YTD_p?: number | string;
  earnings_share?: number | string;
};

/** One row from the market-cap screener — includes snapshot fields used by the Companies table (no per-ticker fundamentals calls). */
export type EodhdTopUniverseRow = {
  ticker: string;
  name: string;
  /** Listing venue from screener when provided (`NYSE`, `NASDAQ`, …). */
  exchange: string | null;
  /** GICS-style sector from EODHD screener row, when provided. */
  sector: string | null;
  /** EODHD screener industry (sub-sector), when provided. */
  industry: string | null;
  marketCapUsd: number;
  /** Last EOD adjusted close from screener (stale vs live quote). */
  adjustedClose: number | null;
  /** Prior-session 1D % move from screener (used when live quote missing). */
  refund1dP: number | null;
  refund5dP: number | null;
  /** 1M % from screener snapshot when the provider includes it. */
  refund1mP: number | null;
  /** YTD % from screener snapshot when the provider includes it. */
  refundYtdP: number | null;
  /** Last 5 session adjusted closes (ascending), only when the API returns them on the row. */
  closes5d: number[] | null;
  /** Trailing EPS from screener — used with price for implied P/E when fundamentals JSON is not loaded. */
  earningsShare: number | null;
};

function num(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim()) {
    const n = Number(v.replace(/,/g, ""));
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/** Prefer explicit signal fields; some accounts use alternate casing or window labels. */
function refund1mFromRaw(r: Record<string, unknown>): number | null {
  return (
    num(r.refund_1m_p) ??
    num(r.refund_1M_p) ??
    num(r.refund1m_p) ??
    num(r.refund_22d_p) ??
    num(r.refund_30d_p) ??
    null
  );
}

function refundYtdFromRaw(r: Record<string, unknown>): number | null {
  return num(r.refund_ytd_p) ?? num(r.refund_YTD_p) ?? null;
}

/** Exclude ETFs/ETNs from the “Companies” equity universe (EODHD screener mixes funds with stocks). */
export function isLikelyEtfScreenerInstrument(
  name: string,
  sector: string | null,
  industry: string | null,
  raw: Record<string, unknown>,
): boolean {
  const typeBits = [raw.type, raw.Type, raw.asset_type, raw.AssetType, raw.category, raw.Category]
    .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
    .join(" ")
    .toLowerCase();
  if (/\betf\b|\betn\b|\bclosed-end fund\b/.test(typeBits)) return true;

  const n = name.trim().toLowerCase();
  if (/\betf\b|\betn\b/.test(n)) return true;
  if (/\bspdr\b/.test(n) && /\btrust\b/.test(n)) return true;
  if (/\bishares\b/.test(n)) return true;
  if (/\bvanguard\b/.test(n) && /\b(index )?fund\b/.test(n)) return true;

  const ind = (industry ?? "").trim().toLowerCase();
  if (ind.includes("exchange traded") || /\betf\b/.test(ind)) return true;

  const sec = (sector ?? "").trim().toLowerCase();
  if (sec === "etfs" || sec === "etf") return true;

  return false;
}

/**
 * If the screener ever returns five session closes on the row, use them for the mini chart (no extra API).
 */
function closes5dFromRaw(r: Record<string, unknown>): number[] | null {
  const keys = ["last_5_adj_close", "last_5_adjusted_close", "adj_close_last_5", "closes_5d"] as const;
  for (const key of keys) {
    const v = r[key];
    if (!Array.isArray(v)) continue;
    const closes: number[] = [];
    for (const x of v.slice(0, 5)) {
      const c = num(x);
      if (c == null || !(c > 0)) {
        closes.length = 0;
        break;
      }
      closes.push(c);
    }
    if (closes.length === 5) return closes;
  }
  return null;
}

async function fetchEodhdScreenerUncached(args: {
  limit: number;
  offset: number;
  exchangeFilter: "us" | "NYSE" | "NASDAQ";
}): Promise<EodhdTopUniverseRow[]> {
  const key = getEodhdApiKey();
  if (!key) return [];

  const limit = Math.max(1, Math.min(100, Math.trunc(args.limit)));
  const offset = Math.max(0, Math.min(2500, Math.trunc(args.offset)));

  const filters = JSON.stringify([["exchange", "=", args.exchangeFilter]]);
  const params = new URLSearchParams({
    api_token: key,
    fmt: "json",
    sort: "market_capitalization.desc",
    limit: String(limit),
    offset: String(offset),
    filters,
  });

  const url = `https://eodhd.com/api/screener?${params.toString()}`;

  try {
    if (!traceEodhdHttp("fetchEodhdScreenerUncached", { offset: args.offset, limit: args.limit })) return [];
    const res = await fetchEodhd(url, { next: { revalidate: REVALIDATE_STATIC } });
    if (!res.ok) return [];
    const json = (await res.json()) as unknown;
    if (!json || typeof json !== "object") return [];
    const data = (json as { data?: unknown }).data;
    if (!Array.isArray(data)) return [];

    const out: EodhdTopUniverseRow[] = [];
    for (const raw of data) {
      if (!raw || typeof raw !== "object") continue;
      const r = raw as EodhdScreenerRow;
      const rr = raw as Record<string, unknown>;
      const ticker = typeof r.code === "string" ? r.code.trim().toUpperCase() : "";
      if (!ticker) continue;
      const name = typeof r.name === "string" ? r.name.trim() : "";
      const mc = num(r.market_capitalization);
      if (mc == null || mc <= 0) continue;
      const sector = typeof r.sector === "string" && r.sector.trim() ? r.sector.trim() : null;
      const industry = typeof r.industry === "string" && r.industry.trim() ? r.industry.trim() : null;
      if (isLikelyEtfScreenerInstrument(name || ticker, sector, industry, rr)) continue;
      const exchangeRaw = typeof r.exchange === "string" ? r.exchange.trim().toUpperCase() : "";
      out.push({
        ticker,
        name: name || ticker,
        exchange: exchangeRaw && exchangeRaw !== "US" ? exchangeRaw : null,
        sector,
        industry,
        marketCapUsd: mc,
        adjustedClose: num(r.adjusted_close),
        refund1dP: num(r.refund_1d_p),
        refund5dP: num(r.refund_5d_p),
        refund1mP: refund1mFromRaw(rr),
        refundYtdP: refundYtdFromRaw(rr),
        closes5d: closes5dFromRaw(rr),
        earningsShare: num(r.earnings_share),
      });
    }
    return out;
  } catch {
    return [];
  }
}

const fetchEodhdScreenerCached = unstable_cache(
  async (args: Parameters<typeof fetchEodhdScreenerUncached>[0]) => {
    const rows = await fetchEodhdScreenerUncached(args);
    // An empty page is a provider failure / filter regression — never pin it for the static window.
    if (rows.length === 0) throw new Error("[eodhd screener] empty page — not caching");
    return rows;
  },
  ["eodhd-screener-v11-no-empty"],
  { revalidate: REVALIDATE_STATIC },
);

export async function fetchEodhdTopByMarketCap(args: {
  limit: number;
  offset: number;
  exchangeFilter?: "us" | "NYSE" | "NASDAQ";
}): Promise<EodhdTopUniverseRow[]> {
  return fetchEodhdScreenerCached({
    limit: args.limit,
    offset: args.offset,
    exchangeFilter: args.exchangeFilter ?? "us",
  }).catch(() => []);
}

/** CLI / cron: same screener page without Next `unstable_cache`. */
export async function fetchEodhdTopByMarketCapUncached(args: {
  limit: number;
  offset: number;
  exchangeFilter?: "us" | "NYSE" | "NASDAQ";
}): Promise<EodhdTopUniverseRow[]> {
  return fetchEodhdScreenerUncached({
    limit: args.limit,
    offset: args.offset,
    exchangeFilter: args.exchangeFilter ?? "us",
  });
}

async function fetchEodhdScreenerCandidatesUncached(args: {
  q: { sector?: string | null; industry?: string | null; code?: string | null };
  limit?: number;
}): Promise<Array<{ ticker: string; name: string; marketCapUsd: number; sector: string | null; industry: string | null }>> {
  const key = getEodhdApiKey();
  if (!key) return [];

  const limit = Math.max(1, Math.min(100, Math.trunc(args.limit ?? 30)));

  const filters: Array<[string, string, string | number]> = [["exchange", "=", "us"]];
  const sector = typeof args.q.sector === "string" ? args.q.sector.trim() : "";
  const industry = typeof args.q.industry === "string" ? args.q.industry.trim() : "";
  const code = typeof args.q.code === "string" ? args.q.code.trim().toUpperCase() : "";

  if (code) filters.push(["code", "=", code]);
  if (industry) filters.push(["industry", "=", industry]);
  else if (sector) filters.push(["sector", "=", sector]);

  const params = new URLSearchParams({
    api_token: key,
    fmt: "json",
    sort: "market_capitalization.desc",
    limit: String(limit),
    offset: "0",
    filters: JSON.stringify(filters),
  });

  const url = `https://eodhd.com/api/screener?${params.toString()}`;

  try {
    if (!traceEodhdHttp("fetchEodhdScreenerCandidates", { limit: args.limit })) return [];
    const res = await fetchEodhd(url, { next: { revalidate: REVALIDATE_SCREENER_FILTERED } });
    if (!res.ok) return [];
    const json = (await res.json()) as unknown;
    if (!json || typeof json !== "object") return [];
    const data = (json as { data?: unknown }).data;
    if (!Array.isArray(data)) return [];

    const out: Array<{ ticker: string; name: string; marketCapUsd: number; sector: string | null; industry: string | null }> = [];
    for (const raw of data) {
      if (!raw || typeof raw !== "object") continue;
      const rr = raw as Record<string, unknown>;
      const r = raw as EodhdScreenerRow;
      const ticker = typeof r.code === "string" ? r.code.trim().toUpperCase() : "";
      if (!ticker) continue;
      const name = typeof r.name === "string" ? r.name.trim() : "";
      const mc = num(r.market_capitalization);
      if (mc == null || mc <= 0) continue;
      const sec = typeof r.sector === "string" && r.sector.trim() ? r.sector.trim() : null;
      const ind = typeof r.industry === "string" && r.industry.trim() ? r.industry.trim() : null;
      if (isLikelyEtfScreenerInstrument(name || ticker, sec, ind, rr)) continue;
      out.push({ ticker, name: name || ticker, marketCapUsd: mc, sector: sec, industry: ind });
    }
    return out;
  } catch {
    return [];
  }
}

const fetchEodhdScreenerCandidatesCached = unstable_cache(fetchEodhdScreenerCandidatesUncached, ["eodhd-screener-candidates-v1"], {
  revalidate: REVALIDATE_SCREENER_FILTERED,
});

export async function fetchEodhdScreenerCandidates(args: {
  q: { sector?: string | null; industry?: string | null; code?: string | null };
  limit?: number;
}): Promise<Array<{ ticker: string; name: string; marketCapUsd: number; sector: string | null; industry: string | null }>> {
  return fetchEodhdScreenerCandidatesCached(args);
}

function parseEodhdScreenerRowToUniverseRow(raw: unknown): EodhdTopUniverseRow | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as EodhdScreenerRow;
  const rr = raw as Record<string, unknown>;
  const ticker = typeof r.code === "string" ? r.code.trim().toUpperCase() : "";
  if (!ticker) return null;
  const name = typeof r.name === "string" ? r.name.trim() : "";
  const mc = num(r.market_capitalization);
  if (mc == null || mc <= 0) return null;
  const sector = typeof r.sector === "string" && r.sector.trim() ? r.sector.trim() : null;
  const industry = typeof r.industry === "string" && r.industry.trim() ? r.industry.trim() : null;
  const exchangeRaw = typeof r.exchange === "string" ? r.exchange.trim().toUpperCase() : "";
  return {
    ticker,
    name: name || ticker,
    exchange: exchangeRaw && exchangeRaw !== "US" ? exchangeRaw : null,
    sector,
    industry,
    marketCapUsd: mc,
    adjustedClose: num(r.adjusted_close),
    refund1dP: num(r.refund_1d_p),
    refund5dP: num(r.refund_5d_p),
    refund1mP: refund1mFromRaw(rr),
    refundYtdP: refundYtdFromRaw(rr),
    closes5d: closes5dFromRaw(rr),
    earningsShare: num(r.earnings_share),
  };
}

async function fetchEodhdScreenerPageEtfSector(limit: number, offset: number): Promise<EodhdTopUniverseRow[]> {
  const key = getEodhdApiKey();
  if (!key) return [];

  const filters = JSON.stringify([
    ["exchange", "=", "us"],
    ["sector", "=", "ETFs"],
  ]);
  const params = new URLSearchParams({
    api_token: key,
    fmt: "json",
    sort: "market_capitalization.desc",
    limit: String(Math.max(1, Math.min(100, limit))),
    offset: String(Math.max(0, offset)),
    filters,
  });
  const url = `https://eodhd.com/api/screener?${params.toString()}`;

  try {
    if (!traceEodhdHttp("fetchEodhdScreenerPageEtfSector", { offset, limit })) return [];
    const res = await fetchEodhd(url, { next: { revalidate: REVALIDATE_STATIC } });
    if (!res.ok) return [];
    const json = (await res.json()) as unknown;
    if (!json || typeof json !== "object") return [];
    const data = (json as { data?: unknown }).data;
    if (!Array.isArray(data)) return [];

    const out: EodhdTopUniverseRow[] = [];
    for (const raw of data) {
      const row = parseEodhdScreenerRowToUniverseRow(raw);
      if (!row) continue;
      if (!isLikelyEtfScreenerInstrument(row.name, row.sector, row.industry, raw as Record<string, unknown>)) {
        continue;
      }
      out.push(row);
    }
    return out;
  } catch {
    return [];
  }
}

async function fetchEodhdTopEtfsUncached(limit: number): Promise<EodhdTopUniverseRow[]> {
  const key = getEodhdApiKey();
  /** EODHD screener `limit` max is 100 → the whole ETFs universe is one sector page in the common case. */
  const cap = Math.max(1, Math.min(100, Math.trunc(limit)));
  if (!key) return [];

  const sectorPage = await fetchEodhdScreenerPageEtfSector(cap, 0);
  if (sectorPage.length >= cap) return sectorPage.slice(0, cap);

  const out: EodhdTopUniverseRow[] = [...sectorPage];
  const seen = new Set(out.map((r) => r.ticker));

  for (let offset = 0; offset <= 900 && out.length < cap; offset += 100) {
    const pageLimit = 100;
    const filters = JSON.stringify([["exchange", "=", "us"]]);
    const params = new URLSearchParams({
      api_token: key,
      fmt: "json",
      sort: "market_capitalization.desc",
      limit: String(pageLimit),
      offset: String(offset),
      filters,
    });
    const url = `https://eodhd.com/api/screener?${params.toString()}`;
    try {
      if (!traceEodhdHttp("fetchEodhdTopEtfsUncached", { offset, limit: pageLimit })) break;
      const res = await fetchEodhd(url, { next: { revalidate: REVALIDATE_STATIC } });
      if (!res.ok) break;
      const json = (await res.json()) as unknown;
      if (!json || typeof json !== "object") break;
      const data = (json as { data?: unknown }).data;
      if (!Array.isArray(data) || data.length === 0) break;

      for (const raw of data) {
        const row = parseEodhdScreenerRowToUniverseRow(raw);
        if (!row) continue;
        if (!isLikelyEtfScreenerInstrument(row.name, row.sector, row.industry, raw as Record<string, unknown>)) {
          continue;
        }
        if (seen.has(row.ticker)) continue;
        seen.add(row.ticker);
        out.push(row);
        if (out.length >= cap) break;
      }
    } catch {
      break;
    }
  }

  return out.slice(0, cap);
}

const fetchEodhdTopEtfsCached = unstable_cache(fetchEodhdTopEtfsUncached, ["eodhd-screener-top-etfs-v3-top100"], {
  revalidate: REVALIDATE_STATIC,
});

/** Top US ETFs by screener market cap (for Screener → ETFs tab). */
export async function fetchEodhdTopEtfsByMarketCap(limit = 100): Promise<EodhdTopUniverseRow[]> {
  return fetchEodhdTopEtfsCached(limit);
}

