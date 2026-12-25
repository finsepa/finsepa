/**
 * Early-close / holiday-rollover / normal-day extended-hours header behavior (offline).
 * Run: npx tsx --conditions=react-server --experimental-test-module-mocks --test <this file>
 */
import assert from "node:assert/strict";
import path from "node:path";
import { after, before, describe, it, mock } from "node:test";
import { pathToFileURL } from "node:url";

import {
  isExtendedHoursQuoteTimeSec,
  isLiveExtendedHoursPrint,
  usExtendedHoursStampSession,
  usRegularSessionCloseUnixAtOrBefore,
} from "@/lib/market/stock-extended-hours-pick";
import type { EodhdUsQuoteDelayedRow } from "@/lib/market/eodhd-us-quote-delayed";
import type { StockExtendedHoursHeader } from "@/lib/market/stock-extended-hours-header-types";
import type { StockPerformance } from "@/lib/market/stock-performance-types";
import type { Tiingo1mBar } from "@/lib/market/tiingo-http";

/** Unix sec for a December 2026 America/New_York wall time (EST = UTC-5). */
function ny(ymd: string, hour: number, minute: number, second = 0): number {
  const hh = String(hour).padStart(2, "0");
  const mm = String(minute).padStart(2, "0");
  const ss = String(second).padStart(2, "0");
  return Math.floor(new Date(`${ymd}T${hh}:${mm}:${ss}-05:00`).getTime() / 1000);
}
const at = (ymd: string, hour: number, minute: number) => new Date(ny(ymd, hour, minute) * 1000);

const EARLY = "2026-12-24"; // Thu — NYSE 13:00 early close
const HOLIDAY = "2026-12-25"; // Fri — Christmas
const NEXT = "2026-12-28"; // Mon — next trading day
const NORMAL = "2026-12-23"; // Wed — regular 16:00 close
const EARLY_CLOSE = ny(EARLY, 13, 0);
const NORMAL_CLOSE = ny(NORMAL, 16, 0);

describe("stamp classification on the NY trading calendar", () => {
  it("early close: 13:00 bell is close, 13:01+ is after-hours", () => {
    assert.equal(isExtendedHoursQuoteTimeSec(ny(EARLY, 13, 0)), false);
    assert.equal(isExtendedHoursQuoteTimeSec(ny(EARLY, 13, 0, 45)), false);
    assert.equal(isExtendedHoursQuoteTimeSec(ny(EARLY, 13, 1)), true);
    assert.equal(usExtendedHoursStampSession(ny(EARLY, 13, 15)), "post");
    assert.equal(usExtendedHoursStampSession(ny(EARLY, 16, 59)), "post");
    assert.equal(usExtendedHoursStampSession(ny(EARLY, 12, 59)), null);
  });

  it("early close: late session ends 17:00; no overnight into the holiday", () => {
    assert.equal(usExtendedHoursStampSession(ny(EARLY, 17, 0)), null);
    assert.equal(usExtendedHoursStampSession(ny(EARLY, 17, 0) + 0.008), null);
    assert.equal(usExtendedHoursStampSession(ny(EARLY, 18, 30)), null);
    assert.equal(usExtendedHoursStampSession(ny(EARLY, 21, 0)), null);
    assert.equal(usExtendedHoursStampSession(ny(HOLIDAY, 2, 0)), null);
  });

  it("holiday daytime has no session; rollover resumes Sunday night / Monday pre", () => {
    assert.equal(usExtendedHoursStampSession(ny(HOLIDAY, 6, 0)), null);
    assert.equal(usExtendedHoursStampSession(ny(HOLIDAY, 17, 0)), null);
    assert.equal(usExtendedHoursStampSession(ny("2026-12-27", 21, 0)), "overnight");
    assert.equal(usExtendedHoursStampSession(ny(NEXT, 5, 0)), "pre");
  });

  it("normal day keeps 16:00 close and 20:00 post end", () => {
    assert.equal(isExtendedHoursQuoteTimeSec(ny(NORMAL, 13, 15)), false);
    assert.equal(isExtendedHoursQuoteTimeSec(ny(NORMAL, 16, 0)), false);
    assert.equal(isExtendedHoursQuoteTimeSec(ny(NORMAL, 16, 1)), true);
    assert.equal(usExtendedHoursStampSession(ny(NORMAL, 13, 15)), null);
    assert.equal(usExtendedHoursStampSession(ny(NORMAL, 19, 59)), "post");
    // Exactly 20:00:00 is Tiingo's end-of-post snapshot stamp, not a trade.
    assert.equal(usExtendedHoursStampSession(ny(NORMAL, 20, 0)), null);
    assert.equal(usExtendedHoursStampSession(ny(NORMAL, 20, 0, 30)), "overnight");
  });

  it("close at or before a stamp follows early closes and holidays", () => {
    assert.equal(usRegularSessionCloseUnixAtOrBefore(ny(EARLY, 14, 15)), EARLY_CLOSE);
    assert.equal(usRegularSessionCloseUnixAtOrBefore(ny(EARLY, 12, 0)), NORMAL_CLOSE);
    assert.equal(usRegularSessionCloseUnixAtOrBefore(ny(HOLIDAY, 11, 0)), EARLY_CLOSE);
    assert.equal(usRegularSessionCloseUnixAtOrBefore(ny(NEXT, 5, 0)), EARLY_CLOSE);
    assert.equal(usRegularSessionCloseUnixAtOrBefore(ny(NORMAL, 18, 0)), NORMAL_CLOSE);
  });
});

describe("isLiveExtendedHoursPrint on early close", () => {
  for (const [h, m] of [
    [13, 15],
    [14, 15],
    [15, 15],
  ] as const) {
    it(`accepts post ${h}:${m} ET after the 13:00 close (Dec 24 repro)`, () => {
      assert.equal(
        isLiveExtendedHoursPrint({ session: "post", timeSec: ny(EARLY, h, m), calendarCloseTs: EARLY_CLOSE }),
        true,
      );
    });
  }

  it("rejects the frozen 13:00 bell, regular trades, gap and future stamps", () => {
    const post = (timeSec: number, wallNow?: Date) =>
      isLiveExtendedHoursPrint({ session: "post", timeSec, calendarCloseTs: EARLY_CLOSE, wallNow });
    assert.equal(post(ny(EARLY, 13, 0)), false);
    assert.equal(post(ny(EARLY, 13, 0, 40)), false);
    assert.equal(post(ny(EARLY, 12, 45)), false);
    assert.equal(post(ny(EARLY, 17, 30)), false);
    assert.equal(post(ny(EARLY, 15, 0), at(EARLY, 14, 0)), false);
    assert.equal(
      isLiveExtendedHoursPrint({ session: "overnight", timeSec: ny(EARLY, 21, 0), calendarCloseTs: EARLY_CLOSE }),
      false,
    );
  });

  it("rejects a stale prior-session print", () => {
    assert.equal(
      isLiveExtendedHoursPrint({ session: "post", timeSec: ny(NORMAL, 17, 0), calendarCloseTs: EARLY_CLOSE }),
      false,
    );
    // Monday pre-market must not revive the Dec 24 after-hours print.
    assert.equal(
      isLiveExtendedHoursPrint({ session: "pre", timeSec: ny(EARLY, 16, 30), calendarCloseTs: EARLY_CLOSE }),
      false,
    );
    assert.equal(
      isLiveExtendedHoursPrint({ session: "pre", timeSec: ny(NEXT, 5, 55), calendarCloseTs: EARLY_CLOSE }),
      true,
    );
  });

  it("normal day: 13:15 regular trade and 16:00 bell rejected, 16:30 accepted", () => {
    const post = (timeSec: number) =>
      isLiveExtendedHoursPrint({ session: "post", timeSec, calendarCloseTs: NORMAL_CLOSE });
    assert.equal(post(ny(NORMAL, 13, 15)), false);
    assert.equal(post(ny(NORMAL, 16, 0)), false);
    assert.equal(post(ny(NORMAL, 16, 30)), true);
  });
});

type TiingoFixture = {
  price: number;
  previousClose: number | null;
  quotedAtSec: number;
  stale: boolean;
  quotedAtInferred?: true;
};
type MassiveFixture = {
  price: number;
  previousClose: number | null;
  dayClose: number | null;
  quotedAtSec: number;
  quotedAtInferred?: true;
};

const fixtures: {
  tiingo: TiingoFixture | null;
  eodhd: EodhdUsQuoteDelayedRow | null;
  massive: MassiveFixture | null;
  useMassive: boolean;
  bars: Tiingo1mBar[];
  barsCalls: number;
} = { tiingo: null, eodhd: null, massive: null, useMassive: false, bars: [], barsCalls: 0 };

const moduleUrl = (rel: string) => pathToFileURL(path.resolve(rel)).href;

let buildStockExtendedHoursHeaderQuote: typeof import("@/lib/market/stock-extended-hours-header").buildStockExtendedHoursHeaderQuote;
let resolveExtendedHoursLiveQuote: typeof import("@/lib/market/stock-extended-hours-header").resolveExtendedHoursLiveQuote;
const realFetch = globalThis.fetch;

before(async () => {
  globalThis.fetch = (async () => {
    throw new Error("network disabled in offline test");
  }) as typeof fetch;
  mock.module(moduleUrl("lib/market/tiingo-us-stock-snapshot.ts"), {
    namedExports: { fetchTiingoUsStockLiveQuote: async () => fixtures.tiingo },
  });
  mock.module(moduleUrl("lib/market/tiingo-http.ts"), {
    namedExports: {
      fetchTiingo1mBars: async () => {
        fixtures.barsCalls += 1;
        return { bars: fixtures.bars, stale: false };
      },
    },
  });
  mock.module(moduleUrl("lib/market/eodhd-us-quote-delayed.ts"), {
    namedExports: { fetchEodhdUsQuoteDelayed: async () => fixtures.eodhd },
  });
  mock.module(moduleUrl("lib/market/massive-us-stock-snapshot.ts"), {
    namedExports: { fetchMassiveUsStockLiveQuote: async () => fixtures.massive },
  });
  mock.module(moduleUrl("lib/market/live-equity-tip-provider.ts"), {
    namedExports: {
      resolveLiveTipProvider: () => "tiingo",
      getLiveEquityExtendedHoursQuote: async () => null,
    },
  });
  mock.module(moduleUrl("lib/market/tiingo-live-tickers.ts"), {
    namedExports: { usesTiingoLiveStockSpot: () => true },
  });
  mock.module(moduleUrl("lib/market/massive-live-tickers.ts"), {
    namedExports: { usesMassiveLiveStockSpot: () => fixtures.useMassive },
  });
  mock.module(moduleUrl("lib/market/yahoo-live-tickers.ts"), {
    namedExports: { usesYahooLiveStockSpot: () => false },
  });
  mock.module(moduleUrl("lib/market/stock-performance.ts"), {
    namedExports: { getStockPerformance: async () => null },
  });
  mock.module(moduleUrl("lib/market/us-equity-live-session-server.ts"), {
    namedExports: { resolveUsEquityLiveRegularSessionActive: async () => null },
  });
  const mod = await import("@/lib/market/stock-extended-hours-header");
  buildStockExtendedHoursHeaderQuote = mod.buildStockExtendedHoursHeaderQuote;
  resolveExtendedHoursLiveQuote = mod.resolveExtendedHoursLiveQuote;
});

after(() => {
  globalThis.fetch = realFetch;
});

const US_META = { exchange: "NASDAQ", countryIso: "US" };

async function header(
  now: Date,
  tiingo: TiingoFixture | null,
  sessionCloseUsd: number | null = 100,
  eodhd: EodhdUsQuoteDelayedRow | null = null,
  opts: { performance?: StockPerformance | null; massive?: MassiveFixture | null; bars?: Tiingo1mBar[] } = {},
): Promise<StockExtendedHoursHeader> {
  fixtures.tiingo = tiingo;
  fixtures.bars = opts.bars ?? [];
  fixtures.barsCalls = 0;
  fixtures.eodhd = eodhd;
  fixtures.massive = opts.massive ?? null;
  fixtures.useMassive = opts.massive != null;
  const h = await buildStockExtendedHoursHeaderQuote(
    "AAPL",
    opts.performance ?? null,
    US_META,
    now,
    sessionCloseUsd,
  );
  assert.ok(h, "expected a header payload");
  return h;
}

const tiingoAt = (quotedAtSec: number, price = 101): TiingoFixture => ({
  price,
  previousClose: 99,
  quotedAtSec,
  stale: false,
});
/** Tiingo 1m bar with trades in that minute (the trade source; snapshot `tngoLast` is a reference). */
const bar = (time: number, close = 101, volume = 25): Tiingo1mBar => ({
  time,
  open: close,
  high: close,
  low: close,
  close,
  volume,
});
/** Snapshot reference + matching trade bar at the same minute. */
const tiingoTrade = (sec: number, price = 101) => ({ tiingo: tiingoAt(sec, price), bars: [bar(sec, price)] });

describe("buildStockExtendedHoursHeaderQuote — Dec 24 early close", () => {
  for (const [h, m, label] of [
    [13, 15, "1:15 PM"],
    [14, 15, "2:15 PM"],
    [15, 15, "3:15 PM"],
  ] as const) {
    it(`post print ${label} is live with a 1:00 PM close`, async () => {
      const t = tiingoTrade(ny(EARLY, h, m));
      const out = await header(at(EARLY, 16, 30), t.tiingo, 100, null, { bars: t.bars });
      assert.equal(out.session, "post");
      assert.equal(out.hasLiveExtendedPrint, true);
      assert.equal(out.closePrice, 100);
      assert.equal(out.extendedPrice, 101);
      assert.equal(out.closeTimestampLabel, "At close: Dec 24, 2026, 1:00 PM EST");
      assert.equal(out.extendedTimestampLabel, `After-hours: Dec 24, 2026, ${label} EST`);
    });
  }

  it("Tiingo frozen at the 13:00 bell is the close, not an after-hours print", async () => {
    const out = await header(at(EARLY, 14, 20), tiingoAt(ny(EARLY, 13, 0), 100), null);
    assert.equal(out.hasLiveExtendedPrint, false);
    assert.equal(out.closePrice, 100);
    assert.equal(out.closeTimestampLabel, "At close: Dec 24, 2026, 1:00 PM EST");
  });

  it("a 14:15 Tiingo after-hours print is never used as the cash close", async () => {
    const t = tiingoTrade(ny(EARLY, 14, 15), 101);
    fixtures.tiingo = t.tiingo;
    fixtures.eodhd = null;
    fixtures.bars = t.bars;
    const out = await buildStockExtendedHoursHeaderQuote("AAPL", null, US_META, at(EARLY, 14, 20), null);
    // No trustworthy close known → no payload rather than the AH price (or prior) as "At close".
    assert.ok(out == null || out.closePrice !== 101);
  });

  it("regular-session and stale prior-day prints are rejected", async () => {
    const regular = await header(at(EARLY, 14, 20), tiingoAt(ny(EARLY, 12, 30), 100.5));
    assert.equal(regular.hasLiveExtendedPrint, false);
    const stale = await header(at(EARLY, 14, 20), tiingoAt(ny(NORMAL, 17, 0), 98), 100, {
      ethPrice: 98,
      ethTime: ny(NORMAL, 17, 0) * 1000,
      previousClosePrice: 99,
    });
    assert.equal(stale.hasLiveExtendedPrint, false);
    assert.equal(stale.closeTimestampLabel, "At close: Dec 24, 2026, 1:00 PM EST");
  });

  it("EODHD eth after the early close resolves as a live post print", async () => {
    const row: EodhdUsQuoteDelayedRow = {
      ethPrice: 101.25,
      ethTime: ny(EARLY, 14, 15) * 1000,
      lastTradePrice: 100,
      lastTradeTime: ny(EARLY, 13, 0) * 1000,
      previousClosePrice: 99,
    };
    const live = resolveExtendedHoursLiveQuote(row, EARLY_CLOSE, at(EARLY, 14, 20));
    assert.deepEqual(live, { price: 101.25, timeSec: ny(EARLY, 14, 15), session: "post" });
    const out = await header(at(EARLY, 14, 20), null, 100, row);
    assert.equal(out.hasLiveExtendedPrint, true);
    assert.equal(out.extendedPrice, 101.25);
    assert.equal(out.closeTimestampLabel, "At close: Dec 24, 2026, 1:00 PM EST");
  });

  it("closed gap after 17:00: last late-session print stays, gap stamps hide", async () => {
    const late = await header(at(EARLY, 18, 0), tiingoAt(ny(EARLY, 16, 59)), 100, null, {
      bars: [bar(ny(EARLY, 16, 59))],
    });
    assert.equal(late.session, "post");
    assert.equal(late.hasLiveExtendedPrint, true);
    assert.equal(late.extendedTimestampLabel, "After-hours: Dec 24, 2026, 4:59 PM EST");
    const gap = await header(at(EARLY, 18, 0), tiingoAt(ny(EARLY, 17, 30)), 100, null, {
      bars: [bar(ny(EARLY, 17, 0)), bar(ny(EARLY, 17, 30))],
    });
    assert.equal(gap.hasLiveExtendedPrint, false);
  });
});

describe("buildStockExtendedHoursHeaderQuote — holiday rollover", () => {
  it("Christmas day keeps the Dec 24 after-hours print and 1:00 PM close", async () => {
    const t = tiingoTrade(ny(EARLY, 16, 30));
    const out = await header(at(HOLIDAY, 11, 0), t.tiingo, 100, null, { bars: t.bars });
    assert.equal(out.session, "post");
    assert.equal(out.hasLiveExtendedPrint, true);
    assert.equal(out.closeTimestampLabel, "At close: Dec 24, 2026, 1:00 PM EST");
    assert.equal(out.extendedTimestampLabel, "After-hours: Dec 24, 2026, 4:30 PM EST");
  });

  it("Monday pre-market anchors on the Dec 24 close and rejects the stale AH print", async () => {
    const t = tiingoTrade(ny(NEXT, 5, 55), 102);
    const pre = await header(at(NEXT, 6, 0), t.tiingo, 100, null, { bars: t.bars });
    assert.equal(pre.session, "pre");
    assert.equal(pre.hasLiveExtendedPrint, true);
    assert.equal(pre.closeTimestampLabel, "At close: Dec 24, 2026, 1:00 PM EST");
    const staleTrade = tiingoTrade(ny(EARLY, 16, 30), 101);
    const stale = await header(at(NEXT, 6, 0), staleTrade.tiingo, 100, null, { bars: staleTrade.bars });
    assert.equal(stale.hasLiveExtendedPrint, false);
  });
});

describe("buildStockExtendedHoursHeaderQuote — normal day", () => {
  it("16:20 post print is live with a 4:00 PM close", async () => {
    const t = tiingoTrade(ny(NORMAL, 16, 20));
    const out = await header(at(NORMAL, 16, 30), t.tiingo, 100, null, { bars: t.bars });
    assert.equal(out.session, "post");
    assert.equal(out.hasLiveExtendedPrint, true);
    assert.equal(out.closeTimestampLabel, "At close: Dec 23, 2026, 4:00 PM EST");
    assert.equal(out.extendedTimestampLabel, "After-hours: Dec 23, 2026, 4:20 PM EST");
  });

  it("16:00 bell freeze and a 13:15 regular trade are not after-hours", async () => {
    const bell = await header(at(NORMAL, 16, 30), tiingoAt(ny(NORMAL, 16, 0), 100), null);
    assert.equal(bell.hasLiveExtendedPrint, false);
    assert.equal(bell.closePrice, 100);
    assert.equal(bell.closeTimestampLabel, "At close: Dec 23, 2026, 4:00 PM EST");
    const regular = await header(at(NORMAL, 16, 30), tiingoAt(ny(NORMAL, 13, 15), 100.5));
    assert.equal(regular.hasLiveExtendedPrint, false);
  });

  it("20:30 overnight print is live (next morning trades)", async () => {
    const t = tiingoTrade(ny(NORMAL, 20, 30));
    const out = await header(at(NORMAL, 21, 0), t.tiingo, 100, null, { bars: t.bars });
    assert.equal(out.session, "overnight");
    assert.equal(out.hasLiveExtendedPrint, true);
    assert.equal(out.closeTimestampLabel, "At close: Dec 23, 2026, 4:00 PM EST");
  });
});

function perf(price: number, priceDate: string, d1: number): StockPerformance {
  return {
    ticker: "AAPL",
    price,
    priceDate,
    d1,
    d5: null,
    d7: null,
    m1: null,
    m6: null,
    ytd: null,
    y1: null,
    y5: null,
    y10: null,
    all: null,
    annualReturns: [],
  };
}

/** Provider payloads read back on 2026-12-25 01:36 ET (Tiingo snapshot + EODHD us-quote-delayed). */
const NVDA_TIINGO: TiingoFixture = {
  price: 140.86,
  previousClose: 141.83,
  quotedAtSec: ny(EARLY, 17, 0) + 0.008,
  stale: false,
};
const NVDA_EODHD: EodhdUsQuoteDelayedRow = {
  lastTradePrice: 140.86,
  lastTradeTime: ny(EARLY, 16, 59, 57) * 1000,
  ethPrice: 140.86,
  ethTime: ny(EARLY, 16, 59, 57) * 1000,
  bidPrice: 140.87,
  bidTime: ny(EARLY, 16, 59, 58) * 1000,
  askPrice: 140.88,
  askTime: ny(EARLY, 16, 59, 57) * 1000,
  previousClosePrice: 141.83,
  change: -0.97,
  timestamp: ny(EARLY, 16, 59),
};
const NVDA_PERF = perf(141.83, EARLY, (141.83 / 140.81 - 1) * 100);
const PYPL_TIINGO: TiingoFixture = {
  price: 57.18,
  previousClose: 57.17,
  quotedAtSec: ny(EARLY, 17, 0) + 0.006,
  stale: false,
};
const PYPL_EODHD: EodhdUsQuoteDelayedRow = {
  lastTradePrice: 57.17,
  lastTradeTime: ny(EARLY, 15, 39, 8) * 1000,
  ethPrice: 57.17,
  ethTime: ny(EARLY, 15, 39, 8) * 1000,
  bidPrice: 57.1,
  bidTime: ny(EARLY, 16, 35) * 1000,
  askPrice: 57.17,
  askTime: ny(EARLY, 16, 57, 22) * 1000,
  change: 0,
  timestamp: ny(EARLY, 15, 39),
};
const PYPL_PERF = perf(57.17, EARLY, (57.17 / 56.42 - 1) * 100);

describe("real Dec 24 payload replay (Tiingo 17:00:00 snapshot stamp)", () => {
  for (const [label, wall] of [
    ["Christmas 01:36", at(HOLIDAY, 1, 36)],
    ["Saturday noon", at("2026-12-26", 12, 0)],
    ["Sunday 21:00 overnight", at("2026-12-27", 21, 0)],
  ] as const) {
    it(`NVDA ${label}: real 16:59:57 AH trade, 1:00 PM close, day move vs Dec 23`, async () => {
      const out = await header(wall, NVDA_TIINGO, null, NVDA_EODHD, { performance: NVDA_PERF });
      assert.equal(out.session, "post");
      assert.equal(out.hasLiveExtendedPrint, true);
      assert.equal(out.closePrice, 141.83);
      assert.equal(out.closeTimestampLabel, "At close: Dec 24, 2026, 1:00 PM EST");
      assert.equal(out.extendedPrice, 140.86);
      assert.equal(out.extendedTimeUnix, ny(EARLY, 16, 59, 57));
      assert.equal(out.extendedTimestampLabel, "After-hours: Dec 24, 2026, 4:59 PM EST");
      assert.ok(Math.abs((out.closeChangeAbs ?? 0) - (141.83 - 140.81)) < 1e-6);
    });
  }

  it("NVDA with the iOS close param still resolves the AH print (rolled prevClose)", async () => {
    const out = await header(at(HOLIDAY, 1, 36), NVDA_TIINGO, 141.83, NVDA_EODHD, { performance: NVDA_PERF });
    assert.equal(out.hasLiveExtendedPrint, true);
    assert.equal(out.closePrice, 141.83);
    assert.equal(out.extendedPrice, 140.86);
  });

  it("PYPL: consolidated 15:39:08 trade, not Tiingo IEX 57.18 re-stamped 17:00", async () => {
    const out = await header(at(HOLIDAY, 1, 36), PYPL_TIINGO, null, PYPL_EODHD, { performance: PYPL_PERF });
    assert.equal(out.hasLiveExtendedPrint, true);
    assert.equal(out.closePrice, 57.17);
    assert.equal(out.extendedPrice, 57.17);
    assert.equal(out.extendedTimeUnix, ny(EARLY, 15, 39, 8));
    assert.equal(out.extendedChangeAbs, 0);
  });

  it("no valid trade anywhere → close-only, never a fabricated time", async () => {
    const out = await header(at(HOLIDAY, 1, 36), NVDA_TIINGO, null, null, { performance: NVDA_PERF });
    assert.equal(out.hasLiveExtendedPrint, false);
    assert.equal(out.closePrice, 141.83);
  });

  it("gap trade after the 17:00 late-session end loses to the last valid print", async () => {
    const row: EodhdUsQuoteDelayedRow = {
      ...NVDA_EODHD,
      ethPrice: 139.5,
      ethTime: ny(EARLY, 17, 40) * 1000,
      bidPrice: undefined,
      askPrice: undefined,
    };
    const out = await header(at(HOLIDAY, 9, 0), null, null, row, { performance: NVDA_PERF });
    assert.equal(out.extendedPrice, 140.86);
    assert.equal(out.extendedTimeUnix, ny(EARLY, 16, 59, 57));
  });

  it("Massive untimed (fetch-time) stamp is not an after-hours print", async () => {
    const out = await header(at(HOLIDAY, 1, 36), null, null, null, {
      performance: NVDA_PERF,
      massive: { price: 140.5, previousClose: 140.81, dayClose: 141.83, quotedAtSec: ny(HOLIDAY, 1, 36), quotedAtInferred: true },
    });
    assert.equal(out.hasLiveExtendedPrint, false);
  });

  it("Massive timed 16:59:57 print is accepted under its own stamp", async () => {
    const out = await header(at(HOLIDAY, 1, 36), null, null, null, {
      performance: NVDA_PERF,
      massive: { price: 140.86, previousClose: 140.81, dayClose: 141.83, quotedAtSec: ny(EARLY, 16, 59, 57) },
    });
    assert.equal(out.hasLiveExtendedPrint, true);
    assert.equal(out.extendedTimeUnix, ny(EARLY, 16, 59, 57));
    assert.equal(out.closePrice, 141.83);
  });
});

describe("normal day end-of-post snapshot stamp", () => {
  it("Tiingo 20:00:00 snapshot falls through to the real 19:59:50 EODHD trade", async () => {
    const row: EodhdUsQuoteDelayedRow = {
      ethPrice: 101.4,
      ethTime: ny(NORMAL, 19, 59, 50) * 1000,
      lastTradePrice: 101.4,
      lastTradeTime: ny(NORMAL, 19, 59, 50) * 1000,
      previousClosePrice: 99,
    };
    const out = await header(at(NORMAL, 21, 0), tiingoAt(ny(NORMAL, 20, 0) + 0.004, 101.6), 100, row, {
      performance: perf(100, NORMAL, 1),
    });
    assert.equal(out.session, "post");
    assert.equal(out.extendedPrice, 101.4);
    assert.equal(out.extendedTimeUnix, ny(NORMAL, 19, 59, 50));
    assert.equal(out.hasLiveExtendedPrint, true);
  });
});

describe("pre-market: no stale / untimed data becomes a fresh pre quote", () => {
  const PRE_NOW = at(NEXT, 6, 0);
  const NOW_SEC = ny(NEXT, 6, 0);
  const staleRow: EodhdUsQuoteDelayedRow = {
    ...NVDA_EODHD,
    timestamp: ny(NEXT, 5, 59), // snapshot time must not relabel the Dec 24 eth as pre
  };

  it("stale Dec 24 trade + book with a fresh snapshot stamp → close-only", async () => {
    const out = await header(PRE_NOW, null, null, staleRow, { performance: NVDA_PERF });
    assert.equal(out.session, "pre");
    assert.equal(out.hasLiveExtendedPrint, false);
    assert.notEqual(out.extendedTimeUnix, NOW_SEC);
    assert.equal(out.closeTimestampLabel, "At close: Dec 24, 2026, 1:00 PM EST");
  });

  it("untimed book (no bid/ask/eth times) never gets stamped with now", async () => {
    const row: EodhdUsQuoteDelayedRow = { bidPrice: 142, askPrice: 142.1, ethPrice: 142.05, previousClosePrice: 141.83 };
    const out = await header(PRE_NOW, null, null, row, { performance: NVDA_PERF });
    assert.equal(out.hasLiveExtendedPrint, false);
    assert.notEqual(out.extendedTimeUnix, NOW_SEC);
  });

  it("valid same-day pre trade keeps its own 05:40 stamp (not now)", async () => {
    const row: EodhdUsQuoteDelayedRow = {
      ethPrice: 142.2,
      ethTime: ny(NEXT, 5, 40) * 1000,
      lastTradePrice: 140.86,
      lastTradeTime: ny(EARLY, 16, 59, 57) * 1000,
      previousClosePrice: 141.83,
    };
    const out = await header(PRE_NOW, null, null, row, { performance: NVDA_PERF });
    assert.equal(out.session, "pre");
    assert.equal(out.hasLiveExtendedPrint, true);
    assert.equal(out.extendedPrice, 142.2);
    assert.equal(out.extendedTimeUnix, ny(NEXT, 5, 40));
    assert.equal(out.extendedTimestampLabel, "Pre-market: Dec 28, 2026, 5:40 AM EST");
  });

  it("overnight 03:00 stamp is not relabeled as pre-market", async () => {
    const row: EodhdUsQuoteDelayedRow = { ethPrice: 141.5, ethTime: ny(NEXT, 3, 0) * 1000, previousClosePrice: 141.83 };
    const out = await header(PRE_NOW, null, null, row, { performance: NVDA_PERF });
    assert.equal(out.hasLiveExtendedPrint, false);
  });

  it("Tiingo untimed or stale-stamped tip is not a pre print", async () => {
    const untimed = await header(PRE_NOW, { ...tiingoAt(NOW_SEC, 142.5), quotedAtInferred: true }, null, null, {
      performance: NVDA_PERF,
    });
    assert.equal(untimed.hasLiveExtendedPrint, false);
    const stale = await header(PRE_NOW, tiingoAt(ny(EARLY, 16, 30), 142.5), null, null, { performance: NVDA_PERF });
    assert.equal(stale.hasLiveExtendedPrint, false);
    const regular = await header(PRE_NOW, tiingoAt(ny(EARLY, 12, 0), 142.5), null, null, { performance: NVDA_PERF });
    assert.equal(regular.hasLiveExtendedPrint, false);
  });

  it("Massive regular-stamp price off prior close is not relabeled pre with now", async () => {
    const out = await header(PRE_NOW, null, null, null, {
      performance: NVDA_PERF,
      massive: { price: 143, previousClose: 141.83, dayClose: null, quotedAtSec: ny(EARLY, 12, 30) },
    });
    assert.equal(out.hasLiveExtendedPrint, false);
    assert.notEqual(out.extendedTimeUnix, NOW_SEC);
  });

  it("Tiingo real 05:55 pre trade bar is used with its own stamp", async () => {
    const t = tiingoTrade(ny(NEXT, 5, 55), 142.4);
    const out = await header(PRE_NOW, t.tiingo, null, null, { performance: NVDA_PERF, bars: t.bars });
    assert.equal(out.session, "pre");
    assert.equal(out.hasLiveExtendedPrint, true);
    assert.equal(out.extendedTimeUnix, ny(NEXT, 5, 55));
    assert.equal(out.closePrice, 141.83);
  });

  it("normal-day pre (Dec 23 07:00) uses the Dec 22 close and today's pre stamp", async () => {
    const row: EodhdUsQuoteDelayedRow = { ethPrice: 99.5, ethTime: ny(NORMAL, 6, 45) * 1000, previousClosePrice: 98 };
    const out = await header(at(NORMAL, 7, 0), null, null, row, { performance: perf(98, "2026-12-22", 0.5) });
    assert.equal(out.session, "pre");
    assert.equal(out.hasLiveExtendedPrint, true);
    assert.equal(out.extendedTimeUnix, ny(NORMAL, 6, 45));
    assert.equal(out.closeTimestampLabel, "At close: Dec 22, 2026, 4:00 PM EST");
  });
});

/** SPGI Tiingo snapshot read back 2026-12-25: tngoLast == lqRefPrice (book reference), not a trade. */
const SPGI_TIINGO: TiingoFixture = {
  price: 470.245,
  previousClose: 470.15,
  quotedAtSec: ny(EARLY, 16, 55, 31),
  stale: false,
};
const SPGI_PERF = perf(470.15, EARLY, 0.4);

describe("extended print only from timestamped trades (all symbols)", () => {
  it("Tiingo snapshot reference price alone is never an after-hours print", async () => {
    const out = await header(at(HOLIDAY, 1, 36), SPGI_TIINGO, null, null, { performance: SPGI_PERF });
    assert.equal(out.hasLiveExtendedPrint, false);
    assert.notEqual(out.extendedPrice, 470.245);
    assert.equal(out.closePrice, 470.15);
  });

  it("EODHD consolidated AH trade wins over the Tiingo reference; bars not fetched", async () => {
    const row: EodhdUsQuoteDelayedRow = {
      ethPrice: 470.3,
      ethTime: ny(EARLY, 16, 41, 12) * 1000,
      lastTradePrice: 470.3,
      lastTradeTime: ny(EARLY, 16, 41, 12) * 1000,
      previousClosePrice: 470.15,
    };
    const out = await header(at(HOLIDAY, 1, 36), SPGI_TIINGO, null, row, {
      performance: SPGI_PERF,
      bars: [bar(ny(EARLY, 16, 50), 470.2)],
    });
    assert.equal(out.hasLiveExtendedPrint, true);
    assert.equal(out.extendedPrice, 470.3);
    assert.equal(out.extendedTimeUnix, ny(EARLY, 16, 41, 12));
    assert.equal(fixtures.barsCalls, 0);
  });

  it("fallback: EODHD has no valid AH trade → newest Tiingo trade bar with its minute stamp", async () => {
    const row: EodhdUsQuoteDelayedRow = {
      lastTradePrice: 470.15,
      lastTradeTime: ny(EARLY, 13, 0) * 1000, // bell print
      previousClosePrice: 470.15,
    };
    const out = await header(at(HOLIDAY, 1, 36), SPGI_TIINGO, null, row, {
      performance: SPGI_PERF,
      bars: [
        bar(ny(EARLY, 12, 59), 470.1),
        bar(ny(EARLY, 13, 0), 470.15, 900), // bell minute
        bar(ny(EARLY, 16, 54), 470.28),
        bar(ny(EARLY, 16, 55), 470.24, 0), // quote-only minute, no trades
        bar(ny(EARLY, 17, 0), 470.5), // closed gap after 17:00
      ],
    });
    assert.equal(fixtures.barsCalls, 1);
    assert.equal(out.session, "post");
    assert.equal(out.hasLiveExtendedPrint, true);
    assert.equal(out.extendedPrice, 470.28);
    assert.equal(out.extendedTimeUnix, ny(EARLY, 16, 54));
    assert.equal(out.closePrice, 470.15);
    assert.equal(out.closeTimestampLabel, "At close: Dec 24, 2026, 1:00 PM EST");
  });

  it("no trade anywhere (no EODHD row, only regular / stale bars) → close-only, no fabricated time", async () => {
    const out = await header(at(HOLIDAY, 1, 36), SPGI_TIINGO, null, null, {
      performance: SPGI_PERF,
      bars: [bar(ny(EARLY, 12, 30), 470), bar(ny(NORMAL, 17, 0), 468)],
    });
    assert.equal(out.hasLiveExtendedPrint, false);
    assert.equal(out.extendedTimeUnix, EARLY_CLOSE);
  });

  it("pre-market fallback bar must be today's pre session", async () => {
    const t = tiingoAt(ny(NEXT, 5, 55), 471);
    const stale = await header(at(NEXT, 6, 0), t, null, null, {
      performance: SPGI_PERF,
      bars: [bar(ny(EARLY, 16, 54), 470.28)],
    });
    assert.equal(stale.hasLiveExtendedPrint, false);
    const fresh = await header(at(NEXT, 6, 0), t, null, null, {
      performance: SPGI_PERF,
      bars: [bar(ny(EARLY, 16, 54), 470.28), bar(ny(NEXT, 5, 52), 471.1)],
    });
    assert.equal(fresh.session, "pre");
    assert.equal(fresh.hasLiveExtendedPrint, true);
    assert.equal(fresh.extendedPrice, 471.1);
    assert.equal(fresh.extendedTimeUnix, ny(NEXT, 5, 52));
  });

  it("official EOD close beats Tiingo's bell-minute reference (ACMR 36.59 vs 36.64)", async () => {
    const row: EodhdUsQuoteDelayedRow = {
      ethPrice: 36.7,
      ethTime: ny(EARLY, 15, 10) * 1000,
      previousClosePrice: 36.59,
    };
    const out = await header(
      at(HOLIDAY, 1, 36),
      { price: 36.64, previousClose: 36.59, quotedAtSec: ny(EARLY, 13, 0) + 0.72, stale: false },
      null,
      row,
      { performance: perf(36.59, EARLY, 1.2) },
    );
    assert.equal(out.closePrice, 36.59);
    assert.equal(out.extendedPrice, 36.7);
  });

  it("regular session → no extended-hours payload", async () => {
    fixtures.tiingo = tiingoAt(ny(NORMAL, 11, 0));
    fixtures.eodhd = null;
    fixtures.bars = [bar(ny(NORMAL, 10, 59))];
    const out = await buildStockExtendedHoursHeaderQuote("AAPL", null, US_META, at(NORMAL, 11, 0), 100);
    assert.equal(out, null);
  });

  it("early-close afternoon (13:30) is after-hours, not regular", async () => {
    const t = tiingoTrade(ny(EARLY, 13, 25), 101);
    const out = await header(at(EARLY, 13, 30), t.tiingo, 100, null, { bars: t.bars });
    assert.equal(out.session, "post");
    assert.equal(out.hasLiveExtendedPrint, true);
    assert.equal(out.extendedTimeUnix, ny(EARLY, 13, 25));
  });
});

describe("session-boundary close reports are not after-hours trades", () => {
  it("early close: exact 16:00:00 standard-bell second is a marker; 16:00:01 is a trade", () => {
    assert.equal(usExtendedHoursStampSession(ny(EARLY, 16, 0) + 0.001), null);
    assert.equal(usExtendedHoursStampSession(ny(EARLY, 16, 0, 1)), "post");
    assert.equal(usExtendedHoursStampSession(ny(EARLY, 15, 59, 59)), "post");
  });

  it("SPGI real row: lastTrade 470.15 @16:00:00.001 (close report) loses to eth 470.9541 @15:14:38", async () => {
    const row: EodhdUsQuoteDelayedRow = {
      lastTradePrice: 470.15,
      lastTradeTime: 1798146000001,
      ethPrice: 470.9541,
      ethTime: 1798143278236,
      bidPrice: 470.25,
      bidTime: ny(EARLY, 14, 12, 53) * 1000,
      askPrice: 471,
      askTime: ny(EARLY, 14, 38, 56) * 1000,
      timestamp: 1798146000,
    };
    const out = await header(at(HOLIDAY, 2, 5), SPGI_TIINGO, null, row, { performance: SPGI_PERF });
    assert.equal(out.hasLiveExtendedPrint, true);
    assert.equal(out.extendedPrice, 470.9541);
    assert.equal(out.extendedTimeUnix, Math.floor(1798143278236 / 1000));
    assert.equal(out.closePrice, 470.15);
  });

  it("SPY real row: lastTrade @17:00:00.2 (session-end report) loses to eth @16:59:55", async () => {
    const row: EodhdUsQuoteDelayedRow = {
      lastTradePrice: 740.23,
      lastTradeTime: 1798149600202,
      ethPrice: 739.8415,
      ethTime: 1798149595279,
      timestamp: 1798149600,
    };
    const out = await header(at(HOLIDAY, 2, 5), null, null, row, { performance: perf(740.23, EARLY, 0.5) });
    assert.equal(out.extendedPrice, 739.8415);
    assert.equal(out.extendedTimeUnix, Math.floor(1798149595279 / 1000));
  });

  it("normal day: 16:00:00 is still the bell, not a marker-specific case", () => {
    assert.equal(usExtendedHoursStampSession(ny(NORMAL, 16, 0)), null);
    assert.equal(usExtendedHoursStampSession(ny(NORMAL, 16, 0, 30)), null); // bell minute
    assert.equal(usExtendedHoursStampSession(ny(NORMAL, 16, 1)), "post");
  });
});
