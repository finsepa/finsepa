/**
 * Phase 2.4 — controlled-clock US equity session resolution.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  formatUsEquitySessionBadgeLabel,
  getUsEquityMarketSession,
  getUsEquitySessionBadgeDisplay,
  isUsEquityExtendedHoursHeaderEligible,
  isUsEquityExtendedSessionActive,
  isUsEquityOvernightSessionActive,
  isUsEquityTradingDayYmd,
  lastUsRegularSessionCloseUnix,
  usEquityCalendarLookbackDaysForTradingSessions,
  usEquityLastNTradingSessionYmds,
  usEquityTodayRegularSessionComplete,
} from "@/lib/market/us-equity-market-session";

/** Build a Date whose America/New_York wall clock matches the given parts. */
function nyDate(
  ymd: string,
  hour: number,
  minute: number,
  second = 0,
): Date {
  // Iterate from a UTC guess until NY parts match (handles DST).
  const [y, m, d] = ymd.split("-").map(Number);
  let guess = Date.UTC(y!, m! - 1, d!, hour + 5, minute, second); // EST-ish
  for (let i = 0; i < 8; i++) {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    }).formatToParts(new Date(guess));
    const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
    const nyY = get("year");
    const nyM = get("month");
    const nyD = get("day");
    const nyH = get("hour");
    const nyMin = get("minute");
    const nySec = get("second");
    if (nyY === y && nyM === m && nyD === d && nyH === hour && nyMin === minute && nySec === second) {
      return new Date(guess);
    }
    const target = Date.UTC(y!, m! - 1, d!, hour, minute, second);
    const actual = Date.UTC(nyY, nyM - 1, nyD, nyH, nyMin, nySec);
    guess += target - actual;
  }
  throw new Error(`nyDate failed for ${ymd} ${hour}:${minute}`);
}

describe("getUsEquityMarketSession — weekday boundaries", () => {
  // Thursday 2026-12-17 is a trading day.
  const day = "2026-12-17";

  it("03:59 → closed/overnight boundary; 04:00 → pre", () => {
    assert.equal(getUsEquityMarketSession(nyDate(day, 3, 59)), "overnight");
    assert.equal(getUsEquityMarketSession(nyDate(day, 4, 0)), "pre");
  });

  it("09:29 → pre; 09:30 → regular", () => {
    assert.equal(getUsEquityMarketSession(nyDate(day, 9, 29)), "pre");
    assert.equal(getUsEquityMarketSession(nyDate(day, 9, 30)), "regular");
  });

  it("15:59 → regular; 16:00 → post", () => {
    assert.equal(getUsEquityMarketSession(nyDate(day, 15, 59)), "regular");
    assert.equal(getUsEquityMarketSession(nyDate(day, 16, 0)), "post");
  });

  it("19:59 → post; 20:00 → overnight", () => {
    assert.equal(getUsEquityMarketSession(nyDate(day, 19, 59)), "post");
    assert.equal(getUsEquityMarketSession(nyDate(day, 20, 0)), "overnight");
  });

  it("23:59 → overnight; next day 00:00 → overnight", () => {
    assert.equal(getUsEquityMarketSession(nyDate(day, 23, 59)), "overnight");
    assert.equal(getUsEquityMarketSession(nyDate("2026-12-18", 0, 0)), "overnight");
  });
});

describe("weekend / Sunday overnight / Monday pre", () => {
  it("Friday after-hours then weekend closed", () => {
    assert.equal(getUsEquityMarketSession(nyDate("2026-12-18", 19, 0)), "post"); // Fri
    assert.equal(getUsEquityMarketSession(nyDate("2026-12-18", 20, 0)), "closed");
    assert.equal(getUsEquityMarketSession(nyDate("2026-12-19", 12, 0)), "closed"); // Sat
    assert.equal(getUsEquityMarketSession(nyDate("2026-12-20", 12, 0)), "closed"); // Sun daytime
  });

  it("Sunday overnight opens when Monday trades", () => {
    assert.equal(getUsEquityMarketSession(nyDate("2026-12-20", 19, 59)), "closed");
    assert.equal(getUsEquityMarketSession(nyDate("2026-12-20", 20, 0)), "overnight");
    assert.equal(isUsEquityOvernightSessionActive(nyDate("2026-12-20", 20, 0)), true);
  });

  it("Monday pre-market after overnight", () => {
    assert.equal(getUsEquityMarketSession(nyDate("2026-12-21", 3, 59)), "overnight");
    assert.equal(getUsEquityMarketSession(nyDate("2026-12-21", 4, 0)), "pre");
  });
});

describe("holidays", () => {
  it("full exchange holiday daytime is closed", () => {
    // 2026-12-25 Christmas
    assert.equal(isUsEquityTradingDayYmd("2026-12-25"), false);
    assert.equal(getUsEquityMarketSession(nyDate("2026-12-25", 12, 0)), "closed");
  });

  it("Christmas evening overnight into next trading day when eligible", () => {
    // 2026-12-25 is Friday; evening → weekend closed (not overnight into Sat).
    assert.equal(getUsEquityMarketSession(nyDate("2026-12-25", 20, 0)), "closed");
  });
});

describe("header eligibility + extended session flags", () => {
  it("regular hides dual-column unless liveRegular=false", () => {
    const now = nyDate("2026-12-17", 12, 0);
    assert.equal(isUsEquityExtendedHoursHeaderEligible(now), false);
    assert.equal(isUsEquityExtendedHoursHeaderEligible(now, false), true);
    assert.equal(isUsEquityExtendedSessionActive(now), false);
  });

  it("pre / post / overnight are extended-active; weekend closed is not", () => {
    assert.equal(isUsEquityExtendedSessionActive(nyDate("2026-12-17", 5, 0)), true);
    assert.equal(isUsEquityExtendedSessionActive(nyDate("2026-12-17", 17, 0)), true);
    assert.equal(isUsEquityExtendedSessionActive(nyDate("2026-12-17", 21, 0)), true);
    assert.equal(isUsEquityExtendedSessionActive(nyDate("2026-12-19", 12, 0)), false);
  });
});

describe("official close + badge", () => {
  it("post/overnight keep today's regular complete", () => {
    assert.equal(usEquityTodayRegularSessionComplete(nyDate("2026-12-17", 16, 1)), true);
    assert.equal(usEquityTodayRegularSessionComplete(nyDate("2026-12-17", 21, 0)), true);
    assert.equal(usEquityTodayRegularSessionComplete(nyDate("2026-12-18", 2, 0)), false);
  });

  it("lastUsRegularSessionCloseUnix is after 16:00 on post", () => {
    const close = lastUsRegularSessionCloseUnix(nyDate("2026-12-17", 17, 0));
    const d = new Date(close * 1000);
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(d);
    const h = Number(parts.find((p) => p.type === "hour")?.value);
    const m = Number(parts.find((p) => p.type === "minute")?.value);
    assert.equal(h, 16);
    assert.equal(m, 0);
  });

  it("overnight badge label", () => {
    const display = getUsEquitySessionBadgeDisplay(nyDate("2026-12-17", 21, 0));
    assert.equal(display.kind, "overnight");
    assert.match(formatUsEquitySessionBadgeLabel(display), /Overnight/);
  });
});

describe("timezone independence (wall clock is NY)", () => {
  it("same instant resolves identically regardless of process TZ", () => {
    const instant = nyDate("2026-12-17", 16, 0);
    assert.equal(getUsEquityMarketSession(instant), "post");
  });
});

describe("5D trading-session lookback", () => {
  it("during RTH includes forming today + 4 prior sessions", () => {
    // Thu 2026-12-17 12:00 ET → sessions: Mon 14 … Thu 17
    const ymds = usEquityLastNTradingSessionYmds(nyDate("2026-12-17", 12, 0), 5);
    assert.deepEqual(ymds, [
      "2026-12-11",
      "2026-12-14",
      "2026-12-15",
      "2026-12-16",
      "2026-12-17",
    ]);
  });

  it("before open uses five completed sessions (excludes today)", () => {
    // Thu 2026-12-17 08:00 ET pre → Fri 11 … Wed 16
    const ymds = usEquityLastNTradingSessionYmds(nyDate("2026-12-17", 8, 0), 5);
    assert.deepEqual(ymds, [
      "2026-12-10",
      "2026-12-11",
      "2026-12-14",
      "2026-12-15",
      "2026-12-16",
    ]);
  });

  it("Monday morning skips weekend", () => {
    // Mon 2026-12-21 10:00 ET → Tue 15 … Mon 21
    const ymds = usEquityLastNTradingSessionYmds(nyDate("2026-12-21", 10, 0), 5);
    assert.deepEqual(ymds, [
      "2026-12-15",
      "2026-12-16",
      "2026-12-17",
      "2026-12-18",
      "2026-12-21",
    ]);
  });

  it("calendar lookback expands past weekends/holidays", () => {
    // Week with Christmas (Fri 2026-12-25 holiday): from Tue 2026-12-29 RTH
    const days = usEquityCalendarLookbackDaysForTradingSessions(
      5,
      nyDate("2026-12-29", 12, 0),
    );
    assert.ok(days >= 7, `expected lookback ≥7 got ${days}`);
    const ymds = usEquityLastNTradingSessionYmds(nyDate("2026-12-29", 12, 0), 5);
    assert.equal(ymds.length, 5);
    assert.ok(!ymds.includes("2026-12-25"));
    assert.ok(!ymds.includes("2026-12-26")); // Sat
    assert.ok(!ymds.includes("2026-12-27")); // Sun
  });
});
