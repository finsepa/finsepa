import { format, parseISO, startOfYear, subDays, subMonths, subYears } from "date-fns";

import type { PortfolioChartRange } from "@/lib/portfolio/portfolio-chart-types";

/** Calendar lookback for the 5D range window. */
export const PORTFOLIO_5D_CALENDAR_DAYS = 5;

function parseYmd(s: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const d = parseISO(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

function ymd(d: Date): string {
  return format(d, "yyyy-MM-dd");
}

/**
 * Return window for a value-chart range (shared by server history and client live tail).
 * `vStartZero` = inception Dietz (ALL, or a window that opens before first activity).
 */
export function returnWindowForChartRange(
  range: PortfolioChartRange,
  now: Date,
  firstTxYmd: string | null,
): { startYmd: string; vStartZero: boolean } {
  if (range === "all") {
    const first = firstTxYmd ?? ymd(now);
    const firstDt = parseYmd(first);
    return {
      startYmd: firstDt ? ymd(subDays(firstDt, 1)) : first,
      vStartZero: true,
    };
  }

  let start: string;
  switch (range) {
    case "1d":
      start = ymd(subDays(now, 1));
      break;
    case "5d":
      start = ymd(subDays(now, PORTFOLIO_5D_CALENDAR_DAYS));
      break;
    case "1m":
      start = ymd(subMonths(now, 1));
      break;
    case "6m":
      start = ymd(subMonths(now, 6));
      break;
    case "ytd":
      start = ymd(startOfYear(now));
      break;
    case "1y":
      start = ymd(subYears(now, 1));
      break;
    case "5y":
      start = ymd(subYears(now, 5));
      break;
    default:
      start = ymd(subMonths(now, 1));
  }

  // Match dietz-periods: if the window starts before first activity, use inception Dietz.
  if (firstTxYmd && start < firstTxYmd) {
    const firstDt = parseYmd(firstTxYmd);
    return {
      startYmd: firstDt ? ymd(subDays(firstDt, 1)) : firstTxYmd,
      vStartZero: true,
    };
  }
  return { startYmd: start, vStartZero: false };
}

/** Day before the window start — Dietz V_B session (matches `/api/portfolio/dietz-returns`). */
export function returnWindowVStartYmd(startYmd: string): string {
  const dt = parseYmd(startYmd);
  return dt ? ymd(subDays(dt, 1)) : startYmd;
}
