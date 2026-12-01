import "server-only";

import {
  REVALIDATE_STOCK_1D_LIVE_CHART,
  REVALIDATE_STOCK_1D_LIVE_SPOT,
} from "@/lib/data/cache-policy";
import { sharedLiveCacheGet } from "@/lib/market/live-equity-shared-cache";
import { fetchMassiveUsStockLiveQuote } from "@/lib/market/massive-us-stock-snapshot";
import { resolveStockDataTicker, stockFeelTestApproach } from "@/lib/market/stock-feel-test-aliases";
import { yahooSymbolForEquity } from "@/lib/market/yahoo-equity-symbol";
import {
  fetchYahooChartExtendedHoursQuote,
  fetchYahooChartLastQuote,
  type YahooChartExtendedHoursQuote,
  type YahooChartLastQuote,
} from "@/lib/market/yahoo-chart-quote";

export type LiveTipProvider = "yahoo" | "massive";

export type LiveEquityTip = {
  price: number;
  /** Prefer not to trust for % — callers should overlay EODHD / official close. */
  previousClose: number | null;
  quotedAtSec: number;
  source: "yahoo" | "massive";
};

export type LiveEquity1dBar = { time: number; value: number };

const TIP_TTL_MS = REVALIDATE_STOCK_1D_LIVE_SPOT * 1000;
const BARS_TTL_MS = REVALIDATE_STOCK_1D_LIVE_CHART * 1000;

/**
 * Global tip provider for allowlisted / `*` live equities.
 * Feel-test aliases still win per-route (`TSLA_MASSIVE` → massive tip).
 * `LIVE_TIP_PROVIDER=massive` flips the default tip; 1D bars stay Yahoo.
 */
export function resolveLiveTipProvider(routeTicker?: string): LiveTipProvider {
  const approach = routeTicker ? stockFeelTestApproach(routeTicker) : null;
  if (approach === "massive") return "massive";
  if (approach === "yahoo") return "yahoo";
  const raw = (process.env.LIVE_TIP_PROVIDER ?? "yahoo").trim().toLowerCase();
  return raw === "massive" ? "massive" : "yahoo";
}

function positive(n: unknown): number | null {
  const v = typeof n === "string" || typeof n === "number" ? Number(n) : NaN;
  return Number.isFinite(v) && v > 0 ? v : null;
}

async function fetchYahoo1mPrePostBarsUncached(yahooSymbol: string): Promise<LiveEquity1dBar[]> {
  const sym = yahooSymbol.trim();
  if (!sym) return [];

  const url =
    `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}` +
    `?interval=1m&range=5d&includePrePost=true`;

  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 6_000);
  try {
    const res = await fetch(url, {
      signal: ac.signal,
      cache: "no-store",
      headers: {
        Accept: "application/json",
        "User-Agent": "Mozilla/5.0 (compatible; Finsepa/1.0)",
      },
    });
    if (!res.ok) return [];
    const json = (await res.json()) as {
      chart?: {
        result?: Array<{
          timestamp?: number[];
          indicators?: { quote?: Array<{ close?: Array<number | null> }> };
        }>;
        error?: unknown;
      };
    };
    if (json.chart?.error) return [];
    const result = json.chart?.result?.[0];
    const ts = result?.timestamp ?? [];
    const closes = result?.indicators?.quote?.[0]?.close ?? [];
    const out: LiveEquity1dBar[] = [];
    for (let i = 0; i < ts.length; i++) {
      const time = typeof ts[i] === "number" ? Math.floor(ts[i]!) : null;
      const value = positive(closes[i]);
      if (time == null || value == null) continue;
      out.push({ time, value });
    }
    return out;
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Live tip for an equity / ETF / index. Uses shared TTL cache.
 * `finsepaSymbol` may be a feel-test route (`TSLA_YAHOO`) or provider symbol (`GSPC.INDX`).
 */
export async function getLiveEquityTip(finsepaSymbol: string): Promise<LiveEquityTip | null> {
  const route = finsepaSymbol.trim().toUpperCase();
  if (!route) return null;
  const dataTicker = resolveStockDataTicker(route);
  const provider = resolveLiveTipProvider(route);
  const yahooSym = yahooSymbolForEquity(dataTicker);
  if (!yahooSym && provider === "yahoo") return null;

  const cacheKey = `live-tip|${provider}|${dataTicker}|${yahooSym ?? ""}`;
  return sharedLiveCacheGet(
    cacheKey,
    TIP_TTL_MS,
    async () => {
      if (provider === "massive") {
        const massive = await fetchMassiveUsStockLiveQuote(dataTicker);
        if (massive) {
          return {
            price: massive.price,
            previousClose: massive.previousClose,
            quotedAtSec: massive.quotedAtSec,
            source: "massive" as const,
          };
        }
        // Fall through to Yahoo if Massive is unset / fails.
      }
      if (!yahooSym) return null;
      const yahoo = await fetchYahooChartLastQuote(yahooSym);
      if (!yahoo) return null;
      return {
        price: yahoo.price,
        previousClose: yahoo.previousClose,
        quotedAtSec: yahoo.quotedAtSec,
        source: "yahoo" as const,
      };
    },
    (v) => v != null && Number.isFinite(v.price) && v.price > 0,
  );
}

/** Yahoo extended-hours print (pre/AH header) — shared cache. */
export async function getLiveEquityExtendedHoursQuote(
  finsepaSymbol: string,
  now: Date = new Date(),
): Promise<YahooChartExtendedHoursQuote | null> {
  const dataTicker = resolveStockDataTicker(finsepaSymbol);
  const yahooSym = yahooSymbolForEquity(dataTicker);
  if (!yahooSym) return null;
  const session = Math.floor(now.getTime() / 60_000); // bucket by minute for cache key
  return sharedLiveCacheGet(
    `live-ext|${yahooSym}|${session}`,
    TIP_TTL_MS,
    () => fetchYahooChartExtendedHoursQuote(yahooSym, now),
    (v) => v != null && Number.isFinite(v.price) && v.price > 0,
  );
}

/**
 * Yahoo 1m includePrePost bars for multi-session / live 1D — shared ~30s cache.
 * Always Yahoo (Massive tip does not replace history).
 */
export async function getLiveEquity1dBars(finsepaSymbol: string): Promise<LiveEquity1dBar[]> {
  const dataTicker = resolveStockDataTicker(finsepaSymbol);
  const yahooSym = yahooSymbolForEquity(dataTicker);
  if (!yahooSym) return [];
  return sharedLiveCacheGet(
    `live-1d-bars|${yahooSym}`,
    BARS_TTL_MS,
    () => fetchYahoo1mPrePostBarsUncached(yahooSym),
    (bars) => Array.isArray(bars) && bars.length > 0,
  );
}

/** @internal test helper */
export async function getLiveEquityYahooLastQuoteCached(
  yahooSymbol: string,
): Promise<YahooChartLastQuote | null> {
  return sharedLiveCacheGet(
    `yahoo-last|${yahooSymbol}`,
    TIP_TTL_MS,
    () => fetchYahooChartLastQuote(yahooSymbol),
    (v) => v != null,
  );
}
