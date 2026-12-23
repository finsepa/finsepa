import assert from "node:assert/strict";
import test from "node:test";

import {
  isUsEquityExchangeEarlyCloseYmd,
  isUsEquityExchangeHolidayYmd,
  usEquityExchangeEarlyCloseYmdsForYear,
  usEquityExchangeHolidayYmdsForYear,
  usEquityPostEndDayMinutes,
  usEquityRegularCloseDayMinutes,
} from "@/lib/market/us-equity-exchange-holidays";
import {
  getUsEquityMarketSession,
  lastCompletedUsRegularSessionYmd,
  previousUsTradingSessionYmd,
  usEquitySessionBoundaryPullKind,
  usEquityTodayRegularSessionComplete,
} from "@/lib/market/us-equity-market-session";
import { usesStock1DLiveWsMinutePipeline } from "@/lib/market/stock-1d-live-minute-chart-tickers";

test("2026 US equity holidays include Labor Day and Good Friday", () => {
  const holidays = usEquityExchangeHolidayYmdsForYear(2026);
  assert.ok(holidays.includes("2026-09-07")); // Labor Day
  assert.ok(holidays.includes("2026-04-03")); // Good Friday
  assert.ok(holidays.includes("2026-01-01"));
  assert.ok(holidays.includes("2026-07-03")); // Independence Day observed (Sat Jul 4)
  assert.equal(isUsEquityExchangeHolidayYmd("2026-09-07"), true);
  assert.equal(isUsEquityExchangeHolidayYmd("2026-09-08"), false);
});

test("Labor Day 2026 regular clock is closed — no live 1D WS pipeline", () => {
  // 2026-09-07 15:00 ET = 19:00 UTC (EDT)
  const laborAfternoon = new Date("2026-09-07T19:00:00.000Z");
  assert.equal(getUsEquityMarketSession(laborAfternoon), "closed");
  assert.equal(usesStock1DLiveWsMinutePipeline("NVDA", laborAfternoon), false);
  assert.equal(usEquityTodayRegularSessionComplete(laborAfternoon), false);
  assert.equal(lastCompletedUsRegularSessionYmd(laborAfternoon), "2026-09-04");
  assert.equal(previousUsTradingSessionYmd("2026-09-07"), "2026-09-04");
});

test("Independence Day observed 2026 skips holiday in prior-session walk", () => {
  // Fri Jul 3 2026 is Independence Day observed; prior session is Jul 2.
  assert.equal(previousUsTradingSessionYmd("2026-07-06"), "2026-07-02");
});

test("normal Tuesday regular session is regular (tip provider owns live path)", () => {
  const tue = new Date("2026-09-08T15:00:00.000Z"); // 11:00 ET
  assert.equal(getUsEquityMarketSession(tue), "regular");
  // tip=tiingo: WS minute pipeline is intentionally off; forming/Tiingo RTH owns live 1D.
  assert.equal(typeof usesStock1DLiveWsMinutePipeline("NVDA", tue), "boolean");
});

test("IR vault pull is open+1 and close+1 ET, with DST twin UTC times", () => {
  // 2026-09-08 is EDT (UTC−4): 9:31 ET = 13:31 UTC, 16:01 ET = 20:01 UTC
  assert.equal(usEquitySessionBoundaryPullKind(new Date("2026-09-08T13:31:00.000Z")), "open");
  assert.equal(usEquitySessionBoundaryPullKind(new Date("2026-09-08T13:33:00.000Z")), "open");
  assert.equal(usEquitySessionBoundaryPullKind(new Date("2026-09-08T20:01:00.000Z")), "close");
  assert.equal(usEquitySessionBoundaryPullKind(new Date("2026-09-08T15:00:00.000Z")), null);
  // Off-season twin cron (14:31 UTC) is 10:31 ET in September — skip
  assert.equal(usEquitySessionBoundaryPullKind(new Date("2026-09-08T14:31:00.000Z")), null);

  // 2026-01-12 is EST (UTC−5): 9:31 ET = 14:31 UTC, 16:01 ET = 21:01 UTC
  assert.equal(usEquitySessionBoundaryPullKind(new Date("2026-01-12T14:31:00.000Z")), "open");
  assert.equal(usEquitySessionBoundaryPullKind(new Date("2026-01-12T21:01:00.000Z")), "close");
  assert.equal(usEquitySessionBoundaryPullKind(new Date("2026-01-12T13:31:00.000Z")), null);
});

test("IR vault pull skips weekends and full exchange holidays", () => {
  assert.equal(usEquitySessionBoundaryPullKind(new Date("2026-09-07T13:31:00.000Z")), null); // Labor Day
  assert.equal(usEquitySessionBoundaryPullKind(new Date("2026-09-05T13:31:00.000Z")), null); // Saturday
});

test("2026 early closes match NYSE Group (day after Thanksgiving + Christmas Eve)", () => {
  const early = usEquityExchangeEarlyCloseYmdsForYear(2026);
  assert.ok(early.includes("2026-11-27")); // day after Thanksgiving
  assert.ok(early.includes("2026-12-24")); // Christmas Eve
  // Jul 3 2026 is Independence Day observed — full holiday, not early close
  assert.equal(early.includes("2026-07-03"), false);
  assert.equal(isUsEquityExchangeHolidayYmd("2026-07-03"), true);
  assert.equal(isUsEquityExchangeEarlyCloseYmd("2026-11-27"), true);
  assert.equal(usEquityRegularCloseDayMinutes("2026-11-27"), 13 * 60);
  assert.equal(usEquityPostEndDayMinutes("2026-11-27"), 17 * 60);
  assert.equal(usEquityRegularCloseDayMinutes("2026-12-17"), 16 * 60);
});

test("2025 Jul 3 is early close; 2028 Jul 3 is early close", () => {
  assert.equal(isUsEquityExchangeEarlyCloseYmd("2025-07-03"), true);
  assert.equal(isUsEquityExchangeEarlyCloseYmd("2028-07-03"), true);
});

test("early-close day session: regular ends 13:00, post until 17:00, gap then overnight", () => {
  // 2026-11-27 Friday after Thanksgiving — early close
  // 12:00 ET = 17:00 UTC (EST)
  assert.equal(getUsEquityMarketSession(new Date("2026-11-27T17:00:00.000Z")), "regular");
  // 13:00 ET = 18:00 UTC → post
  assert.equal(getUsEquityMarketSession(new Date("2026-11-27T18:00:00.000Z")), "post");
  // 17:00 ET = 22:00 UTC → closed (early post ended; overnight opens 20:00)
  assert.equal(getUsEquityMarketSession(new Date("2026-11-27T22:00:00.000Z")), "closed");
  // 20:00 ET Friday → weekend closed (no overnight Fri→Sat)
  assert.equal(getUsEquityMarketSession(new Date("2026-11-28T01:00:00.000Z")), "closed");
});

test("year-boundary holiday coverage does not go empty", () => {
  for (const year of [2025, 2026, 2027, 2028, 2029, 2030]) {
    assert.ok(usEquityExchangeHolidayYmdsForYear(year).length >= 8);
    // Early closes may be 1–3 dates depending on calendar
    assert.ok(usEquityExchangeEarlyCloseYmdsForYear(year).length >= 1);
  }
});

test("NYSE stays open on Dec 31 when New Year's Day is a Saturday; Juneteenth starts in 2022", () => {
  assert.equal(isUsEquityExchangeHolidayYmd("2021-12-31"), false);
  assert.equal(isUsEquityExchangeHolidayYmd("2027-12-31"), false);
  assert.equal(isUsEquityExchangeHolidayYmd("2021-06-18"), false);
  assert.equal(isUsEquityExchangeHolidayYmd("2022-06-20"), true);
  assert.equal(isUsEquityExchangeHolidayYmd("2023-01-02"), true);
});

test("national days of mourning close the exchange (Bush 2018-12-05, Carter 2025-01-09)", () => {
  assert.equal(isUsEquityExchangeHolidayYmd("2018-12-05"), true);
  assert.equal(isUsEquityExchangeHolidayYmd("2025-01-09"), true);
  assert.equal(isUsEquityExchangeHolidayYmd("2018-12-04"), false);
  assert.equal(isUsEquityExchangeHolidayYmd("2025-01-10"), false);
});
