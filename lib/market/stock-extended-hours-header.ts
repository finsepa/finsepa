import "server-only";

import {
  formatStockExtendedHoursSessionLabel,
  formatStockHeaderAtClosePeriodLabel,
  STOCK_DISPLAY_TZ,
  usSessionWallClockUnix,
} from "@/lib/market/chart-timestamp-format";
import {
  fetchEodhdUsQuoteDelayed,
  type EodhdUsQuoteDelayedRow,
} from "@/lib/market/eodhd-us-quote-delayed";
import { fetchMassiveUsStockLiveQuote } from "@/lib/market/massive-us-stock-snapshot";
import { usesMassiveLiveStockSpot } from "@/lib/market/massive-live-tickers";
import { usesTiingoLiveStockSpot } from "@/lib/market/tiingo-live-tickers";
import { fetchTiingoUsStockLiveQuote } from "@/lib/market/tiingo-us-stock-snapshot";
import {
  getLiveEquityExtendedHoursQuote,
  resolveLiveTipProvider,
} from "@/lib/market/live-equity-tip-provider";
import { isUsListedStockHeaderMeta, type StockDetailHeaderMeta } from "@/lib/market/stock-header-meta";
import type { StockExtendedHoursHeader } from "@/lib/market/stock-extended-hours-header-types";
import { getStockPerformance } from "@/lib/market/stock-performance";
import type { StockPerformance } from "@/lib/market/stock-performance-types";
import {
  priorSessionDayChangeFromCloseAndPrior,
  priorSessionDayChangeFromPerformance,
} from "@/lib/market/prior-session-day-change";
import {
  getUsEquityMarketSession,
  isUsEquityExtendedHoursHeaderEligible,
  lastUsRegularSessionCloseUnix,
} from "@/lib/market/us-equity-market-session";
import { resolveUsEquityLiveRegularSessionActive } from "@/lib/market/us-equity-live-session-server";
import { resolveStockDataTicker } from "@/lib/market/stock-feel-test-aliases";
import { usesYahooLiveStockSpot } from "@/lib/market/yahoo-live-tickers";
import {
  extendedHoursTipProviderOrder,
  isExtendedHoursQuoteTimeSec,
  isLiveExtendedHoursPrint,
  midBidAskUsdFromQuotes,
  pickExtendedHoursCandidate,
  type ExtQuoteCandidate,
  type ExtQuoteKind,
  type ExtTipProvider,
} from "@/lib/market/stock-extended-hours-pick";

export {
  extendedHoursTipProviderOrder,
  isExtendedHoursQuoteTimeSec,
  isLiveExtendedHoursPrint,
} from "@/lib/market/stock-extended-hours-pick";

export type { StockExtendedHoursHeader } from "@/lib/market/stock-extended-hours-header-types";
export {
  midBidAskUsdFromQuotes,
  pickExtendedHoursCandidate,
  resolveExtendedHoursPrintFromQuoteFields,
} from "@/lib/market/stock-extended-hours-pick";

function clampFinite(n: unknown): number | null {
  return typeof n === "number" && Number.isFinite(n) ? n : null;
}

function positiveUsd(n: unknown): number | null {
  const v = clampFinite(n);
  return v != null && v > 0 ? v : null;
}

function nyDayMinutesFromUnix(sec: number): number {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    hour: "numeric",
    minute: "numeric",
    hour12: false,
  });
  const parts = fmt.formatToParts(new Date(sec * 1000));
  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? 0);
  const minute = Number(parts.find((p) => p.type === "minute")?.value ?? 0);
  return hour * 60 + minute;
}

function nyYmdFromUnix(sec: number): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: STOCK_DISPLAY_TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(sec * 1000));
}

function nyYmdFromDate(date: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: STOCK_DISPLAY_TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

/** Same NY calendar day, 4:00–9:30 ET. */
function isPreMarketQuoteTime(sec: number, now: Date): boolean {
  if (nyYmdFromUnix(sec) !== nyYmdFromDate(now)) return false;
  const dayMinutes = nyDayMinutesFromUnix(sec);
  return dayMinutes >= 4 * 60 && dayMinutes < 9 * 60 + 30;
}

/** Trades after the prior regular close and before today's 9:30 open (pre-market span). */
function isTodayPreMarketSpan(sec: number, now: Date, regularCloseSec: number): boolean {
  const todayYmd = nyYmdFromDate(now);
  if (nyYmdFromUnix(sec) !== todayYmd) return false;
  const openSec = usSessionWallClockUnix(todayYmd, 9, 30, STOCK_DISPLAY_TZ);
  return sec > regularCloseSec && sec < openSec;
}

function resolvePreMarketLiveFallback(
  row: EodhdUsQuoteDelayedRow,
  now: Date,
): { price: number; timeSec: number; session: "pre" } | null {
  const nowSec = Math.floor(now.getTime() / 1000);
  const liveStamp =
    getUsEquityMarketSession(now) === "pre" && isPreMarketQuoteTime(nowSec, now) ? nowSec : null;

  const mid = midBidAskUsd(row);
  if (mid != null) {
    const bidTime = parseProviderTimeSec(row.bidTime);
    const askTime = parseProviderTimeSec(row.askTime);
    let timeSec =
      bidTime != null && askTime != null ? Math.max(bidTime, askTime) : bidTime ?? askTime ?? null;
    if (liveStamp != null) {
      timeSec = liveStamp;
    } else if (timeSec == null || !isPreMarketQuoteTime(timeSec, now)) {
      timeSec = nowSec;
    }
    return { price: mid, timeSec, session: "pre" };
  }

  const eth = positiveUsd(row.ethPrice);
  if (eth != null) {
    const ethSec = parseProviderTimeSec(row.ethTime);
    const timeSec =
      liveStamp ??
      (ethSec != null && isPreMarketQuoteTime(ethSec, now) ? ethSec : nowSec);
    return { price: eth, timeSec, session: "pre" };
  }

  return null;
}

/** During live pre-market, stamp must stay in today's 4:00–9:30 ET window (never regular session). */
function resolvePreMarketDisplayTimeSec(quoteTimeSec: number, now: Date): number {
  const nowSec = Math.floor(now.getTime() / 1000);
  if (getUsEquityMarketSession(now) !== "pre") {
    return isPreMarketQuoteTime(quoteTimeSec, now) ? quoteTimeSec : nowSec;
  }
  if (isPreMarketQuoteTime(nowSec, now)) return nowSec;
  if (isPreMarketQuoteTime(quoteTimeSec, now)) return quoteTimeSec;
  return nowSec;
}

/** Label bucket from the extended quote timestamp (works when wall-clock session is `closed`). */
function inferExtendedHoursSessionFromEthTime(
  ethTsSec: number,
  now: Date,
): "pre" | "post" | "overnight" {
  const dayMinutes = nyDayMinutesFromUnix(ethTsSec);
  const preStart = 4 * 60;
  const regularOpen = 9 * 60 + 30;
  const regularClose = 16 * 60;
  const postEnd = 20 * 60;

  if (dayMinutes >= preStart && dayMinutes < regularOpen) return "pre";
  // Strictly after 16:00 and before 20:00 — a 16:00 stamp is the cash close, not an AH print.
  if (dayMinutes > regularClose && dayMinutes < postEnd) return "post";
  // 20:00–04:00 stamps are overnight (when the venue prints).
  if (dayMinutes >= postEnd || dayMinutes < preStart) return "overnight";

  const wall = getUsEquityMarketSession(now);
  if (wall === "pre") return "pre";
  if (wall === "overnight") return "overnight";
  return "post";
}

/** Regular close immediately before an after-hours / overnight print (handles holiday/weekend calendar drift). */
function resolveAtCloseUnixForExtendedQuote(
  live: { timeSec: number; session: "pre" | "post" | "overnight" },
  calendarCloseSec: number,
  timeZone: string = STOCK_DISPLAY_TZ,
): number {
  const dayMinutes = nyDayMinutesFromUnix(live.timeSec);
  const ymd = nyYmdFromUnix(live.timeSec);
  if ((live.session === "post" || live.session === "overnight") && dayMinutes >= 16 * 60) {
    return usSessionWallClockUnix(ymd, 16, 0, timeZone);
  }
  return calendarCloseSec;
}

/** EODHD timestamps: trade/bid/ask fields are Unix ms; `timestamp` is Unix seconds. */
function parseProviderTimeSec(value: number | undefined): number | null {
  if (value == null || !Number.isFinite(value)) return null;
  if (value > 1e12) return Math.floor(value / 1000);
  if (value > 1e9) return Math.floor(value);
  return null;
}

function midBidAskUsd(row: EodhdUsQuoteDelayedRow): number | null {
  return midBidAskUsdFromQuotes({
    bidPrice: row.bidPrice,
    askPrice: row.askPrice,
    lastTradePrice: row.lastTradePrice,
    ethPrice: row.ethPrice,
  });
}

/**
 * Freshest extended-hours price + event time from the Live v2 quote row.
 * `ethTime` / `ethPrice` alone can lag hours behind bid/ask updates during post-market.
 */
export function resolveExtendedHoursLiveQuote(
  row: EodhdUsQuoteDelayedRow,
  regularCloseSec: number,
  now: Date,
): { price: number; timeSec: number; session: "pre" | "post" | "overnight" } | null {
  const candidates: ExtQuoteCandidate[] = [];

  const add = (price: unknown, timeRaw: number | undefined, kind: ExtQuoteKind) => {
    const p = positiveUsd(price);
    const t = parseProviderTimeSec(timeRaw);
    if (p == null || t == null) return;
    candidates.push({ price: p, timeSec: t, kind });
  };

  add(row.ethPrice, row.ethTime, "trade");
  add(row.lastTradePrice, row.lastTradeTime, "trade");

  const bidTime = parseProviderTimeSec(row.bidTime);
  const askTime = parseProviderTimeSec(row.askTime);
  const quoteTime =
    bidTime != null && askTime != null ? Math.max(bidTime, askTime) : bidTime ?? askTime ?? null;
  const quotePrice = midBidAskUsd(row);
  if (quotePrice != null && quoteTime != null) {
    candidates.push({ price: quotePrice, timeSec: quoteTime, kind: "quote" });
  }

  const snapSec = parseProviderTimeSec(row.timestamp);
  const eth = positiveUsd(row.ethPrice);
  const ethSec = parseProviderTimeSec(row.ethTime);
  if (snapSec != null && eth != null && (ethSec == null || snapSec > ethSec)) {
    candidates.push({ price: eth, timeSec: snapSec, kind: "trade" });
  }

  const wall = getUsEquityMarketSession(now);
  if (wall === "pre") {
    const mid = midBidAskUsd(row);
    if (mid != null) {
      const nowSec = Math.floor(now.getTime() / 1000);
      if (isPreMarketQuoteTime(nowSec, now)) {
        candidates.push({ price: mid, timeSec: nowSec, kind: "quote" });
      }
    }
  }

  // Thin listings can carry an ext-hours print from days ago; never show one older than the last session
  // (36h still covers holiday calendar drift, where the real prior close is ~24h before `regularCloseSec`).
  const minFreshSec = regularCloseSec - 36 * 3600;
  // Strictly after the cash close — a 16:00 stamp is the regular close, not an AH print.
  const post = candidates.filter((c) => c.timeSec > regularCloseSec);
  const pre = candidates.filter((c) => isPreMarketQuoteTime(c.timeSec, now));
  const preSpan = candidates.filter((c) => isTodayPreMarketSpan(c.timeSec, now, regularCloseSec));

  let pool: ExtQuoteCandidate[];
  if (wall === "pre") {
    pool = pre.length ? pre : preSpan;
    if (!pool.length) {
      return resolvePreMarketLiveFallback(row, now);
    }
  } else if (wall === "post") {
    pool = post;
  } else {
    pool = post.length ? post : pre.length ? pre : preSpan;
    if (!pool.length && wall === "closed") {
      const extended = candidates.filter(
        (c) => c.timeSec > regularCloseSec && c.timeSec >= minFreshSec && isExtendedHoursQuoteTimeSec(c.timeSec),
      );
      if (extended.length) pool = extended;
    }
  }
  if (!pool.length) {
    const ethOnly = positiveUsd(row.ethPrice);
    const ethOnlySec = parseProviderTimeSec(row.ethTime);
    if (
      ethOnly != null &&
      ethOnlySec != null &&
      ethOnlySec > regularCloseSec &&
      ethOnlySec >= minFreshSec &&
      isExtendedHoursQuoteTimeSec(ethOnlySec)
    ) {
      return {
        price: ethOnly,
        timeSec: ethOnlySec,
        session: inferExtendedHoursSessionFromEthTime(ethOnlySec, now),
      };
    }
    return null;
  }

  const best = pickExtendedHoursCandidate(pool, wall);
  if (!best) return null;
  const session =
    wall === "pre" ? "pre" : inferExtendedHoursSessionFromEthTime(best.timeSec, now);
  return {
    price: best.price,
    timeSec: best.timeSec,
    session,
  };
}

/**
 * Today's regular-session close — AH % denominator (vs prior close on the left column).
 *
 * Overnight EODHD rolls `previousClosePrice` to **today's** cash close and keeps
 * `lastTrade`/`eth` on the extended print — do not treat lastTrade≈eth as the close.
 * Client `sessionCloseUsd` must not be the prior day (META bug: 647.97 prior painted as At close).
 */
export function resolveRegularSessionCloseUsd(
  row: EodhdUsQuoteDelayedRow,
  extendedPrice: number,
  performance: StockPerformance | null,
  sessionCloseUsd?: number | null,
  priorCloseUsd?: number | null,
): number | null {
  const prior = positiveUsd(priorCloseUsd);
  const usable = (n: number | null): number | null => {
    if (n == null) return null;
    // Reject painting the prior day as "At close".
    if (prior != null && Math.abs(n - prior) < 0.0001) return null;
    // Reject painting the AH print as "At close".
    if (Math.abs(n - extendedPrice) < 0.0001) return null;
    return n;
  };

  const fromOverride = usable(positiveUsd(sessionCloseUsd));
  if (fromOverride != null) return fromOverride;

  const previousClose = positiveUsd(row.previousClosePrice);
  const lastTrade = positiveUsd(row.lastTradePrice);
  const change = clampFinite(row.change);
  const lastIsExtended =
    lastTrade != null && Math.abs(lastTrade - extendedPrice) <= 0.0001;

  // Overnight: previousClosePrice is the cash close; last trade is the AH print.
  if (lastIsExtended) {
    const fromEodhdClose = usable(previousClose);
    if (fromEodhdClose != null) return fromEodhdClose;
  } else if (lastTrade != null) {
    const fromLast = usable(lastTrade);
    if (fromLast != null) return fromLast;
  }

  const fromPerf = usable(positiveUsd(performance?.price));
  if (fromPerf != null) return fromPerf;

  if (previousClose != null && change != null && !lastIsExtended) {
    const fromChange = usable(previousClose + change);
    if (fromChange != null) return fromChange;
  }

  return usable(previousClose) ?? usable(lastTrade);
}

/** Prior regular-session close — anchor for the left column and pre-market move during pre-market. */
function resolvePriorSessionCloseUsd(
  performance: StockPerformance | null,
  row: EodhdUsQuoteDelayedRow,
  sessionCloseUsd?: number | null,
): number | null {
  const fromOverride = positiveUsd(sessionCloseUsd);
  if (fromOverride != null) return fromOverride;

  const fromPerf = positiveUsd(performance?.price);
  if (fromPerf != null) return fromPerf;

  return positiveUsd(row.previousClosePrice);
}

type TipExtendedLive = {
  price: number;
  timeSec: number;
  session: "pre" | "post" | "overnight";
  regularMarketPrice: number | null;
  previousClose: number | null;
};

/**
 * Allowlisted / tip-provider EH prints — prefer configured tip; fall through to EODHD eth.
 */
async function resolveAllowlistExtendedHoursLive(
  ticker: string,
  now: Date,
): Promise<TipExtendedLive | null> {
  const sym = ticker.trim().toUpperCase();
  if (!sym) return null;
  const dataTicker = resolveStockDataTicker(sym);
  const wall = getUsEquityMarketSession(now);

  const tipProvider = resolveLiveTipProvider(sym);
  const wantMassive = usesMassiveLiveStockSpot(sym) || (usesYahooLiveStockSpot(sym) && tipProvider === "massive");
  const wantTiingo = usesTiingoLiveStockSpot(sym) || tipProvider === "tiingo";
  const wantYahoo = usesYahooLiveStockSpot(sym) || tipProvider === "yahoo";
  const regularCloseSec = lastUsRegularSessionCloseUnix(now, STOCK_DISPLAY_TZ);
  /** Overnight: tip must be a real post/pre print, not the 16:00 cash close freeze. */
  const isOvernightExtPrint = (quotedAtSec: number) =>
    quotedAtSec > regularCloseSec && isExtendedHoursQuoteTimeSec(quotedAtSec);

  const tryMassive = async (): Promise<TipExtendedLive | null> => {
    if (!wantMassive) return null;
    const q = await fetchMassiveUsStockLiveQuote(dataTicker);
    if (!q) return null;
    const fromStamp = inferExtendedHoursSessionFromEthTime(q.quotedAtSec, now);
    const stampIsExt = isExtendedHoursQuoteTimeSec(q.quotedAtSec);

    let session: "pre" | "post" | "overnight" | null = null;
    if (wall === "pre") {
      if (!stampIsExt) {
        const anchor = q.previousClose;
        if (anchor != null && Math.abs(q.price - anchor) < 0.0001) {
          /* fall through — frozen at prior close */
        } else {
          session = "pre";
        }
      } else {
        session = "pre";
      }
    } else if (wall === "post") {
      // Same rule as Tiingo: 16:00 cash-close freeze must not win the tip.
      if (stampIsExt && q.quotedAtSec > regularCloseSec) {
        session = fromStamp === "overnight" ? "overnight" : "post";
      } else if (!stampIsExt) {
        const anchor = q.dayClose ?? q.previousClose;
        if (anchor == null || Math.abs(q.price - anchor) >= 0.0001) {
          session = "post";
        }
      }
    } else if ((wall === "overnight" || wall === "closed") && isOvernightExtPrint(q.quotedAtSec)) {
      // Only accept a real extended stamp — never a frozen RTH close as overnight.
      session = fromStamp === "pre" ? "overnight" : fromStamp;
    }
    if (!session) return null;
    return {
      price: q.price,
      timeSec: stampIsExt ? q.quotedAtSec : Math.floor(now.getTime() / 1000),
      session,
      regularMarketPrice: q.dayClose,
      previousClose: q.previousClose,
    };
  };

  const tryTiingo = async (): Promise<TipExtendedLive | null> => {
    if (!wantTiingo) return null;
    const q = await fetchTiingoUsStockLiveQuote(dataTicker);
    if (!q) return null;
    const fromStamp = inferExtendedHoursSessionFromEthTime(q.quotedAtSec, now);
    const stampIsExt = isExtendedHoursQuoteTimeSec(q.quotedAtSec);
    let session: "pre" | "post" | "overnight" | null = null;
    if (wall === "pre") {
      // Pre: trust an ext stamp, or a print off prior close (pre gap) without a stamp.
      session =
        stampIsExt || Math.abs(q.price - (q.previousClose ?? q.price)) >= 0.0001 ? "pre" : null;
    } else if (wall === "post") {
      // Post: only trust stamps strictly after 16:00. A 16:00 cash-close freeze must
      // fall through to EODHD eth — otherwise extended === close → After-hours $0.00.
      if (stampIsExt && q.quotedAtSec > regularCloseSec) {
        session = fromStamp === "overnight" ? "overnight" : "post";
      }
    } else if ((wall === "overnight" || wall === "closed") && isOvernightExtPrint(q.quotedAtSec)) {
      // IEX often freezes `tngoLast` at the 16:00 close overnight — don't paint that as AH/ON.
      session = fromStamp === "pre" ? "overnight" : fromStamp;
    }
    if (!session) return null;
    return {
      price: q.price,
      timeSec: stampIsExt ? q.quotedAtSec : Math.floor(now.getTime() / 1000),
      session,
      regularMarketPrice: null,
      previousClose: q.previousClose,
    };
  };

  const tryYahoo = async (): Promise<TipExtendedLive | null> => {
    if (!wantYahoo || !usesYahooLiveStockSpot(sym)) return null;
    const q = await getLiveEquityExtendedHoursQuote(dataTicker, now);
    if (!q) return null;
    return {
      price: q.price,
      timeSec: q.quotedAtSec,
      session: q.session,
      regularMarketPrice: q.regularMarketPrice,
      previousClose: q.previousClose,
    };
  };

  const runners: Record<ExtTipProvider, () => Promise<TipExtendedLive | null>> = {
    tiingo: tryTiingo,
    massive: tryMassive,
    yahoo: tryYahoo,
  };

  for (const provider of extendedHoursTipProviderOrder(tipProvider)) {
    const live = await runners[provider]();
    if (live) return live;
  }

  return null;
}

function assembleExtendedHoursHeader(args: {
  live: { price: number; timeSec: number; session: "pre" | "post" | "overnight" };
  closePrice: number;
  previousClose: number | null;
  performance: StockPerformance | null;
  calendarCloseTs: number;
  now: Date;
  liveRegularSessionActive: boolean | null;
}): StockExtendedHoursHeader | null {
  const {
    live,
    closePrice,
    previousClose,
    performance,
    calendarCloseTs,
    now,
  } = args;
  const extendedPrice = live.price;

  // Pre: provider `previousClose` is often the cash close itself (not T-1). Drop it so
  // day P/L can use performance.d1 instead of painting At-close 0.00.
  const dayPrior =
    previousClose != null && Math.abs(previousClose - closePrice) >= 0.0001
      ? previousClose
      : null;

  // Day P/L from resolved close + prior (not stale performance.price / d1).
  const priorDay =
    priorSessionDayChangeFromCloseAndPrior(closePrice, dayPrior) ??
    priorSessionDayChangeFromPerformance(performance, dayPrior) ??
    priorSessionDayChangeFromPerformance(performance, null);

  const closeTs = resolveAtCloseUnixForExtendedQuote(live, calendarCloseTs, STOCK_DISPLAY_TZ);
  const extendedChangeAbs = extendedPrice - closePrice;
  const extendedChangePct = (extendedChangeAbs / closePrice) * 100;
  const session = live.session;
  const extendedTs =
    session === "pre" ? resolvePreMarketDisplayTimeSec(live.timeSec, now) : live.timeSec;
  /**
   * A genuine EH trade may equal the official close (0.00% change) — validity is
   * session identity + event timestamp, not price inequality. Frozen RTH close
   * stamps (≤ calendar close / not in EH window) are not live extended prints.
   */
  const hasLiveExtendedPrint = isLiveExtendedHoursPrint({
    session,
    timeSec: live.timeSec,
    calendarCloseTs: closeTs,
    wallNow: now,
  });

  return {
    session,
    closePrice,
    closeChangeAbs: priorDay?.changeAbs ?? null,
    closeChangePct: priorDay?.changePct ?? null,
    closeTimestampLabel: formatStockHeaderAtClosePeriodLabel(closeTs, STOCK_DISPLAY_TZ),
    extendedPrice,
    extendedChangeAbs,
    extendedChangePct,
    extendedTimeUnix: extendedTs,
    extendedTimestampLabel: formatStockExtendedHoursSessionLabel(session, extendedTs, STOCK_DISPLAY_TZ),
    hasLiveExtendedPrint,
  };
}

/**
 * Dual-column header quote outside US regular session (regular close + live extended).
 * Returns null during regular session or non-US listings.
 *
 * Close / prior prefer Tiingo when tip provider is tiingo (cash close + prevClose).
 * Extended print may still come from EODHD eth when Tiingo freezes at 16:00 overnight.
 */
export async function buildStockExtendedHoursHeaderQuote(
  ticker: string,
  performance: StockPerformance | null,
  meta: Pick<StockDetailHeaderMeta, "exchange" | "countryIso"> | null,
  now: Date = new Date(),
  sessionCloseUsd?: number | null,
  liveRegularSessionActive: boolean | null = null,
): Promise<StockExtendedHoursHeader | null> {
  if (!isUsListedStockHeaderMeta(meta)) return null;
  if (!isUsEquityExtendedHoursHeaderEligible(now, liveRegularSessionActive)) return null;

  const calendarCloseTs = lastUsRegularSessionCloseUnix(now, STOCK_DISPLAY_TZ);
  const wallSession = getUsEquityMarketSession(now);
  const dataTicker = resolveStockDataTicker(ticker);
  const tipProvider = resolveLiveTipProvider(ticker);
  const preferTiingo =
    tipProvider === "tiingo" || usesTiingoLiveStockSpot(ticker.trim().toUpperCase());

  // Always load Tiingo cash close + prior when it's the tip provider — even if the
  // extended tip is rejected overnight (IEX freeze at 16:00).
  let tiingoClose: number | null = null;
  let tiingoPrior: number | null = null;
  if (preferTiingo) {
    const tq = await fetchTiingoUsStockLiveQuote(dataTicker);
    if (tq) {
      tiingoPrior = positiveUsd(tq.previousClose);
      const stampIsExt = isExtendedHoursQuoteTimeSec(tq.quotedAtSec);
      // Cash close only — during post/AH, IEX updates `tngoLast` to the extended print.
      // Using that as "At close" made Finsepa show AH as close and After-hours $0.00.
      if (!stampIsExt) {
        tiingoClose = positiveUsd(tq.price);
      }
      // After RTH, if tngoLast still equals prior, treat as unknown close.
      if (
        tiingoClose != null &&
        tiingoPrior != null &&
        Math.abs(tiingoClose - tiingoPrior) < 0.0001 &&
        (wallSession === "post" ||
          wallSession === "overnight" ||
          wallSession === "closed")
      ) {
        tiingoClose = null;
      }
    }
  }

  // Approach gates stay on the route ticker; EODHD uses underlying data ticker.
  const tip = await resolveAllowlistExtendedHoursLive(ticker, now);
  if (tip) {
    const prior =
      tip.previousClose ??
      tiingoPrior ??
      null;
    // Pre: cash close is last RTH print — never use tiingoPrior (that's the day-before prior).
    const closePrice =
      wallSession === "pre" || tip.session === "pre"
        ? positiveUsd(sessionCloseUsd) ??
          tiingoClose ??
          positiveUsd(performance?.price) ??
          tip.regularMarketPrice
        : tiingoClose ??
          (positiveUsd(sessionCloseUsd) != null &&
          prior != null &&
          Math.abs(sessionCloseUsd! - prior) > 0.0001
            ? positiveUsd(sessionCloseUsd)
            : null) ??
          tip.regularMarketPrice ??
          positiveUsd(performance?.price) ??
          tip.previousClose;
    if (closePrice == null) return null;
    return assembleExtendedHoursHeader({
      live: tip,
      closePrice,
      previousClose: prior,
      performance,
      calendarCloseTs,
      now,
      liveRegularSessionActive,
    });
  }

  const row = await fetchEodhdUsQuoteDelayed(dataTicker);
  const live = row ? resolveExtendedHoursLiveQuote(row, calendarCloseTs, now) : null;

  if (live) {
    const extendedPrice = live.price;
    // Overnight EODHD `previousClosePrice` is today's cash close — not the prior day.
    // Prefer Tiingo prevClose for the left-column day %.
    const priorForDay = tiingoPrior;
    const eodhdPrevious = positiveUsd(row!.previousClosePrice);

    const closePrice =
      wallSession === "pre"
        ? resolvePriorSessionCloseUsd(performance, row!, sessionCloseUsd)
        : tiingoClose ??
          resolveRegularSessionCloseUsd(
            row!,
            extendedPrice,
            performance,
            sessionCloseUsd,
            priorForDay,
          );
    if (closePrice != null) {
      // Day-P/L prior: Tiingo first. Never use EODHD previousClose overnight when it matches
      // the cash close we just resolved (that field rolled forward).
      let previousClose = priorForDay;
      if (
        previousClose == null &&
        eodhdPrevious != null &&
        Math.abs(eodhdPrevious - closePrice) > 0.0001
      ) {
        previousClose = eodhdPrevious;
      }

      return assembleExtendedHoursHeader({
        live,
        closePrice,
        previousClose,
        performance,
        calendarCloseTs,
        now,
        liveRegularSessionActive,
      });
    }
  }

  // No distinct pre/AH print (or providers quiet) — still ship close P/L for the left column.
  const closeOnly =
    (wallSession === "pre"
      ? positiveUsd(sessionCloseUsd) ?? tiingoClose ?? positiveUsd(performance?.price)
      : tiingoClose ?? positiveUsd(sessionCloseUsd) ?? positiveUsd(performance?.price)) ?? null;
  const priorOnly = tiingoPrior;
  if (closeOnly == null) return null;
  const session: "pre" | "post" | "overnight" =
    wallSession === "pre"
      ? "pre"
      : wallSession === "overnight"
        ? "overnight"
        : "post";
  // Close-only payload: left column still works; secondary hides via hasLiveExtendedPrint=false.
  return assembleExtendedHoursHeader({
    live: { price: closeOnly, timeSec: calendarCloseTs, session },
    closePrice: closeOnly,
    previousClose: priorOnly,
    performance,
    calendarCloseTs,
    now,
    liveRegularSessionActive,
  });
}

/** Client poll — {@link REVALIDATE_STOCK_1D_LIVE_SPOT} server cache on delayed quote coalesces provider GETs. */
export async function getStockExtendedHoursQuoteForApi(
  ticker: string,
  meta: Pick<StockDetailHeaderMeta, "exchange" | "countryIso"> | null,
  sessionCloseUsd?: number | null,
): Promise<StockExtendedHoursHeader | null> {
  if (!isUsListedStockHeaderMeta(meta)) return null;
  const now = new Date();
  const sym = ticker.trim().toUpperCase();
  const dataTicker = resolveStockDataTicker(sym);
  const liveRegularSessionActive = await resolveUsEquityLiveRegularSessionActive(
    dataTicker,
    now,
  );
  if (!isUsEquityExtendedHoursHeaderEligible(now, liveRegularSessionActive)) return null;
  const performance = await getStockPerformance(dataTicker);
  return buildStockExtendedHoursHeaderQuote(
    sym,
    performance,
    meta,
    now,
    sessionCloseUsd,
    liveRegularSessionActive,
  );
}
