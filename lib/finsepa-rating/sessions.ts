/** US equity session calendar for the rating close refresh (pure, America/New_York dates). */

import {
  isUsEquityExchangeHolidayYmd,
  usEquityRegularCloseDayMinutes,
} from "@/lib/market/us-equity-exchange-holidays";

/**
 * Minutes after the regular close before a session's EOD bar is treated as published and final.
 * Conservative so a still-forming or late-corrected bar is never stored as complete.
 */
export const EOD_PUBLICATION_DELAY_MINUTES = 180;

const YMD = /^\d{4}-\d{2}-\d{2}$/;

function weekdayUtc(ymd: string): number {
  return new Date(`${ymd}T12:00:00Z`).getUTCDay();
}

export function addDaysYmd(ymd: string, days: number): string {
  const d = new Date(`${ymd}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** True for a regular NYSE/Nasdaq trading day (weekday, not a full holiday). */
export function isUsEquitySession(ymd: string): boolean {
  if (!YMD.test(ymd)) return false;
  const wd = weekdayUtc(ymd);
  if (wd === 0 || wd === 6) return false;
  return !isUsEquityExchangeHolidayYmd(ymd);
}

/** New York calendar date + minutes since midnight. */
export function newYorkClock(now: Date): { ymd: string; minutes: number } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/New_York",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(now)
      .map((p) => [p.type, p.value]),
  );
  return { ymd: `${parts.year}-${parts.month}-${parts.day}`, minutes: Number(parts.hour) * 60 + Number(parts.minute) };
}

/** Whether `ymd`'s EOD bar is complete and published at `now` (early closes end at 13:00 ET). */
export function isSessionComplete(ymd: string, now: Date, delayMinutes = EOD_PUBLICATION_DELAY_MINUTES): boolean {
  if (!isUsEquitySession(ymd)) return false;
  const clock = newYorkClock(now);
  if (ymd < clock.ymd) return true;
  if (ymd > clock.ymd) return false;
  return clock.minutes >= usEquityRegularCloseDayMinutes(ymd) + delayMinutes;
}

/** Latest session whose EOD bar is complete and published at `now`. */
export function latestCompletedSession(now: Date, delayMinutes = EOD_PUBLICATION_DELAY_MINUTES): string {
  let d = newYorkClock(now).ymd;
  for (let i = 0; i < 20; i++) {
    if (isSessionComplete(d, now, delayMinutes)) return d;
    d = addDaysYmd(d, -1);
  }
  throw new Error("latestCompletedSession: no session in 20 days");
}

/** The exchange session immediately before `ymd`. */
export function previousUsEquitySession(ymd: string): string {
  let d = addDaysYmd(ymd, -1);
  for (let i = 0; i < 20 && !isUsEquitySession(d); i++) d = addDaysYmd(d, -1);
  return d;
}

/** Sessions strictly after `after` through `through` (inclusive), ascending. */
export function sessionsBetween(after: string, through: string): string[] {
  const out: string[] = [];
  for (let d = addDaysYmd(after, 1); d <= through; d = addDaysYmd(d, 1)) {
    if (isUsEquitySession(d)) out.push(d);
  }
  return out;
}

/** Latest last-session-of-month on or before `session` (monthly fundamentals snapshot date). */
export function latestMonthEndSession(session: string): string {
  let d = session;
  for (let i = 0; i < 70; i++, d = addDaysYmd(d, -1)) {
    if (!isUsEquitySession(d)) continue;
    let next = addDaysYmd(d, 1);
    while (!isUsEquitySession(next)) next = addDaysYmd(next, 1);
    if (next.slice(0, 7) !== d.slice(0, 7)) return d;
  }
  return d;
}
