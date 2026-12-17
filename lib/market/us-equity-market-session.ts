import { STOCK_DISPLAY_TZ, usSessionWallClockUnix, usSessionYmdFromUnixSeconds } from "@/lib/market/chart-timestamp-format";
import {
  isUsEquityExchangeHolidayYmd,
  usEquityPostEndDayMinutes,
  usEquityRegularCloseDayMinutes,
  usEquityRegularCloseHourMinute,
} from "@/lib/market/us-equity-exchange-holidays";

/**
 * US equity wall-clock session in America/New_York.
 * - pre 04:00–09:30
 * - regular 09:30–16:00 (13:00 on NYSE early-close days)
 * - post (after-hours) regularClose–20:00 (–17:00 on early-close days)
 * - overnight 20:00–04:00 on supported trading nights (Sun 20:00 → Fri 20:00 continuum)
 * - closed weekends (Sat; Fri after post end; Sun before 20:00) and full exchange holidays
 */
export type UsEquityMarketSession = "pre" | "regular" | "post" | "overnight" | "closed";

/** Stock header / badge: explicit pre-market, overnight, and “opens soon” overnight copy. */
export type UsEquitySessionBadgeDisplay =
  | { kind: "pre"; minutesUntilRegular: number }
  | { kind: "regular"; minutesUntilClose: number }
  | { kind: "post"; minutesUntilPostEnd: number }
  | { kind: "overnight"; minutesUntilPre: number }
  | { kind: "pre_opens_soon"; minutesUntilPre: number }
  | { kind: "closed" };

export type UsMarketsHeaderStatus =
  | { variant: "pre"; countdownText: string }
  | { variant: "live" }
  | { variant: "post" }
  | { variant: "closed" };

function nyWeekdayAndMinutes(now: Date): { weekdayShort: string; dayMinutes: number } {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    hour: "numeric",
    minute: "numeric",
    hour12: false,
    weekday: "short",
  });
  const parts = fmt.formatToParts(now);
  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? 0);
  const minute = Number(parts.find((p) => p.type === "minute")?.value ?? 0);
  const weekdayShort = parts.find((p) => p.type === "weekday")?.value ?? "";
  return { weekdayShort, dayMinutes: hour * 60 + minute };
}

/** e.g. `1 hr 42 min`, `45 min` — used for pre-market “open in …” copy (snapshot at {@link now}). */
export function formatMinutesShort(totalMinutes: number): string {
  const safe = Math.max(0, Math.round(totalMinutes));
  const h = Math.floor(safe / 60);
  const m = safe % 60;
  if (safe === 0) return "0 min";
  if (h === 0) return `${m} min`;
  if (m === 0) return h === 1 ? "1 hr" : `${h} hr`;
  return `${h} hr ${m} min`;
}

/** Stock / Markets session badge copy — `State · Next phase in duration`. */
export function formatUsEquitySessionBadgeLabel(display: UsEquitySessionBadgeDisplay): string {
  switch (display.kind) {
    case "pre_opens_soon":
      return `Market closed · Pre-market in ${formatMinutesShort(display.minutesUntilPre)}`;
    case "overnight":
      return `Overnight · Pre-market in ${formatMinutesShort(display.minutesUntilPre)}`;
    case "pre":
      return `Pre-market · Main session in ${formatMinutesShort(display.minutesUntilRegular)}`;
    case "regular":
      return `Market open · After hours in ${formatMinutesShort(display.minutesUntilClose)}`;
    case "post":
      return `After hours · Market close in ${formatMinutesShort(display.minutesUntilPostEnd)}`;
    case "closed":
      return "Market closed";
  }
}

/**
 * Snapshot label state for Markets chrome (no ticking clock — recompute on navigation / refresh).
 * Maps {@link getUsEquityMarketSession} to copy + pre-open countdown when in pre-market.
 * Overnight uses closed chrome (no redesign) — secondary Overnight label lives on the asset header.
 */
export function getUsMarketsHeaderStatus(now: Date): UsMarketsHeaderStatus {
  const session = getUsEquityMarketSession(now);
  if (session === "regular") return { variant: "live" };
  if (session === "post") return { variant: "post" };
  if (session === "closed" || session === "overnight") return { variant: "closed" };
  const openM = 9 * 60 + 30;
  const cur = nyWeekdayAndMinutes(now).dayMinutes;
  return { variant: "pre", countdownText: formatMinutesShort(Math.max(0, openM - cur)) };
}

function addCalendarDaysYmd(ymdStr: string, deltaDays: number): string {
  const [y, mo, d] = ymdStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y!, mo! - 1, d! + deltaDays, 12, 0, 0));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(dt.getUTCDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

/** True when `ymd` is a Mon–Fri non-holiday US equity trading day. */
export function isUsEquityTradingDayYmd(ymd: string): boolean {
  const [y, mo, d] = ymd.split("-").map(Number);
  const wd = new Date(Date.UTC(y!, mo! - 1, d!, 12, 0, 0)).getUTCDay();
  if (wd === 0 || wd === 6) return false;
  return !isUsEquityExchangeHolidayYmd(ymd);
}

/**
 * Supported overnight window (Blue Ocean / 24×5 style):
 * Sun 20:00 ET → Mon 04:00, and Mon–Thu 20:00 → next day 04:00, when the
 * destination morning is a trading day. Fri 20:00 → Sun 20:00 is closed.
 */
export function isUsEquityOvernightSessionActive(now: Date): boolean {
  const { weekdayShort, dayMinutes } = nyWeekdayAndMinutes(now);
  const todayYmd = nySessionYmdFromDate(now);
  const preStart = 4 * 60;
  const postEnd = 20 * 60;

  if (weekdayShort === "Sat") return false;

  if (weekdayShort === "Sun") {
    if (dayMinutes < postEnd) return false;
    return isUsEquityTradingDayYmd(addCalendarDaysYmd(todayYmd, 1));
  }

  // Mon–Fri before 04:00: continuation of prior evening overnight into today's pre.
  if (dayMinutes < preStart) {
    return isUsEquityTradingDayYmd(todayYmd);
  }

  // Mon–Thu after 20:00 (and holiday evenings) when tomorrow trades.
  if (dayMinutes >= postEnd) {
    if (weekdayShort === "Fri") return false;
    return isUsEquityTradingDayYmd(addCalendarDaysYmd(todayYmd, 1));
  }

  return false;
}

/**
 * US equities session in America/New_York.
 * Pre 4:00–9:30, regular 9:30–close, post close–postEnd, overnight 20:00–04:00
 * on supported nights; weekends / full holidays / unsupported nights → closed.
 * Close/postEnd respect NYSE early-close calendars (13:00 / 17:00).
 */
export function getUsEquityMarketSession(now: Date): UsEquityMarketSession {
  const { weekdayShort, dayMinutes } = nyWeekdayAndMinutes(now);
  const todayYmd = nySessionYmdFromDate(now);

  if (weekdayShort === "Sat") return "closed";

  if (weekdayShort === "Sun") {
    return isUsEquityOvernightSessionActive(now) ? "overnight" : "closed";
  }

  const preStart = 4 * 60;
  const regularOpen = 9 * 60 + 30;
  const regularClose = usEquityRegularCloseDayMinutes(todayYmd);
  const postEnd = usEquityPostEndDayMinutes(todayYmd);
  const overnightOpen = 20 * 60;
  const holiday = isUsEquityExchangeHolidayYmd(todayYmd);

  // Overnight before 04:00 on a trading morning (Mon–Fri).
  if (dayMinutes < preStart) {
    return isUsEquityOvernightSessionActive(now) ? "overnight" : "closed";
  }

  // Full holiday daytime → closed, except holiday evening overnight into the next trading day.
  if (holiday) {
    if (dayMinutes >= overnightOpen && isUsEquityOvernightSessionActive(now)) return "overnight";
    return "closed";
  }

  if (dayMinutes < regularOpen) return "pre";
  if (dayMinutes < regularClose) return "regular";
  if (dayMinutes < postEnd) return "post";
  // Early-close gap (e.g. 17:00–20:00): closed until overnight opens at 20:00.
  if (dayMinutes < overnightOpen) {
    return "closed";
  }
  return isUsEquityOvernightSessionActive(now) ? "overnight" : "closed";
}

/**
 * Stock header badge: pre / regular / post / overnight with countdown copy.
 */
export function getUsEquitySessionBadgeDisplay(now: Date): UsEquitySessionBadgeDisplay {
  const session = getUsEquityMarketSession(now);
  const { dayMinutes } = nyWeekdayAndMinutes(now);
  const todayYmd = nySessionYmdFromDate(now);
  const preStart = 4 * 60;
  const regularOpen = 9 * 60 + 30;
  const regularClose = usEquityRegularCloseDayMinutes(todayYmd);
  const postEnd = usEquityPostEndDayMinutes(todayYmd);

  if (session === "pre") {
    return { kind: "pre", minutesUntilRegular: Math.max(0, regularOpen - dayMinutes) };
  }
  if (session === "regular") {
    return { kind: "regular", minutesUntilClose: Math.max(0, regularClose - dayMinutes) };
  }
  if (session === "post") {
    return { kind: "post", minutesUntilPostEnd: Math.max(0, postEnd - dayMinutes) };
  }
  if (session === "overnight") {
    // Minutes until next 04:00 ET pre open (cross-midnight).
    const minutesUntilPre =
      dayMinutes < preStart ? preStart - dayMinutes : 24 * 60 - dayMinutes + preStart;
    return { kind: "overnight", minutesUntilPre: Math.max(0, minutesUntilPre) };
  }

  // Closed: weekday early morning without overnight eligibility → "opens soon".
  const { weekdayShort } = nyWeekdayAndMinutes(now);
  if (
    weekdayShort !== "Sat" &&
    weekdayShort !== "Sun" &&
    !isUsEquityExchangeHolidayYmd(nySessionYmdFromDate(now)) &&
    dayMinutes < preStart
  ) {
    return { kind: "pre_opens_soon", minutesUntilPre: preStart - dayMinutes };
  }
  return { kind: "closed" };
}

/**
 * True when the US equity header may use the dual-column (at-close + extended) layout —
 * any time except a live regular session. Secondary column visibility is gated separately
 * by {@link StockExtendedHoursHeader.hasLiveExtendedPrint}.
 */
export function isUsEquityExtendedHoursHeaderEligible(
  now: Date = new Date(),
  liveRegularSessionActive: boolean | null = null,
): boolean {
  const session = getUsEquityMarketSession(now);
  if (session !== "regular") return true;
  return liveRegularSessionActive === false;
}

/** Sessions where a secondary extended quote may be shown (when a live print exists). */
export function isUsEquityExtendedSessionActive(now: Date = new Date()): boolean {
  const session = getUsEquityMarketSession(now);
  return session === "pre" || session === "post" || session === "overnight";
}

function nySessionYmdFromDate(date: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

/** YYYY-MM-DD in America/New_York (earnings calendar day, not UTC). */
export function usEquityNyCalendarYmd(now: Date = new Date()): string {
  return nySessionYmdFromDate(now);
}

const REGULAR_OPEN_PLUS_1_MIN = 9 * 60 + 31;
const REGULAR_CLOSE_PLUS_1_MIN = 16 * 60 + 1;
/** Vercel cron is minute-level; allow a couple of minutes of jitter. */
const SESSION_BOUNDARY_SLACK_MIN = 2;

export type UsEquitySessionBoundaryPullKind = "open" | "close";

/**
 * True at ~9:31 ET (open+1) or ~16:01 ET (close+1) on a US trading day.
 * Used so DST twin crons no-op when New York is not at that clock time.
 */
export function usEquitySessionBoundaryPullKind(
  now: Date = new Date(),
): UsEquitySessionBoundaryPullKind | null {
  const { weekdayShort, dayMinutes } = nyWeekdayAndMinutes(now);
  const todayYmd = nySessionYmdFromDate(now);
  if (weekdayShort === "Sat" || weekdayShort === "Sun") return null;
  if (isUsEquityExchangeHolidayYmd(todayYmd)) return null;
  if (Math.abs(dayMinutes - REGULAR_OPEN_PLUS_1_MIN) <= SESSION_BOUNDARY_SLACK_MIN) return "open";
  const closePlus1 = usEquityRegularCloseDayMinutes(todayYmd) + 1;
  if (Math.abs(dayMinutes - closePlus1) <= SESSION_BOUNDARY_SLACK_MIN) return "close";
  // Keep legacy 16:01 probe for non-early days (already covered); ignore 16:01 on early-close.
  if (
    closePlus1 !== REGULAR_CLOSE_PLUS_1_MIN &&
    Math.abs(dayMinutes - REGULAR_CLOSE_PLUS_1_MIN) <= SESSION_BOUNDARY_SLACK_MIN
  ) {
    return null;
  }
  return null;
}

function nyWeekdayShortFromDate(date: Date): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    weekday: "short",
  }).format(date);
}

function regularCloseUnixForYmd(ymd: string, timeZone: string): number {
  const { hour, minute } = usEquityRegularCloseHourMinute(ymd);
  return usSessionWallClockUnix(ymd, hour, minute, timeZone);
}

/** Unix seconds for the most recent US regular-session close (16:00 ET, or 13:00 early-close). */
export function lastUsRegularSessionCloseUnix(
  now: Date = new Date(),
  timeZone: string = STOCK_DISPLAY_TZ,
): number {
  const session = getUsEquityMarketSession(now);
  const todayYmd = nySessionYmdFromDate(now);
  const { weekdayShort, dayMinutes } = nyWeekdayAndMinutes(now);
  const todayCloseMin = usEquityRegularCloseDayMinutes(todayYmd);

  // After today's RTH close (post / overnight / Friday evening closed).
  if (session === "post" || session === "overnight") {
    // Overnight before 04:00 belongs to prior calendar evening's close.
    if (session === "overnight" && dayMinutes < 4 * 60) {
      // Fall through to prior completed session search.
    } else if (!isUsEquityExchangeHolidayYmd(todayYmd) && weekdayShort !== "Sat" && weekdayShort !== "Sun") {
      return regularCloseUnixForYmd(todayYmd, timeZone);
    }
  }

  if (
    session === "closed" &&
    weekdayShort !== "Sat" &&
    weekdayShort !== "Sun" &&
    dayMinutes >= todayCloseMin &&
    !isUsEquityExchangeHolidayYmd(todayYmd)
  ) {
    return regularCloseUnixForYmd(todayYmd, timeZone);
  }

  let cursor = new Date(now.getTime());
  for (let i = 0; i < 14; i++) {
    cursor = new Date(cursor.getTime() - 86_400_000);
    const wd = nyWeekdayShortFromDate(cursor);
    if (wd === "Sat" || wd === "Sun") continue;
    const ymd = nySessionYmdFromDate(cursor);
    if (isUsEquityExchangeHolidayYmd(ymd)) continue;
    return regularCloseUnixForYmd(ymd, timeZone);
  }

  return regularCloseUnixForYmd(todayYmd, timeZone);
}

/** Whether today's 9:30–16:00 ET regular session has finished (include today in multi-day charts). */
export function usEquityTodayRegularSessionComplete(now: Date = new Date()): boolean {
  const session = getUsEquityMarketSession(now);
  if (session === "regular" || session === "post" || session === "overnight") {
    // Overnight before 04:00 is prior evening — today's RTH is not complete yet.
    if (session === "overnight" && nyWeekdayAndMinutes(now).dayMinutes < 4 * 60) return false;
    return true;
  }
  if (session !== "closed") return false;
  const todayYmd = nySessionYmdFromDate(now);
  if (isUsEquityExchangeHolidayYmd(todayYmd)) return false;
  const { weekdayShort, dayMinutes } = nyWeekdayAndMinutes(now);
  return (
    weekdayShort !== "Sat" &&
    weekdayShort !== "Sun" &&
    dayMinutes >= usEquityRegularCloseDayMinutes(todayYmd)
  );
}

/** YYYY-MM-DD for the most recently completed US regular session (1D chart anchor). */
export function lastCompletedUsRegularSessionYmd(
  now: Date = new Date(),
  timeZone: string = STOCK_DISPLAY_TZ,
): string {
  const closeSec = lastUsRegularSessionCloseUnix(now, timeZone);
  return usSessionYmdFromUnixSeconds(closeSec);
}

/**
 * Session calendar day for live 1D movers (gainers/losers titles).
 * Regular + after-hours → today ET; otherwise the last completed regular session.
 * e.g. `Nov 14, 2026`
 */
export function formatUsEquity1dMoveSessionLabel(now: Date = new Date()): string {
  const session = getUsEquityMarketSession(now);
  const ymd =
    session === "regular" || session === "post" || session === "overnight"
      ? session === "overnight" && nyWeekdayAndMinutes(now).dayMinutes < 4 * 60
        ? lastCompletedUsRegularSessionYmd(now)
        : nySessionYmdFromDate(now)
      : lastCompletedUsRegularSessionYmd(now);
  const [y, m, d] = ymd.split("-").map((x) => Number(x));
  return new Date(Date.UTC(y!, m! - 1, d!)).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

/**
 * Last `n` US equity trading-session calendar days ending at {@link now}
 * (America/New_York), oldest → newest.
 *
 * Includes today when regular has started or completed. Before the open (pre /
 * overnight-into-morning), returns the last `n` *completed* sessions.
 * Skips weekends and full exchange holidays. Callers still drop empty data days.
 */
export function usEquityLastNTradingSessionYmds(
  now: Date = new Date(),
  n: number,
  opts?: { includeFormingToday?: boolean },
): string[] {
  if (n < 1) return [];
  const includeForming = opts?.includeFormingToday !== false;
  const todayYmd = nySessionYmdFromDate(now);
  const session = getUsEquityMarketSession(now);
  const { dayMinutes } = nyWeekdayAndMinutes(now);
  const out: string[] = [];

  // Forming RTH (and post / late overnight after 4am) count as the latest session
  // when includeFormingToday. Completed-only mode always anchors on last finished RTH.
  const todayIsFormingOrDone =
    isUsEquityTradingDayYmd(todayYmd) &&
    (session === "regular" ||
      session === "post" ||
      (session === "overnight" && dayMinutes >= 4 * 60));
  const includeToday = includeForming && todayIsFormingOrDone;

  let anchor = includeToday ? todayYmd : lastCompletedUsRegularSessionYmd(now);
  if (!anchor) return [];
  out.push(anchor);

  while (out.length < n) {
    const prev = previousUsTradingSessionYmd(out[0]!);
    if (!prev || prev === out[0] || out.includes(prev)) break;
    out.unshift(prev);
  }
  return out.slice(-n);
}

/** Completed regular sessions only (excludes today's forming RTH). */
export function usEquityLastNCompletedTradingSessionYmds(
  now: Date = new Date(),
  n: number,
): string[] {
  return usEquityLastNTradingSessionYmds(now, n, { includeFormingToday: false });
}

/**
 * Calendar-day lookback spanning the last `tradingSessions` US trading days
 * (covers weekends/holidays). Used for Tiingo/EODHD intraday startDate.
 */
export function usEquityCalendarLookbackDaysForTradingSessions(
  tradingSessions: number,
  now: Date = new Date(),
): number {
  const ymds = usEquityLastNTradingSessionYmds(now, Math.max(1, tradingSessions));
  if (!ymds.length) return Math.max(9, tradingSessions + 4);
  const first = ymds[0]!;
  const today = nySessionYmdFromDate(now);
  const a = Date.parse(`${first}T12:00:00.000Z`);
  const b = Date.parse(`${today}T12:00:00.000Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return Math.max(9, tradingSessions + 4);
  // +1 inclusive; pad 1 day for provider timezone edge cases.
  return Math.max(tradingSessions + 2, Math.round((b - a) / 86_400_000) + 2);
}

/** Prior US trading session before `ymd` (skips Sat/Sun and full exchange holidays). */
export function previousUsTradingSessionYmd(
  ymd: string,
  timeZone: string = STOCK_DISPLAY_TZ,
): string {
  const [y, m, d] = ymd.split("-").map((x) => Number(x));
  let cursor = new Date(Date.UTC(y!, m! - 1, d!, 12, 0, 0));
  for (let i = 0; i < 14; i++) {
    cursor = new Date(cursor.getTime() - 86_400_000);
    const wd = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short" }).format(cursor);
    if (wd === "Sat" || wd === "Sun") continue;
    const prior = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(cursor);
    if (isUsEquityExchangeHolidayYmd(prior)) continue;
    return prior;
  }
  return ymd;
}
