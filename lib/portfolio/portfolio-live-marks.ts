/**
 * Session-tagged portfolio marks — one accepted USD mark per holding symbol.
 *
 * Every price source (server live-quotes batch, shared equity tip store, shared crypto poller,
 * Overview EOD performance fill, sessionStorage resume) funnels through {@link acceptPortfolioMark},
 * so Home, Overview cards, Assets table, allocation, asset position cards and the value-chart
 * live tail all read the same accepted price for a symbol.
 *
 * Client-safe — no server-only imports.
 */

import { STOCK_DISPLAY_TZ, usSessionWallClockUnix, usSessionYmdFromUnixSeconds } from "@/lib/market/chart-timestamp-format";
import { usEquityRegularCloseHourMinute } from "@/lib/market/us-equity-exchange-holidays";
import {
  getUsEquityMarketSession,
  lastCompletedUsRegularSessionYmd,
} from "@/lib/market/us-equity-market-session";
import type { PortfolioHolding } from "@/components/portfolio/portfolio-types";
import { isCustomPortfolioSymbol } from "@/lib/portfolio/custom-asset-symbol";
import { isPortfolioCryptoSymbol } from "@/lib/portfolio/portfolio-crypto-symbol";

/**
 * - `regular_live` — US equity print inside that session's 09:30–close window.
 * - `official_close` — US equity official/EOD regular close for `sessionYmd`.
 * - `crypto_live` — 24/7 crypto spot.
 * - `reference` — session-unknown fill (e.g. cached EOD performance); never overrides a real mark.
 */
export type PortfolioMarkKind = "regular_live" | "official_close" | "crypto_live" | "reference";

export type PortfolioMark = {
  price: number;
  kind: PortfolioMarkKind;
  /** US equity session date (America/New_York) the price belongs to; null when unknown. */
  sessionYmd: string | null;
  /** Unix seconds of the print (or of receipt when the source has no timestamp). */
  asOfSec: number | null;
};

/** Compact wire shape on `POST /api/portfolio/live-quotes` (`marks`). */
export type PortfolioMarkWire = { p: number; k: PortfolioMarkKind; d: string | null; t: number | null };

/** Crypto marks older than this are not used for the chart live tail. */
export const PORTFOLIO_CRYPTO_MARK_MAX_AGE_SEC = 15 * 60;

const KINDS: readonly PortfolioMarkKind[] = ["regular_live", "official_close", "crypto_live", "reference"];
const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;

function validPrice(p: unknown): p is number {
  return typeof p === "number" && Number.isFinite(p) && p > 0;
}

/**
 * Structural validity per kind. Equity kinds must carry a real session date; a regular print must
 * carry its own event time inside that session's 09:30–close window (never an inferred "now").
 */
export function isValidPortfolioMark(m: PortfolioMark | null | undefined): m is PortfolioMark {
  if (!m || !validPrice(m.price) || !KINDS.includes(m.kind)) return false;
  if (m.sessionYmd != null && !YMD_RE.test(m.sessionYmd)) return false;
  if (m.asOfSec != null && !(Number.isFinite(m.asOfSec) && m.asOfSec > 0)) return false;
  switch (m.kind) {
    case "regular_live": {
      if (m.sessionYmd == null || m.asOfSec == null) return false;
      if (usSessionYmdFromUnixSeconds(m.asOfSec) !== m.sessionYmd) return false;
      const { openSec, closeSec } = usRegularSessionWindowUnix(m.sessionYmd);
      return m.asOfSec >= openSec && m.asOfSec <= closeSec;
    }
    case "official_close":
      return m.sessionYmd != null && m.asOfSec == null;
    case "crypto_live":
      return m.sessionYmd == null && m.asOfSec != null;
    case "reference":
      return m.sessionYmd == null && m.asOfSec == null;
  }
}

/** Strictly newer event time; equal stamps keep the accepted mark (no flip-flop between feeds). */
function strictlyNewer(prior: PortfolioMark, next: PortfolioMark): boolean {
  return prior.asOfSec != null && next.asOfSec != null && next.asOfSec > prior.asOfSec;
}

/**
 * Whether `next` should replace `prior` for the same symbol.
 * - Real marks beat `reference`; `reference` never beats a real mark.
 * - Crypto: strictly newer `asOfSec` only.
 * - US equity: later session beats earlier; within a session the official close is final (first
 *   accepted close kept); regular prints need a strictly newer event time.
 */
export function acceptPortfolioMark(prior: PortfolioMark | null | undefined, next: PortfolioMark): boolean {
  if (!isValidPortfolioMark(next)) return false;
  if (!isValidPortfolioMark(prior)) return true;

  if (next.kind === "reference") return false;
  if (prior.kind === "reference") return true;

  const priorCrypto = prior.kind === "crypto_live";
  const nextCrypto = next.kind === "crypto_live";
  if (priorCrypto !== nextCrypto) return false;
  if (nextCrypto) return strictlyNewer(prior, next);

  // Both equity kinds — validity guarantees session dates.
  if (next.sessionYmd! > prior.sessionYmd!) return true;
  if (next.sessionYmd! < prior.sessionYmd!) return false;
  if (prior.kind === "official_close") return false;
  if (next.kind === "official_close") return true;
  return strictlyNewer(prior, next);
}

/**
 * Merge incoming marks. Returns the same map reference when nothing was accepted, so callers can
 * skip state updates.
 */
export function mergePortfolioMarks(
  prev: Readonly<Record<string, PortfolioMark>>,
  incoming: Readonly<Record<string, PortfolioMark | null | undefined>>,
): Record<string, PortfolioMark> {
  let next: Record<string, PortfolioMark> | null = null;
  for (const [raw, mark] of Object.entries(incoming)) {
    const sym = raw.trim().toUpperCase();
    if (!sym || !mark) continue;
    const prior = (next ?? prev)[sym];
    if (!acceptPortfolioMark(prior, mark)) continue;
    if (
      prior &&
      prior.price === mark.price &&
      prior.kind === mark.kind &&
      prior.sessionYmd === mark.sessionYmd &&
      prior.asOfSec === mark.asOfSec
    ) {
      continue;
    }
    next ??= { ...prev };
    next[sym] = mark;
  }
  return (next ?? prev) as Record<string, PortfolioMark>;
}

/**
 * Mark from an EOD performance row (`price` = last daily close, `priceDate` = its bar date).
 * US equity with a bar date → `official_close` for that session; anything session-unknown
 * (crypto performance, older cache rows without `priceDate`) → `reference`.
 */
export function portfolioMarkFromPerformance(
  symbol: string,
  perf: { price?: number | null; priceDate?: string | null } | null | undefined,
  now: Date = new Date(),
): PortfolioMark | null {
  const px = perf?.price;
  if (!validPrice(px)) return null;
  const d = perf?.priceDate;
  // Only a session that has actually closed can be an official close (a partial "today" bar or a
  // mis-dated row stays session-unknown).
  if (
    !isPortfolioCryptoSymbol(symbol) &&
    typeof d === "string" &&
    YMD_RE.test(d) &&
    d <= lastCompletedUsRegularSessionYmd(now)
  ) {
    return { price: px, kind: "official_close", sessionYmd: d, asOfSec: null };
  }
  return { price: px, kind: "reference", sessionYmd: null, asOfSec: null };
}

/** Symbol → price for applying marks onto holdings. */
export function portfolioMarkPrices(marks: Readonly<Record<string, PortfolioMark>>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [sym, m] of Object.entries(marks)) {
    if (isValidPortfolioMark(m)) out[sym] = m.price;
  }
  return out;
}

export function portfolioMarkToWire(m: PortfolioMark): PortfolioMarkWire {
  return { p: m.price, k: m.kind, d: m.sessionYmd, t: m.asOfSec };
}

export function portfolioMarksFromWire(raw: unknown): Record<string, PortfolioMark> {
  const out: Record<string, PortfolioMark> = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [sym, w] of Object.entries(raw as Record<string, unknown>)) {
    if (!w || typeof w !== "object") continue;
    const o = w as Partial<PortfolioMarkWire>;
    const mark: PortfolioMark = {
      price: o.p as number,
      kind: o.k as PortfolioMarkKind,
      sessionYmd: typeof o.d === "string" ? o.d : null,
      asOfSec: typeof o.t === "number" ? o.t : null,
    };
    if (isValidPortfolioMark(mark)) out[sym.trim().toUpperCase()] = mark;
  }
  return out;
}

/** 09:30 → regular close (13:00 on early-close days) for `ymd`, unix seconds. */
export function usRegularSessionWindowUnix(ymd: string): { openSec: number; closeSec: number } {
  const { hour, minute } = usEquityRegularCloseHourMinute(ymd);
  return {
    openSec: usSessionWallClockUnix(ymd, 9, 30, STOCK_DISPLAY_TZ),
    closeSec: usSessionWallClockUnix(ymd, hour, minute, STOCK_DISPLAY_TZ),
  };
}

/** Future-stamped prints beyond this skew are rejected as invalid. */
const MAX_FUTURE_SKEW_SEC = 120;

/**
 * A regular-session mark from a tip, or null when the print is stale, extended-hours, from a prior
 * session, or the wall clock is outside today's regular session.
 */
export function equityRegularLiveMark(
  quote: { price: number; stale?: boolean; quotedAtSec?: number | null; quotedAtInferred?: boolean },
  now: Date = new Date(),
): PortfolioMark | null {
  if (!validPrice(quote.price) || quote.stale === true) return null;
  if (getUsEquityMarketSession(now) !== "regular") return null;
  // Untimed (or fetch-time-stamped) prints cannot prove which session they belong to.
  if (quote.quotedAtInferred === true) return null;
  const t = quote.quotedAtSec;
  if (typeof t !== "number" || !Number.isFinite(t) || t <= 0) return null;
  const nowSec = Math.floor(now.getTime() / 1000);
  if (t > nowSec + MAX_FUTURE_SKEW_SEC) return null;
  const todayYmd = usSessionYmdFromUnixSeconds(nowSec);
  if (usSessionYmdFromUnixSeconds(t) !== todayYmd) return null;
  const { openSec, closeSec } = usRegularSessionWindowUnix(todayYmd);
  if (t < openSec || t > closeSec) return null;
  return { price: quote.price, kind: "regular_live", sessionYmd: todayYmd, asOfSec: Math.min(t, nowSec) };
}

/**
 * Verified last regular-session print for `sessionYmd` (used after that session's close, before
 * the official/EOD close publishes). The print's own event time must fall inside the session's
 * 09:30–close window, so extended-hours and untimed prints never qualify.
 */
export function equityLastRegularPrintMark(
  quote: { price: number; stale?: boolean; quotedAtSec?: number | null; quotedAtInferred?: boolean },
  sessionYmd: string,
  now: Date = new Date(),
): PortfolioMark | null {
  if (!validPrice(quote.price) || quote.stale === true || quote.quotedAtInferred === true) return null;
  if (!YMD_RE.test(sessionYmd)) return null;
  const t = quote.quotedAtSec;
  if (typeof t !== "number" || !Number.isFinite(t) || t <= 0) return null;
  const nowSec = Math.floor(now.getTime() / 1000);
  if (t > nowSec + MAX_FUTURE_SKEW_SEC) return null;
  if (usSessionYmdFromUnixSeconds(t) !== sessionYmd) return null;
  const { openSec, closeSec } = usRegularSessionWindowUnix(sessionYmd);
  if (t < openSec || t > closeSec) return null;
  return { price: quote.price, kind: "regular_live", sessionYmd, asOfSec: Math.min(t, nowSec) };
}

/** US equity session a portfolio mark must belong to right now (today in RTH, else last close). */
export function portfolioExpectedEquitySessionYmd(now: Date = new Date()): string {
  return getUsEquityMarketSession(now) === "regular"
    ? usSessionYmdFromUnixSeconds(Math.floor(now.getTime() / 1000))
    : lastCompletedUsRegularSessionYmd(now);
}

export type PortfolioPendingMarks = {
  /** Session the marks should be on (`portfolioExpectedEquitySessionYmd`). */
  expectedSessionYmd: string;
  /** Open equity positions still priced from an earlier session (or a session-unknown fill). */
  symbols: string[];
  /** Earliest known session among those marks; null when only session-unknown fills. */
  asOfYmd: string | null;
};

/**
 * Open US equity positions whose accepted mark is not on the expected session — shown as
 * last-known, never as current. Missing marks are not flagged (nothing is displayed as a mark).
 */
export function portfolioPendingMarks(
  holdings: readonly PortfolioHolding[],
  marks: Readonly<Record<string, PortfolioMark>>,
  now: Date = new Date(),
): PortfolioPendingMarks {
  return portfolioPendingMarksForSession(holdings, marks, portfolioExpectedEquitySessionYmd(now));
}

export function portfolioPendingMarksForSession(
  holdings: readonly PortfolioHolding[],
  marks: Readonly<Record<string, PortfolioMark>>,
  expectedSessionYmd: string,
): PortfolioPendingMarks {
  const symbols = new Set<string>();
  let asOfYmd: string | null = null;
  for (const h of holdings) {
    if (!(h.shares > 0)) continue;
    const sym = h.symbol.trim().toUpperCase();
    if (!sym || isCustomPortfolioSymbol(sym) || isPortfolioCryptoSymbol(sym)) continue;
    const m = marks[sym];
    if (!isValidPortfolioMark(m) || m.kind === "crypto_live") continue;
    if (m.kind !== "reference" && m.sessionYmd! >= expectedSessionYmd) continue;
    symbols.add(sym);
    if (m.sessionYmd != null && (asOfYmd == null || m.sessionYmd < asOfYmd)) asOfYmd = m.sessionYmd;
  }
  return { expectedSessionYmd, symbols: [...symbols].sort(), asOfYmd };
}

export type PortfolioLiveValuation = {
  /** Equity at accepted marks + net cash — same formula as the Value cards. */
  navUsd: number;
  /** Valuation date for daily-sampled chart ranges. */
  tailYmd: string;
  /** Valuation instant for intraday-sampled chart ranges (unix seconds). */
  tailTimeSec: number;
};

function utcYmd(sec: number): string {
  return new Date(sec * 1000).toISOString().slice(0, 10);
}

/**
 * Current valuation for a scope when — and only when — every open position is priced by an
 * accepted, displayed mark from one coherent session. Returns null for partial / stale / mixed
 * marks so the chart keeps its server history untouched.
 */
export function portfolioLiveValuation(args: {
  holdings: readonly PortfolioHolding[];
  cashUsd: number;
  marks: Readonly<Record<string, PortfolioMark>>;
  now?: Date;
}): PortfolioLiveValuation | null {
  const now = args.now ?? new Date();
  const nowSec = Math.floor(now.getTime() / 1000);
  if (!Number.isFinite(args.cashUsd)) return null;

  const session = getUsEquityMarketSession(now);
  const expectedEquitySession = portfolioExpectedEquitySessionYmd(now);

  let equityUsd = 0;
  let hasEquity = false;
  let hasCrypto = false;
  /** Latest real event time among the marks (official close → that session's close). */
  let eventSec = 0;
  for (const h of args.holdings) {
    if (!(h.shares > 0)) continue;
    const sym = h.symbol.trim().toUpperCase();
    if (!sym || isCustomPortfolioSymbol(sym)) return null;
    const mark = args.marks[sym];
    if (!isValidPortfolioMark(mark) || mark.kind === "reference") return null;
    // Display must already carry this mark (no half-applied state).
    if (Math.abs(h.marketPrice - mark.price) > 1e-9) return null;
    if (!Number.isFinite(h.currentValue)) return null;

    if (isPortfolioCryptoSymbol(sym)) {
      if (mark.kind !== "crypto_live") return null;
      if (mark.asOfSec == null || nowSec - mark.asOfSec > PORTFOLIO_CRYPTO_MARK_MAX_AGE_SEC) return null;
      hasCrypto = true;
      eventSec = Math.max(eventSec, mark.asOfSec);
    } else {
      if (mark.kind === "crypto_live") return null;
      if (mark.sessionYmd !== expectedEquitySession) return null;
      if (session === "regular" && mark.kind !== "regular_live") return null;
      hasEquity = true;
      eventSec = Math.max(
        eventSec,
        mark.asOfSec ?? usRegularSessionWindowUnix(mark.sessionYmd!).closeSec,
      );
    }
    equityUsd += h.currentValue;
  }

  // Never slide a valuation forward to "now": the tail sits at the latest mark's own event time.
  const tailTimeSec = Math.min(nowSec, eventSec);

  // Crypto daily bars are UTC-dated; equity sessions are New York dated.
  const tailYmd = hasCrypto
    ? [utcYmd(tailTimeSec), usSessionYmdFromUnixSeconds(tailTimeSec)].sort().at(-1)!
    : expectedEquitySession;

  if (!hasEquity && !hasCrypto) {
    // Cash-only: value is the ledger balance; no market session involved.
    return { navUsd: args.cashUsd, tailYmd: usSessionYmdFromUnixSeconds(nowSec), tailTimeSec: nowSec };
  }
  return { navUsd: equityUsd + args.cashUsd, tailYmd, tailTimeSec };
}
