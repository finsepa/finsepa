/**
 * NYSE / Nasdaq full-day closures and early-close days (cash equities).
 * Holidays: no regular or extended equity session.
 * Early close: regular session ends 13:00 ET; late/AH sessions typically end 17:00 ET.
 *
 * Early-close rules follow NYSE Group published calendars (day after Thanksgiving;
 * Christmas Eve when Dec 24 is a weekday trading day; Independence Day eve when
 * July 3 is a weekday trading day and July 4 is observed as a full holiday on Fri/Mon).
 */

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function ymd(year: number, month1: number, day: number): string {
  return `${year}-${pad2(month1)}-${pad2(day)}`;
}

/** Weekday 0=Sun … 6=Sat (UTC noon probe avoids DST edge cases). */
function weekdayUtcNoon(year: number, month1: number, day: number): number {
  return new Date(Date.UTC(year, month1 - 1, day, 12, 0, 0)).getUTCDay();
}

/** If fixed date falls on Sat → prior Fri; Sun → next Mon. */
function observedFixedYmd(year: number, month1: number, day: number): string {
  const wd = weekdayUtcNoon(year, month1, day);
  if (wd === 6) {
    const d = new Date(Date.UTC(year, month1 - 1, day - 1, 12, 0, 0));
    return ymd(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
  }
  if (wd === 0) {
    const d = new Date(Date.UTC(year, month1 - 1, day + 1, 12, 0, 0));
    return ymd(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
  }
  return ymd(year, month1, day);
}

/** nth weekday in month (n=1 → first). weekday: 0=Sun … 6=Sat. */
function nthWeekdayYmd(year: number, month1: number, weekday: number, n: number): string {
  let count = 0;
  for (let day = 1; day <= 31; day++) {
    const dt = new Date(Date.UTC(year, month1 - 1, day, 12, 0, 0));
    if (dt.getUTCMonth() !== month1 - 1) break;
    if (dt.getUTCDay() !== weekday) continue;
    count += 1;
    if (count === n) return ymd(year, month1, day);
  }
  throw new Error(`nthWeekdayYmd: missing ${n} weekday=${weekday} ${year}-${month1}`);
}

function lastWeekdayYmd(year: number, month1: number, weekday: number): string {
  for (let day = 31; day >= 1; day--) {
    const dt = new Date(Date.UTC(year, month1 - 1, day, 12, 0, 0));
    if (dt.getUTCMonth() !== month1 - 1) continue;
    if (dt.getUTCDay() === weekday) return ymd(year, month1, day);
  }
  throw new Error(`lastWeekdayYmd: missing weekday=${weekday} ${year}-${month1}`);
}

/** Western Easter Sunday (Anonymous Gregorian algorithm). */
function easterSundayYmd(year: number): string {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return ymd(year, month, day);
}

function addDaysYmd(ymdStr: string, deltaDays: number): string {
  const [y, mo, d] = ymdStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y!, mo! - 1, d! + deltaDays, 12, 0, 0));
  return ymd(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}

/** One-off full-day NYSE/Nasdaq closures (national days of mourning, ICE-confirmed). */
export const US_EQUITY_SPECIAL_CLOSURES: readonly string[] = [
  "2018-12-05", // President George H. W. Bush
  "2025-01-09", // President Jimmy Carter
];

/** Full-day US equity exchange holidays for a calendar year (YYYY-MM-DD, America/New_York dates). */
export function usEquityExchangeHolidayYmdsForYear(year: number): readonly string[] {
  const set = new Set<string>();
  // NYSE Rule 7.2: a Saturday holiday closes the prior Friday, except New Year's Day (Dec 31 ends
  // the accounting year and stays open, e.g. 2021-12-31).
  if (weekdayUtcNoon(year, 1, 1) !== 6) set.add(observedFixedYmd(year, 1, 1));
  set.add(nthWeekdayYmd(year, 1, 1, 3)); // MLK — Monday
  set.add(nthWeekdayYmd(year, 2, 1, 3)); // Presidents — Monday
  set.add(addDaysYmd(easterSundayYmd(year), -2)); // Good Friday
  set.add(lastWeekdayYmd(year, 5, 1)); // Memorial — Monday
  if (year >= 2022) set.add(observedFixedYmd(year, 6, 19)); // Juneteenth (NYSE from 2022)
  set.add(observedFixedYmd(year, 7, 4));
  set.add(nthWeekdayYmd(year, 9, 1, 1)); // Labor Day
  set.add(nthWeekdayYmd(year, 11, 4, 4)); // Thanksgiving — Thursday
  set.add(observedFixedYmd(year, 12, 25));
  for (const d of US_EQUITY_SPECIAL_CLOSURES) if (d.startsWith(`${year}-`)) set.add(d);

  return [...set].sort();
}

const holidayCache = new Map<number, Set<string>>();

function holidaySetForYear(year: number): Set<string> {
  let set = holidayCache.get(year);
  if (!set) {
    set = new Set(usEquityExchangeHolidayYmdsForYear(year));
    holidayCache.set(year, set);
  }
  return set;
}

export function isUsEquityExchangeHolidayYmd(ymdStr: string): boolean {
  const year = Number(ymdStr.slice(0, 4));
  if (!Number.isFinite(year) || ymdStr.length < 10) return false;
  if (holidaySetForYear(year).has(ymdStr)) return true;
  // Dec 31 may be prior-year New Year's observance listed under year+1's Jan 1 Saturday rule
  // (already added into `year` set above). Also check adjacent year sets for safety.
  if (holidaySetForYear(year - 1).has(ymdStr)) return true;
  if (holidaySetForYear(year + 1).has(ymdStr)) return true;
  return false;
}

function nySessionYmdFromDate(date: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

export function isUsEquityExchangeHoliday(now: Date = new Date()): boolean {
  return isUsEquityExchangeHolidayYmd(nySessionYmdFromDate(now));
}

/** Regular-session close wall minutes (ET) — 13:00 on early-close days, else 16:00. */
export const US_EQUITY_REGULAR_CLOSE_MINUTES = 16 * 60;
export const US_EQUITY_EARLY_CLOSE_MINUTES = 13 * 60;
/** After-hours / late session end on early-close days (NYSE late sessions → 17:00 ET). */
export const US_EQUITY_EARLY_POST_END_MINUTES = 17 * 60;
export const US_EQUITY_POST_END_MINUTES = 20 * 60;

/**
 * Algorithmic early-close YMDs for a calendar year (America/New_York dates).
 * Matches NYSE Group cash-equity early closings for published years; extends
 * forward via the same rules so a new year does not silently lack coverage.
 */
export function usEquityExchangeEarlyCloseYmdsForYear(year: number): readonly string[] {
  const out = new Set<string>();
  const holidays = new Set(usEquityExchangeHolidayYmdsForYear(year));

  // Day after Thanksgiving (Friday) — always early close when Thanksgiving is observed.
  const thanksgiving = nthWeekdayYmd(year, 11, 4, 4);
  const dayAfterThanksgiving = addDaysYmd(thanksgiving, 1);
  if (!holidays.has(dayAfterThanksgiving)) out.add(dayAfterThanksgiving);

  // Christmas Eve: early close when Dec 24 is a weekday and not itself a full holiday.
  const christmasEve = ymd(year, 12, 24);
  const eveWd = weekdayUtcNoon(year, 12, 24);
  if (eveWd !== 0 && eveWd !== 6 && !holidays.has(christmasEve)) {
    out.add(christmasEve);
  }

  // Independence Day eve: July 3 early close when July 3 is a weekday trading day
  // and Independence Day is observed as a full holiday on a different date
  // (e.g. Jul 3, 2025 before Fri Jul 4; Jul 3, 2028 before Tue Jul 4).
  // When Jul 4 is observed on Friday Jul 3, that day is a full holiday — not early close.
  const july3 = ymd(year, 7, 3);
  const july3Wd = weekdayUtcNoon(year, 7, 3);
  if (july3Wd !== 0 && july3Wd !== 6 && !holidays.has(july3)) {
    out.add(july3);
  }

  return [...out].sort();
}

const earlyCloseCache = new Map<number, Set<string>>();

function earlyCloseSetForYear(year: number): Set<string> {
  let set = earlyCloseCache.get(year);
  if (!set) {
    set = new Set(usEquityExchangeEarlyCloseYmdsForYear(year));
    earlyCloseCache.set(year, set);
  }
  return set;
}

export function isUsEquityExchangeEarlyCloseYmd(ymdStr: string): boolean {
  const year = Number(ymdStr.slice(0, 4));
  if (!Number.isFinite(year) || ymdStr.length < 10) return false;
  if (isUsEquityExchangeHolidayYmd(ymdStr)) return false;
  if (earlyCloseSetForYear(year).has(ymdStr)) return true;
  if (earlyCloseSetForYear(year - 1).has(ymdStr)) return true;
  if (earlyCloseSetForYear(year + 1).has(ymdStr)) return true;
  return false;
}

export function isUsEquityExchangeEarlyClose(now: Date = new Date()): boolean {
  return isUsEquityExchangeEarlyCloseYmd(nySessionYmdFromDate(now));
}

/** Regular close hour/minute for a session calendar day. */
export function usEquityRegularCloseHourMinute(ymdStr: string): { hour: number; minute: number } {
  if (isUsEquityExchangeEarlyCloseYmd(ymdStr)) return { hour: 13, minute: 0 };
  return { hour: 16, minute: 0 };
}

export function usEquityRegularCloseDayMinutes(ymdStr: string): number {
  const { hour, minute } = usEquityRegularCloseHourMinute(ymdStr);
  return hour * 60 + minute;
}

/** Post / late-session end day-minutes for a session calendar day. */
export function usEquityPostEndDayMinutes(ymdStr: string): number {
  return isUsEquityExchangeEarlyCloseYmd(ymdStr)
    ? US_EQUITY_EARLY_POST_END_MINUTES
    : US_EQUITY_POST_END_MINUTES;
}
