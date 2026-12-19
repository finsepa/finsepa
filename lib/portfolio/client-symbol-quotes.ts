/**
 * Browser-side quote helpers for portfolio / transactions.
 * Known crypto bases (BTC, ETH, …) must use `/api/crypto/...` first — stock routes can resolve
 * the same ticker to a different instrument (e.g. BTC → wrong equity price).
 */

import { cryptoRouteBase } from "@/lib/crypto/crypto-symbol-base";
import { isSupportedCryptoAssetSymbol } from "@/lib/crypto/crypto-logo-url";
import { portfolioMarksFromWire, type PortfolioMark } from "@/lib/portfolio/portfolio-live-marks";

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

type PortfolioMarksListener = (marks: Record<string, PortfolioMark>) => void;
const marksListeners = new Set<PortfolioMarksListener>();

/**
 * Every successful live-quotes response (workspace refresh, add/edit/import modals) is published
 * here so the workspace mark ledger sees it, whichever caller issued the request.
 */
export function subscribePortfolioLiveMarks(listener: PortfolioMarksListener): () => void {
  marksListeners.add(listener);
  return () => {
    marksListeners.delete(listener);
  };
}

/** Single-flight identical symbol sets (Strict Mode / double hydrate). */
const liveQuotesInflight = new Map<string, Promise<PortfolioLiveQuotesClientResult>>();

export type PortfolioLiveQuotesClientResult = {
  prices: Record<string, number | null>;
  /** Session-tagged marks (absent for symbols with no price). */
  marks: Record<string, PortfolioMark>;
};

/** One POST for all holding symbols — portfolio live-quotes route (tip overlay + official close policy). */
export async function fetchPortfolioLiveMarksClient(
  symbols: string[],
): Promise<PortfolioLiveQuotesClientResult> {
  const unique = [...new Set(symbols.map((s) => s.trim().toUpperCase()).filter(Boolean))].sort();
  if (!unique.length) return { prices: {}, marks: {} };

  const flightKey = unique.join(",");
  const pending = liveQuotesInflight.get(flightKey);
  if (pending) return pending;

  const empty = (): PortfolioLiveQuotesClientResult => ({
    prices: Object.fromEntries(unique.map((s) => [s, null])),
    marks: {},
  });

  const promise = (async (): Promise<PortfolioLiveQuotesClientResult> => {
    try {
      const res = await fetch("/api/portfolio/live-quotes", {
        method: "POST",
        credentials: "include",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ symbols: unique }),
      });
      if (!res.ok) return empty();
      const data = (await res.json()) as { prices?: Record<string, number | null>; marks?: unknown };
      const prices = data.prices ?? {};
      const out: Record<string, number | null> = {};
      for (const s of unique) {
        const p = prices[s];
        out[s] = typeof p === "number" && Number.isFinite(p) && p > 0 ? p : null;
      }
      const marks = portfolioMarksFromWire(data.marks);
      for (const sym of Object.keys(marks)) {
        if (out[sym] !== marks[sym]!.price) delete marks[sym];
      }
      if (Object.keys(marks).length) {
        for (const l of marksListeners) l(marks);
      }
      return { prices: out, marks };
    } catch {
      return empty();
    } finally {
      liveQuotesInflight.delete(flightKey);
    }
  })();

  liveQuotesInflight.set(flightKey, promise);
  return promise;
}

export async function fetchPortfolioLivePricesClient(
  symbols: string[],
): Promise<Record<string, number | null>> {
  return (await fetchPortfolioLiveMarksClient(symbols)).prices;
}
