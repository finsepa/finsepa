/**
 * Shared extended-hours candidate ranking (no server-only) — used by the header
 * builder and unit tests.
 */

export type ExtTipProvider = "tiingo" | "massive" | "yahoo";

/**
 * Extended-hours tip providers in preference order for the configured tip.
 * When tip=tiingo, Tiingo is attempted before Massive/Yahoo.
 */
export function extendedHoursTipProviderOrder(tipProvider: ExtTipProvider): ExtTipProvider[] {
  if (tipProvider === "tiingo") return ["tiingo", "massive", "yahoo"];
  if (tipProvider === "massive") return ["massive", "tiingo", "yahoo"];
  return ["yahoo", "massive", "tiingo"];
}

export type ExtQuoteKind = "trade" | "quote";

export type ExtQuoteCandidate = {
  price: number;
  timeSec: number;
  kind: ExtQuoteKind;
};

export type ExtQuoteWallSession = "pre" | "regular" | "post" | "overnight" | "closed";

function positiveUsd(n: unknown): number | null {
  return typeof n === "number" && Number.isFinite(n) && n > 0 ? n : null;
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

/**
 * True when a quote stamp falls in pre [4:00, 9:30) or post **after** 16:00 ET.
 * 16:00 itself is the RTH cash close — Tiingo IEX often freezes `tngoLast` there;
 * treating that stamp as AH painted After-hours $0.00.
 * Note: early-close days still use clock windows here for stamp classification;
 * session resolvers apply the calendar close separately.
 */
export function isExtendedHoursQuoteTimeSec(sec: number): boolean {
  const dayMinutes = nyDayMinutesFromUnix(sec);
  const preStart = 4 * 60;
  const regularOpen = 9 * 60 + 30;
  const regularClose = 16 * 60;
  return (dayMinutes >= preStart && dayMinutes < regularOpen) || dayMinutes > regularClose;
}

/**
 * Whether an extended-hours tip is a live print for the secondary header.
 * Price may equal the official close (0.00% change) — do not require price ≠ close.
 * Rejects frozen RTH closes (stamp ≤ calendar close / not in an EH window).
 */
export function isLiveExtendedHoursPrint(args: {
  session: "pre" | "post" | "overnight";
  timeSec: number;
  calendarCloseTs: number;
  wallNow?: Date;
}): boolean {
  const { session, timeSec, calendarCloseTs } = args;
  if (!Number.isFinite(timeSec) || timeSec <= 0) return false;
  if (!Number.isFinite(calendarCloseTs) || calendarCloseTs <= 0) return false;

  if (session === "pre") {
    // Pre stamps must sit in the pre window (or be wall-live during pre).
    return isExtendedHoursQuoteTimeSec(timeSec) && nyDayMinutesFromUnix(timeSec) < 9 * 60 + 30;
  }

  // Post / overnight: require a stamp strictly after the official regular close.
  if (timeSec <= calendarCloseTs) return false;
  if (!isExtendedHoursQuoteTimeSec(timeSec)) return false;
  return true;
}

/**
 * Bid/ask mid for extended hours. Rejects placeholder books (wide spread / far from last trade).
 * Universal — e.g. AMZN overnight bid 200 / ask ~265 must not become the AH print.
 */
export function midBidAskUsdFromQuotes(args: {
  bidPrice?: number | null;
  askPrice?: number | null;
  lastTradePrice?: number | null;
  ethPrice?: number | null;
}): number | null {
  const bid = positiveUsd(args.bidPrice);
  const ask = positiveUsd(args.askPrice);
  const anchor = positiveUsd(args.lastTradePrice) ?? positiveUsd(args.ethPrice);

  if (bid != null && ask != null) {
    if (ask < bid) return null;
    const mid = (bid + ask) / 2;
    const spread = ask - bid;
    const maxSpread = Math.max(2.5, mid * 0.02);
    if (spread > maxSpread) return null;
    if (anchor != null && Math.abs(mid - anchor) / anchor > 0.03) return null;
    return mid;
  }

  const one = bid ?? ask;
  if (one == null) return null;
  if (anchor != null && Math.abs(one - anchor) / anchor > 0.03) return null;
  return one;
}

/**
 * Pick extended print: freshest first, but never let a diverging bid/ask mid beat a trade.
 * Overnight (`closed`): trade/eth only — quote mids are unreliable after the book goes quiet.
 */
export function pickExtendedHoursCandidate(
  pool: readonly ExtQuoteCandidate[],
  wall: ExtQuoteWallSession,
): ExtQuoteCandidate | null {
  if (!pool.length) return null;
  const trades = pool.filter((c) => c.kind === "trade");
  if (wall === "closed" && trades.length) {
    return [...trades].sort((a, b) => b.timeSec - a.timeSec)[0] ?? null;
  }

  const ranked = [...pool].sort((a, b) => {
    if (b.timeSec !== a.timeSec) return b.timeSec - a.timeSec;
    if (a.kind !== b.kind) return a.kind === "trade" ? -1 : 1;
    return 0;
  });
  const best = ranked[0]!;
  if (best.kind !== "quote" || !trades.length) return best;

  const bestTrade = [...trades].sort((a, b) => b.timeSec - a.timeSec)[0]!;
  const diverge = Math.abs(best.price - bestTrade.price) / bestTrade.price;
  // Mid only wins when it agrees with the last trade (tight book). Otherwise prefer the print.
  if (diverge > 0.01) return bestTrade;
  return best;
}

/**
 * Resolve overnight/post AH print from delayed quote fields (universal ranking).
 */
export function resolveExtendedHoursPrintFromQuoteFields(args: {
  ethPrice?: number | null;
  ethTimeSec?: number | null;
  lastTradePrice?: number | null;
  lastTradeTimeSec?: number | null;
  bidPrice?: number | null;
  askPrice?: number | null;
  quoteTimeSec?: number | null;
  wall: ExtQuoteWallSession;
}): ExtQuoteCandidate | null {
  const pool: ExtQuoteCandidate[] = [];
  const eth = positiveUsd(args.ethPrice);
  if (eth != null && args.ethTimeSec != null) {
    pool.push({ price: eth, timeSec: args.ethTimeSec, kind: "trade" });
  }
  const last = positiveUsd(args.lastTradePrice);
  if (last != null && args.lastTradeTimeSec != null) {
    pool.push({ price: last, timeSec: args.lastTradeTimeSec, kind: "trade" });
  }
  const mid = midBidAskUsdFromQuotes(args);
  if (mid != null && args.quoteTimeSec != null) {
    pool.push({ price: mid, timeSec: args.quoteTimeSec, kind: "quote" });
  }
  return pickExtendedHoursCandidate(pool, args.wall);
}
