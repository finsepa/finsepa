/** Shared client/server types for `GET /api/equities/live-quotes` (crypto-style tip batch). */

export type EquityLiveQuoteSource = "yahoo" | "massive" | "tiingo";

export type EquityLiveQuote = {
  price: number;
  previousClose: number | null;
  source: EquityLiveQuoteSource;
  /** Last-good / circuit fallback — not a fresh upstream print. */
  stale: boolean;
  quotedAtSec: number | null;
  /** True when the upstream row had no usable event time and `quotedAtSec` is fetch time. */
  quotedAtInferred?: true;
};

export type EquityLiveQuotesPayload = {
  asOfSec: number;
  quotes: Record<
    string,
    {
      p: number;
      o: number | null;
      s: EquityLiveQuoteSource;
      stale?: boolean;
      t?: number | null;
      /** 1 when `t` is fetch time, not an upstream event time. */
      ti?: 1;
    }
  >;
};

export function equityLiveChangePct(price: number, previousClose: number | null | undefined): number | null {
  // Keep inline (no circular import with live-quote-acceptance). Same formula as equityDailyChangePct.
  if (previousClose == null || !Number.isFinite(previousClose) || previousClose <= 0) return null;
  if (!Number.isFinite(price) || price <= 0) return null;
  return ((price - previousClose) / previousClose) * 100;
}

export function equityLiveChangeAbs(price: number, previousClose: number | null | undefined): number | null {
  if (previousClose == null || !Number.isFinite(previousClose) || previousClose <= 0) return null;
  if (!Number.isFinite(price) || price <= 0) return null;
  return price - previousClose;
}

export function equityLiveQuotesToPayload(
  quotes: Record<string, EquityLiveQuote>,
  asOfSec: number,
): EquityLiveQuotesPayload {
  const out: EquityLiveQuotesPayload["quotes"] = {};
  for (const [sym, q] of Object.entries(quotes)) {
    out[sym] = {
      p: q.price,
      o: q.previousClose,
      s: q.source,
      stale: q.stale || undefined,
      t: q.quotedAtSec,
      ...(q.quotedAtInferred ? { ti: 1 as const } : {}),
    };
  }
  return { asOfSec, quotes: out };
}

export function equityLiveQuotesFromPayload(
  payload: EquityLiveQuotesPayload,
): Record<string, EquityLiveQuote> {
  const out: Record<string, EquityLiveQuote> = {};
  for (const [sym, q] of Object.entries(payload.quotes ?? {})) {
    if (!q || !Number.isFinite(q.p) || q.p <= 0) continue;
    out[sym] = {
      price: q.p,
      previousClose: q.o ?? null,
      source: q.s,
      stale: q.stale === true,
      quotedAtSec: typeof q.t === "number" && Number.isFinite(q.t) ? q.t : null,
      ...(q.ti === 1 ? { quotedAtInferred: true as const } : {}),
    };
  }
  return out;
}

export function findEquityLiveQuote(
  quotes: Record<string, EquityLiveQuote> | null | undefined,
  symbol: string,
): EquityLiveQuote | null {
  if (!quotes) return null;
  const raw = symbol.trim().toUpperCase();
  if (!raw) return null;
  if (quotes[raw]) return quotes[raw]!;
  // Bare vs .INDX / .US
  const bare = raw.includes(".") ? raw.slice(0, raw.lastIndexOf(".")) : raw;
  for (const [k, v] of Object.entries(quotes)) {
    if (k === bare || k.startsWith(`${bare}.`)) return v;
  }
  return null;
}
