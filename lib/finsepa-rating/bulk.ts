/**
 * Local bulk Preview backfill (separate from the daily scheduler and the Pro request queue): candidate
 * selection from EODHD listing data, request pacing and credit budgeting. Generation itself uses the
 * unchanged Preview pipeline.
 */

import { normalizeRatingTicker } from "@/lib/finsepa-rating/record";

export type BulkSymbolRow = { code: string; name: string; exchange: string; type: string; currency: string; isin: string | null };
export type BulkScreenerRow = { code: string; marketCap: number; close: number | null; avgVolume: number | null; industry?: string };
export type BulkCandidate = { ticker: string; name: string; exchange: string; marketCap: number; liquid: boolean; tier: "major" | "otc" };

export const MAJOR_EXCHANGES = /^(NYSE|NASDAQ|NYSE ARCA|NYSE MKT|NYSE AMERICAN|AMEX|BATS|CBOE BZX|NYSEARCA)$/i;
/** Fallback tier: OTCQX / OTCQB only (never Pink, Grey or Expert Market). */
export const OTC_QUALITY_EXCHANGES = /^(OTCQX|OTCQB)$/i;
/** Major exchanges plus OTCQX/OTCQB, for refreshing previously bulk-validated OTC records only. */
export const PREVIEW_REFRESH_OTC_EXCHANGES = /^(NYSE|NASDAQ|NYSE ARCA|NYSE MKT|NYSE AMERICAN|AMEX|BATS|CBOE BZX|NYSEARCA|OTCQX|OTCQB)$/i;

/**
 * Exchange rule for a scheduled Preview regeneration: only a ticker on the persisted bulk OTC
 * whitelist that already has a Preview record may stay on OTCQX/OTCQB; everything else (new
 * listings, Pro requests) keeps the default major-exchange policy (undefined).
 */
export function previewExchangeOverride(ticker: string, hasEntry: boolean, otcWhitelist: ReadonlySet<string>): RegExp | undefined {
  return hasEntry && otcWhitelist.has(normalizeRatingTicker(ticker)) ? PREVIEW_REFRESH_OTC_EXCHANGES : undefined;
}

const FUND_NAME = /\b(trust|fund|portfolio|income|municipal|muni|bond|yield|closed[- ]end|tax[- ]?(free|advantaged|exempt)|strategic|opportunit(y|ies)|premium|dividend|credit|infrastructure|global equity|total return)\b/i;

/**
 * Closed-end funds and SPACs typed as common stock: blank-check shells (industry or name) and
 * asset-management listings with fund-like names (BTZ, NXP). Operating asset managers and BDCs
 * ("... Capital Corp", "Blackstone Inc") are kept.
 */
export function isFundOrShell(name: string, industry: string | undefined | null): boolean {
  const ind = (industry ?? "").trim();
  if (/shell compan/i.test(ind) || /\b(blank check|spac)\b/i.test(name)) return true;
  if (/\b(acquisition|merger)\s+(corp|corporation|company|co|inc|ltd|limited|holdings?)\b/i.test(name)) return true;
  if (/asset management|closed[- ]end/i.test(ind) && FUND_NAME.test(name)) return true;
  return /\b(closed[- ]end|interval fund)\b/i.test(ind);
}
/** Plain tickers plus one-letter share classes (BRK-B, BF-B, MOG-A). */
const TICKER_SHAPE = /^[A-Z]{1,5}(-[A-F])?$/;
/** Nasdaq fifth-letter suffixes for warrants, units, rights, preferred, bankruptcy. */
const NASDAQ_DERIVATIVE = /^[A-Z]{4}[WURPQ]$/;
const EXCLUDED_NAME =
  /\b(warrants?|units?|rights?|preferred|pref|notes?|debentures?|acquisition\s+(corp|corporation|company|co|inc)|blank\s+check|spac|fund|etf|etn|trust\s+units?)\b/i;
export const BULK_MIN_LIQUIDITY_USD = 1_000_000;

/**
 * Name-based exclusion of non-common lines, without catching operating companies: "Preferred Bank",
 * partnership common units ("... LP Unit") and ADRs of preferred shares (CEMIG) are kept.
 */
export function isExcludedName(name: string): boolean {
  let n = name.replace(/\bpreferred\s+bank\b/gi, "bank");
  if (/\b(l\.?p\.?|partners)\b/i.test(n)) n = n.replace(/\b(common\s+)?units?\b/gi, "");
  if (/\b(adrs?|ads|american depositary)\b/i.test(n)) n = n.replace(/\bpreferred\b|\bpref\b/gi, "");
  return EXCLUDED_NAME.test(n);
}

/**
 * Active US-listed common stocks and ADRs on major exchanges, deduped by ticker and ISIN, ordered by
 * liquidity tier then market cap (active listings without screener data last). ETFs, funds, preferred, warrants, units, rights and SPACs are excluded.
 */
export function selectBulkCandidates(
  symbols: BulkSymbolRow[],
  screener: BulkScreenerRow[],
  isRated: (ticker: string) => boolean,
  opts: { tier?: "major" | "otc"; excluded?: Set<string> } = {},
): BulkCandidate[] {
  const tier = opts.tier ?? "major";
  const exchanges = tier === "otc" ? OTC_QUALITY_EXCHANGES : MAJOR_EXCHANGES;
  const caps = new Map<string, BulkScreenerRow>();
  for (const r of screener) {
    const k = normalizeRatingTicker(r.code);
    const prev = caps.get(k);
    if (r.marketCap > 0 && (!prev || r.marketCap > prev.marketCap)) caps.set(k, r);
  }
  const byIsin = new Map<string, BulkCandidate>();
  const byTicker = new Map<string, BulkCandidate>();
  for (const s of symbols) {
    const ticker = normalizeRatingTicker(s.code);
    if (s.type !== "Common Stock" || !exchanges.test(s.exchange) || (s.currency && s.currency !== "USD")) continue;
    const cap = caps.get(ticker) ?? { code: ticker, marketCap: 0, close: null, avgVolume: null };
    if (isExcludedName(s.name) || isFundOrShell(s.name, cap.industry)) {
      opts.excluded?.add(ticker);
      continue;
    }
    if (tier === "otc") {
      // OTC fallback needs a current USD close and real market cap; no unranked listings.
      if (!/^[A-Z]{4,5}$/.test(ticker) || !cap.marketCap || cap.close == null || cap.close < 1) continue;
    } else if (!TICKER_SHAPE.test(ticker) || NASDAQ_DERIVATIVE.test(ticker)) continue;
    const liquid = cap.close != null && cap.close >= 1 && cap.avgVolume != null && cap.avgVolume * cap.close >= BULK_MIN_LIQUIDITY_USD;
    const c: BulkCandidate = { ticker, name: s.name, exchange: s.exchange, marketCap: cap.marketCap, liquid, tier };
    if (byTicker.has(ticker)) continue;
    if (s.isin) {
      const prev = byIsin.get(s.isin);
      if (prev && prev.marketCap >= c.marketCap) continue;
      if (prev) byTicker.delete(prev.ticker);
      byIsin.set(s.isin, c);
    }
    byTicker.set(ticker, c);
  }
  return [...byTicker.values()]
    .filter((c) => !isRated(c.ticker))
    .sort((a, b) => Number(b.liquid) - Number(a.liquid) || b.marketCap - a.marketCap || a.ticker.localeCompare(b.ticker));
}

const companyKey = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\b(the|inc|incorporated|corp|corporation|co|company|ltd|limited|plc|ag|sa|se|nv|n v|spa|ab|asa|as|oyj|kk|holdings?|group|adr|ads|american depositary (shares|receipts)|unsponsored|sponsored|class [a-z]|ordinary shares?)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** One OTC line per company (ADR "...Y" preferred, then market cap), none duplicating a major-exchange name. */
export function dedupeOtcByCompany(otc: BulkCandidate[], majorNames: Iterable<string>): BulkCandidate[] {
  const taken = new Set([...majorNames].map(companyKey).filter(Boolean));
  const best = new Map<string, BulkCandidate>();
  for (const c of otc) {
    const k = companyKey(c.name);
    if (!k || taken.has(k)) continue;
    const prev = best.get(k);
    const score = (x: BulkCandidate) => (x.ticker.endsWith("Y") ? 1 : 0);
    if (!prev || score(c) > score(prev) || (score(c) === score(prev) && c.marketCap > prev.marketCap)) best.set(k, c);
  }
  return otc.filter((c) => best.get(companyKey(c.name)) === c);
}

/** Errors worth one more attempt (empty provider responses); everything else is final for this run. */
export function isRetryableBulkError(error: string): boolean {
  return error === "provider_fundamentals_empty" || error === "provider_prices_empty" || error.startsWith("fx_missing_");
}

/** Evenly spaced request slots (`perHour`), with a shared pause after provider throttling. */
export function createRequestPacer(perHour: number, now: () => number = Date.now, sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))) {
  const interval = 3_600_000 / perHour;
  let next = 0;
  return {
    async take(): Promise<void> {
      const t = now();
      const slot = Math.max(t, next);
      next = slot + interval;
      if (slot > t) await sleep(slot - t);
    },
    pause(ms: number): void {
      next = Math.max(next, now() + ms);
    },
  };
}

/** Whether another listing may start without exceeding the credit cap or eating the quota reserve. */
export function bulkBudgetAllows(args: { spent: number; inFlight: number; cap: number; perListing: number; available: number | null; reserve: number }): boolean {
  const committed = args.spent + (args.inFlight + 1) * args.perListing;
  if (committed > args.cap) return false;
  if (args.available == null) return false;
  return args.available - (args.inFlight + 1) * args.perListing >= args.reserve;
}

export type BulkEodRow = { code: string; close: number; volume: number };
export type ExpandCandidate = BulkCandidate & { dollarVolume: number };

/**
 * Expansion pool after the main queue: remaining major-exchange and OTCQX/OTCQB common stocks/ADRs
 * (any price, with or without screener market cap) that traded on the target session and already
 * traded ~265 sessions earlier (bulk end-of-day snapshots, a low-cost history check). Deduped by
 * ISIN and company (never a second line of a rated or queued company); Pink, funds and shells excluded.
 */
export function selectExpandCandidates(args: {
  symbols: BulkSymbolRow[];
  last: BulkEodRow[];
  history: BulkEodRow[];
  isRated: (ticker: string) => boolean;
  tried: ReadonlySet<string>;
  ratedNames: Iterable<string>;
  rejected?: Map<string, string>;
}): ExpandCandidate[] {
  const last = new Map(args.last.map((r) => [normalizeRatingTicker(r.code), r]));
  const hist = new Set(args.history.filter((r) => r.close > 0).map((r) => normalizeRatingTicker(r.code)));
  const taken = new Set([...args.ratedNames].map(companyKey).filter(Boolean));
  const out: ExpandCandidate[] = [];
  const isins = new Set<string>();
  const reject = (t: string, why: string) => args.rejected?.set(t, why);
  for (const s of args.symbols) {
    const ticker = normalizeRatingTicker(s.code);
    const major = MAJOR_EXCHANGES.test(s.exchange);
    if (!major && !OTC_QUALITY_EXCHANGES.test(s.exchange)) continue;
    if (!/common stock|depositary|adr/i.test(s.type) || (s.currency && s.currency !== "USD")) continue;
    if (args.isRated(ticker) || args.tried.has(ticker)) continue;
    if (major ? !TICKER_SHAPE.test(ticker) || NASDAQ_DERIVATIVE.test(ticker) : !/^[A-Z]{4,5}$/.test(ticker)) {
      reject(ticker, "ticker_shape");
      continue;
    }
    if (isExcludedName(s.name) || isFundOrShell(s.name, null)) {
      reject(ticker, "fund_shell_or_derivative");
      continue;
    }
    const bar = last.get(ticker);
    if (!bar || !(bar.close > 0) || !(bar.volume > 0)) {
      reject(ticker, "no_current_close");
      continue;
    }
    if (!hist.has(ticker)) {
      reject(ticker, "short_history");
      continue;
    }
    const key = companyKey(s.name);
    if (!key || taken.has(key) || (s.isin && isins.has(s.isin))) {
      reject(ticker, "duplicate_company");
      continue;
    }
    taken.add(key);
    if (s.isin) isins.add(s.isin);
    out.push({ ticker, name: s.name, exchange: s.exchange, marketCap: 0, liquid: bar.close * bar.volume >= BULK_MIN_LIQUIDITY_USD, tier: major ? "major" : "otc", dollarVolume: bar.close * bar.volume });
  }
  return out.sort((a, b) => Number(b.tier === "major") - Number(a.tier === "major") || b.dollarVolume - a.dollarVolume);
}
