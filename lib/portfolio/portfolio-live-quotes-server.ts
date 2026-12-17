import "server-only";

import type { PortfolioHolding } from "@/components/portfolio/portfolio-types";
import { applyLivePricesToHoldings } from "@/lib/portfolio/apply-live-prices-to-holdings";
import { cryptoRouteBase } from "@/lib/crypto/crypto-symbol-base";
import { isPortfolioCryptoSymbol } from "@/lib/portfolio/portfolio-crypto-symbol";
import { getCryptoLiveSpotPriceUsd } from "@/lib/market/crypto-live-price";
import { getCryptoLiveQuotes } from "@/lib/market/crypto-live-quotes";
import { findCryptoLiveQuote } from "@/lib/market/crypto-live-quotes-shared";
import { getCryptoPerformance } from "@/lib/market/crypto-performance";
import { loadEodhdRealtimeQuotes } from "@/lib/market/eodhd-realtime-quotes";
import { toEodhdUsSymbol } from "@/lib/market/eodhd-symbol";
import { resolveLiveTipProvider } from "@/lib/market/live-tip-provider";
import { getStockPerformance } from "@/lib/market/stock-performance";
import { fetchTiingoSnapshotQuotes } from "@/lib/market/tiingo-http";
import {
  portfolioEquityMarkKind,
  resolvePortfolioEquityMarkUsd,
} from "@/lib/portfolio/portfolio-mark-policy";

function realtimeClose(payload: { close?: number } | undefined): number | null {
  const c = payload?.close;
  return typeof c === "number" && Number.isFinite(c) && c > 0 ? c : null;
}

async function performanceLastCloseUsd(sym: string): Promise<number | null> {
  try {
    if (isPortfolioCryptoSymbol(sym)) {
      const p = await getCryptoPerformance(cryptoRouteBase(sym));
      const px = p?.price;
      return typeof px === "number" && Number.isFinite(px) && px > 0 ? px : null;
    }
    const p = await getStockPerformance(sym);
    const px = p?.price;
    return typeof px === "number" && Number.isFinite(px) && px > 0 ? px : null;
  } catch {
    return null;
  }
}

/**
 * Batch live USD marks for portfolio holdings.
 *
 * US equities/ETFs (Phase 2.5):
 * - Regular session: prefer shared Tiingo tip when tip=tiingo, else EODHD realtime,
 *   then official/EOD close.
 * - Outside regular: official/previous close only (never EH as primary mark).
 *
 * Crypto: continuous live path unchanged.
 */
export async function fetchPortfolioLivePricesUsd(symbols: string[]): Promise<Record<string, number | null>> {
  const out: Record<string, number | null> = {};
  const unique = [...new Set(symbols.map((s) => s.trim().toUpperCase()).filter(Boolean))];
  if (!unique.length) return out;

  const markKind = portfolioEquityMarkKind(new Date());
  const tipProvider = resolveLiveTipProvider();

  const stockSyms: string[] = [];
  const cryptoRoute: string[] = [];

  for (const sym of unique) {
    if (isPortfolioCryptoSymbol(sym)) cryptoRoute.push(sym);
    else stockSyms.push(sym);
  }

  const tiingoBySym = new Map<string, { price: number; previousClose: number | null }>();
  // Tiingo tip batch only during RTH — outside RTH tngoLast may be EH and must not mark NAV.
  if (stockSyms.length && tipProvider === "tiingo" && markKind === "regular_live") {
    try {
      const map = await fetchTiingoSnapshotQuotes(stockSyms);
      for (const [sym, q] of map) {
        if (q.price > 0) {
          tiingoBySym.set(sym.trim().toUpperCase(), {
            price: q.price,
            previousClose: q.previousClose,
          });
        }
      }
    } catch {
      /* fall through to EODHD / EOD */
    }
  }

  const eodhdBySym = new Map<string, number>();
  if (stockSyms.length && markKind === "regular_live") {
    const eodhdKeys = stockSyms.map((s) => toEodhdUsSymbol(s));
    const map = await loadEodhdRealtimeQuotes(eodhdKeys);
    for (const sym of stockSyms) {
      const eodhd = toEodhdUsSymbol(sym);
      const p = realtimeClose(map.get(eodhd) ?? map.get(eodhd.split(".")[0] ?? ""));
      if (p != null) eodhdBySym.set(sym, p);
    }
  }

  for (const sym of stockSyms) {
    const tip = tiingoBySym.get(sym);
    const eodhd = eodhdBySym.get(sym) ?? null;
    out[sym] = resolvePortfolioEquityMarkUsd({
      kind: markKind,
      livePrice: markKind === "regular_live" ? (tip?.price ?? eodhd) : null,
      previousClose: tip?.previousClose ?? null,
      officialClose: null, // filled via EOD performance fallback below when needed
      lastKnownGood: null,
    });
  }

  const liveCrypto = cryptoRoute.length
    ? await getCryptoLiveQuotes(cryptoRoute.map((s) => cryptoRouteBase(s))).catch(() => ({}))
    : {};
  await Promise.all(
    cryptoRoute.map(async (sym) => {
      const live = findCryptoLiveQuote(liveCrypto, cryptoRouteBase(sym));
      if (live) {
        out[sym.toUpperCase()] = live.price;
        return;
      }
      try {
        out[sym.toUpperCase()] = await getCryptoLiveSpotPriceUsd(sym);
      } catch {
        out[sym.toUpperCase()] = null;
      }
    }),
  );

  for (const sym of unique) {
    if (!(sym in out)) out[sym] = null;
  }

  const needFallback = unique.filter((sym) => out[sym] == null);
  if (needFallback.length) {
    const fallbacks = await Promise.all(
      needFallback.map(async (sym) => [sym, await performanceLastCloseUsd(sym)] as const),
    );
    for (const [sym, px] of fallbacks) {
      if (px == null) continue;
      if (isPortfolioCryptoSymbol(sym)) {
        out[sym] = px;
        continue;
      }
      // Equity fallback is always an official/EOD close family print.
      out[sym] = resolvePortfolioEquityMarkUsd({
        kind: markKind,
        livePrice: null,
        previousClose: px,
        officialClose: px,
        lastKnownGood: px,
      });
    }
  }

  return out;
}

/** Per-symbol cache lives in {@link loadEodhdRealtimeQuotes} — no extra full-set key. */
export async function fetchPortfolioLivePricesUsdCached(
  symbols: string[],
): Promise<Record<string, number | null>> {
  return fetchPortfolioLivePricesUsd(symbols);
}

export async function quoteHoldingsToMarketServer(
  holdings: PortfolioHolding[],
): Promise<PortfolioHolding[]> {
  if (!holdings.length) return holdings;
  const symbols = [...new Set(holdings.map((h) => h.symbol.trim().toUpperCase()).filter(Boolean))];
  const prices = await fetchPortfolioLivePricesUsdCached(symbols);
  return applyLivePricesToHoldings(holdings, prices);
}
