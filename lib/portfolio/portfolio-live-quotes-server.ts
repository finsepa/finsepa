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
import type { EodhdRealtimePayload } from "@/lib/market/eodhd-realtime";
import { toEodhdUsSymbol } from "@/lib/market/eodhd-symbol";
import { resolveLiveTipProvider } from "@/lib/market/live-tip-provider";
import { getStockPerformance } from "@/lib/market/stock-performance";
import { fetchTiingoSnapshotQuotes } from "@/lib/market/tiingo-http";
import { portfolioEquityMarkKind } from "@/lib/portfolio/portfolio-mark-policy";
import { lastCompletedUsRegularSessionYmd } from "@/lib/market/us-equity-market-session";
import {
  equityLastRegularPrintMark,
  equityRegularLiveMark,
  portfolioMarkFromPerformance,
  type PortfolioMark,
} from "@/lib/portfolio/portfolio-live-marks";

function realtimeMark(payload: EodhdRealtimePayload | undefined, now: Date): PortfolioMark | null {
  const c = payload?.close;
  if (typeof c !== "number" || !Number.isFinite(c) || c <= 0) return null;
  const ts = payload?.timestamp;
  return equityRegularLiveMark(
    { price: c, quotedAtSec: typeof ts === "number" && Number.isFinite(ts) ? ts : null },
    now,
  );
}

async function performanceCloseMark(sym: string): Promise<PortfolioMark | null> {
  try {
    const p = isPortfolioCryptoSymbol(sym)
      ? await getCryptoPerformance(cryptoRouteBase(sym))
      : await getStockPerformance(sym);
    return portfolioMarkFromPerformance(sym, p);
  } catch {
    return null;
  }
}

async function sameSessionRegularEvidence(
  symbols: string[],
  sessionYmd: string,
  now: Date,
  tipProvider: ReturnType<typeof resolveLiveTipProvider>,
): Promise<Record<string, PortfolioMark>> {
  const out: Record<string, PortfolioMark> = {};
  if (tipProvider === "tiingo") {
    try {
      const map = await fetchTiingoSnapshotQuotes(symbols);
      for (const [sym, q] of map) {
        const mark = equityLastRegularPrintMark(q, sessionYmd, now);
        if (mark) out[sym.trim().toUpperCase()] = mark;
      }
    } catch {
      /* fall through to EODHD */
    }
  }
  const rest = symbols.filter((s) => !out[s]);
  if (rest.length) {
    const map = await loadEodhdRealtimeQuotes(rest.map((s) => toEodhdUsSymbol(s))).catch(
      () => new Map<string, EodhdRealtimePayload>(),
    );
    for (const sym of rest) {
      const eodhd = toEodhdUsSymbol(sym);
      const p = map.get(eodhd) ?? map.get(eodhd.split(".")[0] ?? "");
      const c = p?.close;
      const ts = p?.timestamp;
      if (typeof c !== "number") continue;
      const mark = equityLastRegularPrintMark(
        { price: c, quotedAtSec: typeof ts === "number" && Number.isFinite(ts) ? ts : null },
        sessionYmd,
        now,
      );
      if (mark) out[sym] = mark;
    }
  }
  return out;
}

/**
 * Batch session-tagged USD marks for portfolio holdings.
 *
 * US equities/ETFs (Phase 2.5 policy):
 * - Regular session: shared Tiingo tip when tip=tiingo, else EODHD realtime — only prints stamped
 *   inside today's 09:30–close window; otherwise the official/EOD close.
 * - Outside regular: official/EOD close only (never EH as primary mark).
 *
 * Crypto: continuous live path.
 */
export async function fetchPortfolioLiveMarksUsd(
  symbols: string[],
  now: Date = new Date(),
): Promise<Record<string, PortfolioMark | null>> {
  const out: Record<string, PortfolioMark | null> = {};
  const unique = [...new Set(symbols.map((s) => s.trim().toUpperCase()).filter(Boolean))];
  if (!unique.length) return out;

  const nowSec = Math.floor(now.getTime() / 1000);
  const markKind = portfolioEquityMarkKind(now);
  const tipProvider = resolveLiveTipProvider();

  const stockSyms: string[] = [];
  const cryptoRoute: string[] = [];
  for (const sym of unique) {
    if (isPortfolioCryptoSymbol(sym)) cryptoRoute.push(sym);
    else stockSyms.push(sym);
  }

  if (stockSyms.length && markKind === "regular_live") {
    if (tipProvider === "tiingo") {
      try {
        const map = await fetchTiingoSnapshotQuotes(stockSyms);
        for (const [sym, q] of map) {
          const mark = equityRegularLiveMark(q, now);
          if (mark) out[sym.trim().toUpperCase()] = mark;
        }
      } catch {
        /* fall through to EODHD / EOD */
      }
    }
    const needRealtime = stockSyms.filter((s) => !out[s]);
    if (needRealtime.length) {
      const map = await loadEodhdRealtimeQuotes(needRealtime.map((s) => toEodhdUsSymbol(s)));
      for (const sym of needRealtime) {
        const eodhd = toEodhdUsSymbol(sym);
        const mark = realtimeMark(map.get(eodhd) ?? map.get(eodhd.split(".")[0] ?? ""), now);
        if (mark) out[sym] = mark;
      }
    }
  }

  const liveCrypto = cryptoRoute.length
    ? await getCryptoLiveQuotes(cryptoRoute.map((s) => cryptoRouteBase(s))).catch(() => ({}))
    : {};
  await Promise.all(
    cryptoRoute.map(async (sym) => {
      const live = findCryptoLiveQuote(liveCrypto, cryptoRouteBase(sym));
      const px = live?.price ?? (await getCryptoLiveSpotPriceUsd(sym).catch(() => null));
      if (typeof px === "number" && Number.isFinite(px) && px > 0) {
        out[sym] = { price: px, kind: "crypto_live", sessionYmd: null, asOfSec: nowSec };
      }
    }),
  );

  const needFallback = unique.filter((sym) => !out[sym]);
  if (needFallback.length) {
    const fallbacks = await Promise.all(
      needFallback.map(async (sym) => [sym, await performanceCloseMark(sym)] as const),
    );
    for (const [sym, mark] of fallbacks) out[sym] = mark;
  }

  // Post-close gap: the EOD row can still be an earlier session for ~1h after the bell. Only a
  // print whose own timestamp is inside the expected session's regular window may stand in for
  // the pending official close; otherwise the prior close stays tagged with its own session.
  if (stockSyms.length && markKind === "official_close") {
    const expected = lastCompletedUsRegularSessionYmd(now);
    const gap = stockSyms.filter((sym) => {
      const m = out[sym];
      return !m || m.kind === "reference" || (m.sessionYmd ?? "") < expected;
    });
    if (gap.length) {
      const evidence = await sameSessionRegularEvidence(gap, expected, now, tipProvider);
      for (const [sym, mark] of Object.entries(evidence)) out[sym] = mark;
    }
  }

  for (const sym of unique) {
    if (!(sym in out)) out[sym] = null;
  }
  return out;
}

export async function fetchPortfolioLivePricesUsd(symbols: string[]): Promise<Record<string, number | null>> {
  const marks = await fetchPortfolioLiveMarksUsd(symbols);
  return Object.fromEntries(Object.entries(marks).map(([sym, m]) => [sym, m?.price ?? null]));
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
