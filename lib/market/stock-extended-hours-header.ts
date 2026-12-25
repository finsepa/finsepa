import "server-only";

import {
  formatStockExtendedHoursSessionLabel,
  formatStockHeaderAtClosePeriodLabel,
  STOCK_DISPLAY_TZ,
} from "@/lib/market/chart-timestamp-format";
import {
  fetchEodhdUsQuoteDelayed,
  type EodhdUsQuoteDelayedRow,
} from "@/lib/market/eodhd-us-quote-delayed";
import { fetchMassiveUsStockLiveQuote } from "@/lib/market/massive-us-stock-snapshot";
import { usesMassiveLiveStockSpot } from "@/lib/market/massive-live-tickers";
import { usesTiingoLiveStockSpot } from "@/lib/market/tiingo-live-tickers";
import { fetchTiingo1mBars, type Tiingo1mBar } from "@/lib/market/tiingo-http";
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
  usExtendedHoursStampSession,
  usRegularSessionCloseUnixAtOrBefore,
  type ExtQuoteCandidate,
  type ExtQuoteKind,
  type ExtTipProvider,
} from "@/lib/market/stock-extended-hours-pick";

export {
  extendedHoursTipProviderOrder,
  isExtendedHoursQuoteTimeSec,
  isLiveExtendedHoursPrint,
  usExtendedHoursStampSession,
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

type ExtSession = "pre" | "post" | "overnight";

/**
 * Session a provider print may be shown under for this wall clock, from its own event stamp
 * (never `now` / snapshot time): a live calendar extended print after the latest close.
 * Pre-market wall only takes today's pre prints — a prior session's after-hours print or an
 * overnight stamp is never relabeled as pre. Closed / overnight / post walls take after-hours
 * and overnight prints, so the last valid AH print survives holidays and weekends.
 */
function extendedStampSessionForWall(
  sec: number,
  wall: ReturnType<typeof getUsEquityMarketSession>,
  regularCloseSec: number,
  now: Date,
): ExtSession | null {
  const session = usExtendedHoursStampSession(sec);
  if (!session) return null;
  if (!isLiveExtendedHoursPrint({ session, timeSec: sec, calendarCloseTs: regularCloseSec, wallNow: now })) {
    return null;
  }
  if (wall === "pre") {
    return session === "pre" && nyYmdFromUnix(sec) === nyYmdFromDate(now) ? "pre" : null;
  }
  if (session === "pre" && wall !== "regular") return null;
  return session;
}

/**
 * Regular close immediately before an after-hours / overnight print (handles holiday/weekend
 * calendar drift and 13:00 early closes). Never earlier than `calendarCloseSec`, so a stale
 * print from a prior session cannot pull the At-close label back.
 */
function resolveAtCloseUnixForExtendedQuote(
  live: { timeSec: number; session: "pre" | "post" | "overnight" },
  calendarCloseSec: number,
): number {
  if (live.session === "post" || live.session === "overnight") {
    const beforePrint = usRegularSessionCloseUnixAtOrBefore(live.timeSec);
    if (beforePrint != null) return Math.max(beforePrint, calendarCloseSec);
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
 * Every candidate keeps its own provider event stamp and must be a live calendar extended
 * print for this wall (see {@link extendedStampSessionForWall}); untimed fields, the snapshot
 * `timestamp`, and the wall clock never stand in for a trade time.
 */
export function resolveExtendedHoursLiveQuote(
  row: EodhdUsQuoteDelayedRow,
  regularCloseSec: number,
  now: Date,
): { price: number; timeSec: number; session: ExtSession } | null {
  const wall = getUsEquityMarketSession(now);
  const candidates: (ExtQuoteCandidate & { session: ExtSession })[] = [];

  const add = (price: number | null, timeSec: number | null, kind: ExtQuoteKind) => {
    if (price == null || timeSec == null) return;
    const session = extendedStampSessionForWall(timeSec, wall, regularCloseSec, now);
    if (session) candidates.push({ price, timeSec, kind, session });
  };

  add(positiveUsd(row.ethPrice), parseProviderTimeSec(row.ethTime), "trade");
  add(positiveUsd(row.lastTradePrice), parseProviderTimeSec(row.lastTradeTime), "trade");

  // A two-sided mid is only as fresh as its older side.
  const bidTime = parseProviderTimeSec(row.bidTime);
  const askTime = parseProviderTimeSec(row.askTime);
  const quoteTime =
    bidTime != null && askTime != null ? Math.min(bidTime, askTime) : bidTime ?? askTime ?? null;
  add(midBidAskUsd(row), quoteTime, "quote");

  const best = pickExtendedHoursCandidate(candidates, wall);
  if (!best) return null;
  return { price: best.price, timeSec: best.timeSec, session: best.session };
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
  const wantYahoo = usesYahooLiveStockSpot(sym) || tipProvider === "yahoo";
  const regularCloseSec = lastUsRegularSessionCloseUnix(now, STOCK_DISPLAY_TZ);
  /**
   * Tips are accepted only on their own event stamp. Fetch-time (`quotedAtInferred`) stamps,
   * the close-bell freeze, Tiingo's end-of-session snapshot stamp (17:00:00 / 20:00:00), gap
   * and stale prints fall through to the next provider / EODHD trade fields.
   */
  const tipSession = (q: { quotedAtSec: number; quotedAtInferred?: true }) =>
    q.quotedAtInferred ? null : extendedStampSessionForWall(q.quotedAtSec, wall, regularCloseSec, now);

  const tryMassive = async (): Promise<TipExtendedLive | null> => {
    if (!wantMassive) return null;
    const q = await fetchMassiveUsStockLiveQuote(dataTicker);
    const session = q ? tipSession(q) : null;
    if (!q || !session) return null;
    return {
      price: q.price,
      timeSec: q.quotedAtSec,
      session,
      regularMarketPrice: q.dayClose,
      previousClose: q.previousClose,
    };
  };

  const tryYahoo = async (): Promise<TipExtendedLive | null> => {
    if (!wantYahoo || !usesYahooLiveStockSpot(sym)) return null;
    const q = await getLiveEquityExtendedHoursQuote(dataTicker, now);
    const session = q ? tipSession(q) : null;
    if (!q || !session) return null;
    return {
      price: q.price,
      timeSec: q.quotedAtSec,
      session,
      regularMarketPrice: q.regularMarketPrice,
      previousClose: q.previousClose,
    };
  };

  const runners: Record<ExtTipProvider, () => Promise<TipExtendedLive | null>> = {
    // Tiingo snapshot `tngoLast` is a book-derived reference (`lqRefPrice`), not a trade —
    // never an extended print. Tiingo trades come from 1m bars (see `resolveTiingoBarsExtendedLive`).
    tiingo: async () => null,
    massive: tryMassive,
    yahoo: tryYahoo,
  };

  for (const provider of extendedHoursTipProviderOrder(tipProvider)) {
    const live = await runners[provider]();
    if (live) return live;
  }

  return null;
}

/**
 * Fallback when EODHD has no valid extended trade: newest Tiingo 1m bar with volume inside a
 * calendar-valid extended window. Stamp is the bar minute (trades happened in that minute).
 * Shares the 5-day soft bars cache with the 1D chart / tip paths.
 */
async function resolveTiingoBarsExtendedLive(
  dataTicker: string,
  regularCloseSec: number,
  now: Date,
): Promise<{ price: number; timeSec: number; session: ExtSession } | null> {
  const wall = getUsEquityMarketSession(now);
  let bars: Tiingo1mBar[];
  try {
    ({ bars } = await fetchTiingo1mBars(dataTicker, { rangeDays: 5 }));
  } catch {
    return null;
  }
  for (let i = bars.length - 1; i >= 0; i--) {
    const bar = bars[i]!;
    if (bar.time <= regularCloseSec) break;
    const price = positiveUsd(bar.close);
    if (price == null || !(typeof bar.volume === "number" && bar.volume > 0)) continue;
    const session = extendedStampSessionForWall(bar.time, wall, regularCloseSec, now);
    if (session) return { price, timeSec: bar.time, session };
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

  const closeTs = resolveAtCloseUnixForExtendedQuote(live, calendarCloseTs);
  const extendedChangeAbs = extendedPrice - closePrice;
  const extendedChangePct = (extendedChangeAbs / closePrice) * 100;
  const session = live.session;
  const extendedTs = live.timeSec;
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
 * Close prefers the official EOD bar of the calendar close session; Tiingo's reference price is
 * a fallback. Extended print only from timestamped trades: Massive / Yahoo tips, EODHD
 * eth / lastTrade, then Tiingo 1m bars when EODHD has no valid trade.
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

  // EOD bar of the calendar close session is the official cash close. Tiingo / EODHD roll
  // `prevClose` to that same close after the session, which otherwise rejects every close
  // candidate as "equals prior" and drops the header to close-only.
  const perfSessionClose =
    performance?.priceDate === nyYmdFromUnix(calendarCloseTs) ? positiveUsd(performance?.price) : null;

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
        : perfSessionClose ??
          tiingoClose ??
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
  const live =
    (row ? resolveExtendedHoursLiveQuote(row, calendarCloseTs, now) : null) ??
    (preferTiingo ? await resolveTiingoBarsExtendedLive(dataTicker, calendarCloseTs, now) : null);

  if (live) {
    const extendedPrice = live.price;
    // Overnight EODHD `previousClosePrice` is today's cash close — not the prior day.
    // Prefer Tiingo prevClose for the left-column day %.
    const priorForDay = tiingoPrior;
    const eodhdPrevious = row ? positiveUsd(row.previousClosePrice) : null;

    const closePrice =
      wallSession === "pre"
        ? row
          ? resolvePriorSessionCloseUsd(performance, row, sessionCloseUsd)
          : positiveUsd(sessionCloseUsd) ?? tiingoClose ?? positiveUsd(performance?.price)
        : perfSessionClose ??
          tiingoClose ??
          (row
            ? resolveRegularSessionCloseUsd(row, extendedPrice, performance, sessionCloseUsd, priorForDay)
            : positiveUsd(sessionCloseUsd) ?? positiveUsd(performance?.price));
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
      : perfSessionClose ?? tiingoClose ?? positiveUsd(sessionCloseUsd) ?? positiveUsd(performance?.price)) ?? null;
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
