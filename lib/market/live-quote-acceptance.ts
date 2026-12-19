/**
 * Deterministic live-quote acceptance / merge for comparable quote channels.
 *
 * Client-safe — no server-only imports. Used by the equity live-quote store and
 * asset-page header ingest so older prints never overwrite newer ones.
 */

import type { EquityLiveQuote, EquityLiveQuoteSource } from "@/lib/market/equity-live-quotes-shared";
import {
  resolveInstrumentIdentity,
  type EquityProviderRoutingOptions,
  type MarketAssetClass,
} from "@/lib/market/instrument-identity";

/** Comparable quote channels — must not overwrite each other. */
export type LiveQuoteChannel =
  | "regular_live"
  | "official_close"
  | "pre_market"
  | "after_hours"
  | "overnight"
  | "snapshot"
  | "historical_close";

/** Map a US equity wall session to the extended-hours quote channel (null during RTH / closed). */
export function liveQuoteChannelForUsEquitySession(
  session: "pre" | "regular" | "post" | "overnight" | "closed",
): LiveQuoteChannel | null {
  if (session === "pre") return "pre_market";
  if (session === "post") return "after_hours";
  if (session === "overnight") return "overnight";
  return null;
}

export type AcceptedLiveQuote = EquityLiveQuote & {
  /** Canonical instrument id (`equity:AAPL`). */
  canonicalId: string;
  symbol: string;
  assetClass: MarketAssetClass;
  channel: LiveQuoteChannel;
  currency: string | null;
  /** ISO calendar date of the previous close when known (YYYY-MM-DD). */
  previousCloseDate: string | null;
  /** Wall-clock ingest time — never used as event time for ordering. */
  ingestedAtMs: number;
};

export type LiveQuoteCandidate = {
  symbol: string;
  assetClass?: MarketAssetClass | null;
  channel: LiveQuoteChannel;
  price: number;
  previousClose?: number | null;
  previousCloseDate?: string | null;
  source: EquityLiveQuoteSource | string;
  stale?: boolean;
  /** Market event time (unix seconds). Prefer over fetch completion time. */
  quotedAtSec?: number | null;
  /** `quotedAtSec` is fetch time (upstream had no event time). */
  quotedAtInferred?: boolean;
  currency?: string | null;
};

export type AcceptLiveQuoteResult =
  | { ok: true; quote: AcceptedLiveQuote; reason: "accepted" | "equal_ts_prefer_non_stale" }
  | { ok: false; reason: string };

const LIVE_SOURCES = new Set(["yahoo", "massive", "tiingo", "ws"]);

function normalizeSource(raw: string): EquityLiveQuoteSource | null {
  const s = raw.trim().toLowerCase();
  if (s === "yahoo" || s === "massive" || s === "tiingo") return s;
  // WS prints share the tip wire format as tiingo/yahoo for store consumers.
  if (s === "ws") return "tiingo";
  return null;
}

function isValidPrice(n: unknown): n is number {
  return typeof n === "number" && Number.isFinite(n) && n > 0;
}

/**
 * Daily absolute / percent change for comparable equity RTH quotes.
 * Callers must pass the same previous-close definition (regular session).
 */
export function equityDailyChangeAbs(price: number, previousClose: number | null | undefined): number | null {
  if (!isValidPrice(price)) return null;
  if (previousClose == null || !Number.isFinite(previousClose) || previousClose <= 0) return null;
  return price - previousClose;
}

export function equityDailyChangePct(price: number, previousClose: number | null | undefined): number | null {
  const abs = equityDailyChangeAbs(price, previousClose);
  if (abs == null || previousClose == null || previousClose <= 0) return null;
  return (abs / previousClose) * 100;
}

/**
 * Validate and normalize a candidate. Rejects zero / non-finite / unknown source /
 * empty identity. Does not compare against an existing quote.
 */
export function normalizeLiveQuoteCandidate(
  candidate: LiveQuoteCandidate,
  routing?: EquityProviderRoutingOptions,
): AcceptLiveQuoteResult {
  if (!isValidPrice(candidate.price)) {
    return { ok: false, reason: "invalid_price" };
  }
  const source = normalizeSource(String(candidate.source ?? ""));
  if (!source && !LIVE_SOURCES.has(String(candidate.source ?? "").toLowerCase())) {
    return { ok: false, reason: "invalid_source" };
  }
  const resolvedSource = source ?? ("tiingo" as EquityLiveQuoteSource);
  const identity = resolveInstrumentIdentity({
    symbol: candidate.symbol,
    assetClass: candidate.assetClass ?? routing?.assetClass ?? null,
  });
  if (!identity.symbol || identity.resolution === "empty" || identity.resolution === "malformed") {
    return { ok: false, reason: "invalid_identity" };
  }
  if (identity.assetClass === "crypto" && identity.resolution === "crypto_catalog") {
    // Bare crypto catalog must not enter equity tip channels without explicit equity class.
    if (candidate.assetClass !== "equity" && candidate.assetClass !== "etf") {
      return { ok: false, reason: "crypto_catalog_blocked" };
    }
  }

  const quotedAtSec =
    typeof candidate.quotedAtSec === "number" && Number.isFinite(candidate.quotedAtSec) && candidate.quotedAtSec > 0
      ? Math.floor(candidate.quotedAtSec)
      : null;

  const prev =
    candidate.previousClose != null &&
    Number.isFinite(candidate.previousClose) &&
    (candidate.previousClose as number) > 0
      ? (candidate.previousClose as number)
      : null;

  const quote: AcceptedLiveQuote = {
    canonicalId: identity.canonicalId,
    symbol: identity.symbol,
    assetClass: identity.assetClass,
    channel: candidate.channel,
    price: candidate.price,
    previousClose: prev,
    previousCloseDate: candidate.previousCloseDate?.trim() || null,
    source: resolvedSource,
    stale: candidate.stale === true,
    quotedAtSec,
    ...(candidate.quotedAtInferred === true && quotedAtSec != null ? { quotedAtInferred: true as const } : {}),
    currency: candidate.currency?.trim().toUpperCase() || identity.currency,
    ingestedAtMs: Date.now(),
  };
  return { ok: true, quote, reason: "accepted" };
}

/**
 * Merge policy for the same (canonicalId, channel):
 * - Prefer higher event timestamp when both known.
 * - Equal timestamps: prefer non-stale over stale; otherwise keep existing.
 * - Missing candidate timestamp never overwrites a timestamped existing quote.
 * - Missing existing timestamp allows a timestamped candidate.
 * - Both missing timestamps: accept candidate (last writer for untimed prints).
 *
 * Different channels never merge — caller must key by channel.
 */
export function shouldAcceptLiveQuote(
  existing: AcceptedLiveQuote | null | undefined,
  candidate: AcceptedLiveQuote,
): AcceptLiveQuoteResult {
  if (!existing) return { ok: true, quote: candidate, reason: "accepted" };
  if (existing.canonicalId !== candidate.canonicalId) {
    return { ok: false, reason: "identity_mismatch" };
  }
  if (existing.channel !== candidate.channel) {
    return { ok: false, reason: "channel_mismatch" };
  }
  if (
    existing.currency &&
    candidate.currency &&
    existing.currency !== candidate.currency
  ) {
    return { ok: false, reason: "currency_mismatch" };
  }

  const a = existing.quotedAtSec;
  const b = candidate.quotedAtSec;

  if (a != null && b != null) {
    if (b < a) return { ok: false, reason: "older_event_ts" };
    if (b > a) return { ok: true, quote: candidate, reason: "accepted" };
    // Equal timestamps: prefer fresher (non-stale) correction.
    if (existing.stale && !candidate.stale) {
      return { ok: true, quote: candidate, reason: "equal_ts_prefer_non_stale" };
    }
    if (!existing.stale && candidate.stale) {
      return { ok: false, reason: "equal_ts_keep_non_stale" };
    }
    // Identical timing — keep existing to avoid flip-flop.
    return { ok: false, reason: "equal_ts_keep_existing" };
  }

  if (a != null && b == null) {
    return { ok: false, reason: "untimed_cannot_overwrite_timed" };
  }
  if (a == null && b != null) {
    return { ok: true, quote: candidate, reason: "accepted" };
  }

  // Both untimed — allow update (still never accept invalid prices upstream).
  return { ok: true, quote: candidate, reason: "accepted" };
}

/** Normalize then merge against `existing` for the same channel. */
export function acceptLiveQuote(
  existing: AcceptedLiveQuote | null | undefined,
  candidate: LiveQuoteCandidate,
  routing?: EquityProviderRoutingOptions,
): AcceptLiveQuoteResult {
  const normalized = normalizeLiveQuoteCandidate(candidate, routing);
  if (!normalized.ok) return normalized;
  return shouldAcceptLiveQuote(existing, normalized.quote);
}

/** Convert store `EquityLiveQuote` + symbol into an accepted regular_live quote. */
export function acceptedFromEquityLiveQuote(
  symbol: string,
  q: EquityLiveQuote,
  opts?: { assetClass?: MarketAssetClass | null; channel?: LiveQuoteChannel },
): AcceptedLiveQuote | null {
  const result = normalizeLiveQuoteCandidate({
    symbol,
    assetClass: opts?.assetClass ?? "equity",
    channel: opts?.channel ?? "regular_live",
    price: q.price,
    previousClose: q.previousClose,
    source: q.source,
    stale: q.stale,
    quotedAtSec: q.quotedAtSec,
    quotedAtInferred: q.quotedAtInferred === true,
  });
  return result.ok ? result.quote : null;
}
