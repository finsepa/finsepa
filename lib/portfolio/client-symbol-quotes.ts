/**
 * Browser-side quote helpers for portfolio / transactions.
 * Known crypto bases (BTC, ETH, …) must use `/api/crypto/...` first — stock routes can resolve
 * the same ticker to a different instrument (e.g. BTC → wrong equity price).
 */

import { cryptoRouteBase } from "@/lib/crypto/crypto-symbol-base";
import { isSupportedCryptoAssetSymbol } from "@/lib/crypto/crypto-logo-url";

function routeKey(symbol: string): string {
  return cryptoRouteBase(symbol.trim());
}

/** When true, never prefer `/api/stocks/...` for this symbol (avoids ticker collisions with equities). */
function preferCryptoQuotesFirst(symbol: string): boolean {
  return isSupportedCryptoAssetSymbol(routeKey(symbol));
}

async function readPerformancePrice(res: Response): Promise<number | null> {
  if (!res.ok) return null;
  const data = (await res.json()) as { price?: number | null };
  if (typeof data.price === "number" && Number.isFinite(data.price) && data.price > 0) {
    return data.price;
  }
  return null;
}

async function readPriceOnDate(res: Response): Promise<number | null> {
  if (!res.ok) return null;
  const data = (await res.json()) as { price?: number | null };
  if (typeof data.price === "number" && Number.isFinite(data.price) && data.price > 0) {
    return data.price;
  }
  return null;
}

async function fetchCryptoLivePrice(symbol: string): Promise<number | null> {
  const enc = encodeURIComponent(routeKey(symbol));
  // Same order as server `getCryptoLiveSpotPriceUsd`: daily-based performance first (matches crypto asset headline).
  try {
    const perfRes = await fetch(`/api/crypto/${enc}/performance`, { cache: "no-store" });
    const perf = await readPerformancePrice(perfRes);
    if (perf != null) return perf;
  } catch {
    /* fall through */
  }
  try {
    const liveRes = await fetch(`/api/crypto/${enc}/live-price`, { cache: "no-store" });
    return await readPerformancePrice(liveRes);
  } catch {
    return null;
  }
}

async function fetchStockLivePrice(symbol: string): Promise<number | null> {
  const enc = encodeURIComponent(symbol.trim());
  try {
    const liveRes = await fetch(`/api/stocks/${enc}/live-price`, { cache: "no-store" });
    const spot = await readPerformancePrice(liveRes);
    if (spot != null) return spot;
  } catch {
    /* fall through */
  }
  try {
    const stockRes = await fetch(`/api/stocks/${enc}/performance`);
    return await readPerformancePrice(stockRes);
  } catch {
    return null;
  }
}

async function fetchCryptoPriceOnDate(symbol: string, ymd: string): Promise<number | null> {
  const enc = encodeURIComponent(routeKey(symbol));
  const d = encodeURIComponent(ymd);
  try {
    const cryptoRes = await fetch(`/api/crypto/${enc}/price-on-date?date=${d}`);
    return await readPriceOnDate(cryptoRes);
  } catch {
    return null;
  }
}

async function fetchStockPriceOnDate(symbol: string, ymd: string): Promise<number | null> {
  const enc = encodeURIComponent(symbol.trim());
  const d = encodeURIComponent(ymd);
  try {
    const stockRes = await fetch(`/api/stocks/${enc}/price-on-date?date=${d}`);
    return await readPriceOnDate(stockRes);
  } catch {
    return null;
  }
}

export async function fetchPriceOnDateClient(symbol: string, ymd: string): Promise<number | null> {
  if (preferCryptoQuotesFirst(symbol)) {
    const c = await fetchCryptoPriceOnDate(symbol, ymd);
    if (c != null) return c;
    return null;
  }
  const s = await fetchStockPriceOnDate(symbol, ymd);
  if (s != null) return s;
  return fetchCryptoPriceOnDate(symbol, ymd);
}

export async function fetchLiveMarketPriceClient(symbol: string): Promise<number | null> {
  const batch = await fetchPortfolioLivePricesClient([symbol]);
  const p = batch[symbol.trim().toUpperCase()];
  return p ?? null;
}

/** Single-flight identical symbol sets (Strict Mode / double hydrate). */
const liveQuotesInflight = new Map<string, Promise<Record<string, number | null>>>();

/** One POST for all holding symbols — portfolio live-quotes route (tip overlay + official close policy). */
export async function fetchPortfolioLivePricesClient(
  symbols: string[],
): Promise<Record<string, number | null>> {
  const unique = [...new Set(symbols.map((s) => s.trim().toUpperCase()).filter(Boolean))].sort();
  if (!unique.length) return {};

  const flightKey = unique.join(",");
  const pending = liveQuotesInflight.get(flightKey);
  if (pending) return pending;

  const promise = (async (): Promise<Record<string, number | null>> => {
    try {
      const res = await fetch("/api/portfolio/live-quotes", {
        method: "POST",
        credentials: "include",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ symbols: unique }),
      });
      if (!res.ok) return Object.fromEntries(unique.map((s) => [s, null]));
      const data = (await res.json()) as { prices?: Record<string, number | null> };
      const prices = data.prices ?? {};
      const out: Record<string, number | null> = {};
      for (const s of unique) {
        const p = prices[s];
        out[s] = typeof p === "number" && Number.isFinite(p) && p > 0 ? p : null;
      }
      return out;
    } catch {
      return Object.fromEntries(unique.map((s) => [s, null]));
    } finally {
      liveQuotesInflight.delete(flightKey);
    }
  })();

  liveQuotesInflight.set(flightKey, promise);
  return promise;
}
