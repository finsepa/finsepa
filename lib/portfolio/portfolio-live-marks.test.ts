import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { PortfolioHolding } from "@/components/portfolio/portfolio-types";
import {
  equityLiveQuotesFromPayload,
  equityLiveQuotesToPayload,
} from "@/lib/market/equity-live-quotes-shared";
import { acceptedFromEquityLiveQuote } from "@/lib/market/live-quote-acceptance";
import {
  acceptPortfolioMark,
  equityLastRegularPrintMark,
  equityRegularLiveMark,
  mergePortfolioMarks,
  portfolioLiveValuation,
  portfolioMarkFromPerformance,
  portfolioMarksFromWire,
  portfolioMarkToWire,
  portfolioPendingMarks,
  type PortfolioMark,
} from "@/lib/portfolio/portfolio-live-marks";
import { isUsEquityExchangeEarlyCloseYmd } from "@/lib/market/us-equity-exchange-holidays";

// December 2026 → New York is UTC−5. Mon Dec 14 / Fri Dec 11 / Sat Dec 19.
const sec = (iso: string) => Math.floor(Date.parse(iso) / 1000);
const MON_RTH = new Date("2026-12-14T16:00:00Z"); // 11:00 ET
const MON_PRE = new Date("2026-12-14T13:00:00Z"); // 08:00 ET
const MON_POST = new Date("2026-12-14T22:00:00Z"); // 17:00 ET
const SAT = new Date("2026-12-19T14:00:00Z");
/** Mon Dec 14 wall clock in UTC (`"15:59"` = 10:59 ET). */
const mon = (hhmmUtc: string) => sec(`2026-12-14T${hhmmUtc}:00Z`);

const live = (price: number, d: string, t: number): PortfolioMark => ({
  price,
  kind: "regular_live",
  sessionYmd: d,
  asOfSec: t,
});
const close = (price: number, d: string): PortfolioMark => ({
  price,
  kind: "official_close",
  sessionYmd: d,
  asOfSec: null,
});
const crypto = (price: number, t: number): PortfolioMark => ({
  price,
  kind: "crypto_live",
  sessionYmd: null,
  asOfSec: t,
});
const reference = (price: number): PortfolioMark => ({
  price,
  kind: "reference",
  sessionYmd: null,
  asOfSec: null,
});

function holding(symbol: string, shares: number, price: number, cost: number): PortfolioHolding {
  return {
    id: symbol,
    symbol,
    name: symbol,
    logoUrl: null,
    shares,
    avgPrice: cost / shares,
    costBasis: cost,
    currentValue: shares * price,
    marketPrice: price,
  };
}

describe("acceptPortfolioMark ordering", () => {
  it("reference (EOD fill) never overrides a real mark; real marks replace reference", () => {
    assert.equal(acceptPortfolioMark(live(201, "2026-12-14", mon("15:00")), reference(198)), false);
    assert.equal(acceptPortfolioMark(reference(198), live(201, "2026-12-14", mon("15:00"))), true);
    assert.equal(acceptPortfolioMark(null, reference(198)), true);
    assert.equal(acceptPortfolioMark(reference(198), reference(199)), false, "first reference kept");
  });

  it("out-of-order regular prints keep the newer one", () => {
    const newer = live(202, "2026-12-14", mon("15:30"));
    const older = live(199, "2026-12-14", mon("15:00"));
    assert.equal(acceptPortfolioMark(newer, older), false);
    assert.equal(acceptPortfolioMark(older, newer), true);
  });

  it("equal timestamps keep the accepted mark (no flip-flop between feeds)", () => {
    const a = live(202, "2026-12-14", mon("15:30"));
    assert.equal(acceptPortfolioMark(a, live(202.5, "2026-12-14", mon("15:30"))), false);
    assert.equal(acceptPortfolioMark(crypto(60_000, mon("15:30")), crypto(60_100, mon("15:30"))), false);
    assert.equal(acceptPortfolioMark(close(203, "2026-12-11"), close(204, "2026-12-11")), false, "first close kept");
  });

  it("official close is final for its session", () => {
    assert.equal(acceptPortfolioMark(live(202, "2026-12-14", mon("20:59")), close(203, "2026-12-14")), true);
    assert.equal(acceptPortfolioMark(close(203, "2026-12-14"), live(202, "2026-12-14", mon("20:59"))), false);
  });

  it("a delayed prior-session close never beats today's timed print", () => {
    assert.equal(acceptPortfolioMark(live(202, "2026-12-14", mon("15:00")), close(190, "2026-12-11")), false);
    assert.equal(acceptPortfolioMark(close(190, "2026-12-11"), live(202, "2026-12-14", mon("15:00"))), true);
  });

  it("rejects invalid prices and structurally invalid marks", () => {
    for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.equal(acceptPortfolioMark(null, live(bad, "2026-12-14", mon("15:00"))), false);
    }
    // Untimed regular print, print outside its session window, print dated another session.
    assert.equal(acceptPortfolioMark(null, { price: 1, kind: "regular_live", sessionYmd: "2026-12-14", asOfSec: null }), false);
    assert.equal(acceptPortfolioMark(null, live(1, "2026-12-14", mon("22:00"))), false);
    assert.equal(acceptPortfolioMark(null, live(1, "2026-12-14", sec("2026-12-11T16:00:00Z"))), false);
    // Untagged closes, crypto without a time.
    assert.equal(acceptPortfolioMark(null, { price: 1, kind: "official_close", sessionYmd: null, asOfSec: null }), false);
    assert.equal(acceptPortfolioMark(null, { price: 1, kind: "crypto_live", sessionYmd: null, asOfSec: null }), false);
  });

  it("crypto is strictly monotonic by asOf; asset kinds never cross", () => {
    assert.equal(acceptPortfolioMark(crypto(60_000, mon("15:02")), crypto(59_000, mon("15:01"))), false);
    assert.equal(acceptPortfolioMark(crypto(60_000, mon("15:01")), crypto(59_000, mon("15:02"))), true);
    assert.equal(acceptPortfolioMark(crypto(60_000, mon("15:01")), live(1, "2026-12-14", mon("15:02"))), false);
  });

  it("merge returns the same reference when nothing is accepted", () => {
    const prev = { AAPL: live(202, "2026-12-14", mon("15:30")) };
    assert.equal(mergePortfolioMarks(prev, { AAPL: live(201, "2026-12-14", mon("15:00")) }), prev);
    assert.equal(mergePortfolioMarks(prev, { AAPL: { ...prev.AAPL } }), prev);
    const next = mergePortfolioMarks(prev, { aapl: live(203, "2026-12-14", mon("15:45")), MSFT: null });
    assert.notEqual(next, prev);
    assert.equal(next.AAPL!.price, 203);
    assert.equal(prev.AAPL.price, 202);
  });

  it("mixed batch: each symbol is accepted or rejected on its own", () => {
    const prev = { AAPL: live(202, "2026-12-14", mon("15:30")), BTC: crypto(60_000, mon("15:30")) };
    const next = mergePortfolioMarks(prev, {
      AAPL: live(150, "2026-12-14", mon("15:10")), // late response
      BTC: crypto(61_000, mon("15:31")),
      MSFT: reference(400),
    });
    assert.equal(next.AAPL, prev.AAPL);
    assert.equal(next.BTC!.price, 61_000);
    assert.equal(next.MSFT!.kind, "reference");
  });

  it("wire round-trip drops invalid rows", () => {
    const wire = {
      AAPL: portfolioMarkToWire(live(202, "2026-12-14", mon("15:00"))),
      BAD: { p: 0, k: "regular_live" },
      UNTIMED: { p: 5, k: "regular_live", d: "2026-12-14", t: null },
    };
    const back = portfolioMarksFromWire(wire);
    assert.deepEqual(Object.keys(back), ["AAPL"]);
    assert.deepEqual(back.AAPL, live(202, "2026-12-14", mon("15:00")));
  });
});

describe("equityRegularLiveMark (tip → regular mark)", () => {
  it("accepts an in-session print at its own event time", () => {
    const m = equityRegularLiveMark({ price: 201, quotedAtSec: mon("15:59") }, MON_RTH);
    assert.deepEqual(m, live(201, "2026-12-14", mon("15:59")));
  });

  it("rejects stale, outside-RTH, prior-session, after-close and future prints", () => {
    assert.equal(equityRegularLiveMark({ price: 201, stale: true, quotedAtSec: mon("15:59") }, MON_RTH), null);
    assert.equal(equityRegularLiveMark({ price: 201, quotedAtSec: mon("12:59") }, MON_PRE), null);
    // 09:30:10 ET but the tip still carries last night's after-hours stamp.
    const justOpened = new Date("2026-12-14T14:30:10Z");
    assert.equal(equityRegularLiveMark({ price: 199, quotedAtSec: sec("2026-12-11T23:30:00Z") }, justOpened), null);
    // Pre-market stamp delivered after the bell.
    assert.equal(equityRegularLiveMark({ price: 199, quotedAtSec: mon("14:00") }, justOpened), null);
    assert.equal(equityRegularLiveMark({ price: 201, quotedAtSec: mon("17:00") }, MON_RTH), null);
    assert.equal(equityRegularLiveMark({ price: 0, quotedAtSec: mon("15:59") }, MON_RTH), null);
  });

  it("never promotes a missing or inferred event time to now", () => {
    assert.equal(equityRegularLiveMark({ price: 201, quotedAtSec: null }, MON_RTH), null);
    assert.equal(equityRegularLiveMark({ price: 201 }, MON_RTH), null);
    assert.equal(equityRegularLiveMark({ price: 201, quotedAtSec: 0 }, MON_RTH), null);
    // Upstream had no timestamp, so the feed stamped fetch time.
    assert.equal(
      equityRegularLiveMark({ price: 201, quotedAtSec: mon("16:00"), quotedAtInferred: true }, MON_RTH),
      null,
    );
  });

  it("an untimed late response cannot displace a timed print in the ledger", () => {
    const timed = { AAPL: live(202, "2026-12-14", mon("15:50")) };
    const late = equityRegularLiveMark({ price: 150, quotedAtSec: null }, MON_RTH);
    assert.equal(late, null);
    assert.equal(mergePortfolioMarks(timed, { AAPL: late }), timed);
  });
});

describe("portfolioLiveValuation (mixed equity + crypto + cash)", () => {
  const aapl = holding("AAPL", 10, 210, 2_000);
  const btc = holding("BTC", 0.1, 60_000, 5_000);
  const cashUsd = 3_000;

  it("RTH: complete regular + fresh crypto marks → nav at the latest mark time (not now)", () => {
    const v = portfolioLiveValuation({
      holdings: [aapl, btc],
      cashUsd,
      marks: { AAPL: live(210, "2026-12-14", mon("15:59")), BTC: crypto(60_000, mon("15:58")) },
      now: MON_RTH,
    });
    assert.deepEqual(v, { navUsd: 2_100 + 6_000 + 3_000, tailYmd: "2026-12-14", tailTimeSec: mon("15:59") });
  });

  it("a quiet tape does not slide the valuation to now", () => {
    const v = portfolioLiveValuation({
      holdings: [aapl],
      cashUsd,
      marks: { AAPL: live(210, "2026-12-14", mon("15:20")) },
      now: MON_RTH,
    });
    assert.equal(v?.tailTimeSec, mon("15:20"));
  });

  it("partial / unapplied / reference / stale / mixed-session marks → null (no tail)", () => {
    const now = MON_RTH;
    const good = { AAPL: live(210, "2026-12-14", mon("15:59")), BTC: crypto(60_000, mon("15:58")) };
    assert.equal(portfolioLiveValuation({ holdings: [aapl, btc], cashUsd, marks: { AAPL: good.AAPL }, now }), null);
    assert.equal(
      portfolioLiveValuation({ holdings: [holding("AAPL", 10, 200, 2_000), btc], cashUsd, marks: good, now }),
      null,
    );
    assert.equal(portfolioLiveValuation({ holdings: [aapl], cashUsd, marks: { AAPL: reference(210) }, now }), null);
    assert.equal(
      portfolioLiveValuation({ holdings: [btc], cashUsd, marks: { BTC: crypto(60_000, mon("15:00")) }, now }),
      null,
    );
    // RTH but the equity mark is still yesterday's official close.
    assert.equal(
      portfolioLiveValuation({ holdings: [aapl], cashUsd, marks: { AAPL: close(210, "2026-12-11") }, now }),
      null,
    );
    // Mixed: AAPL printed today, MSFT has only the prior close.
    const msft = holding("MSFT", 1, 400, 300);
    assert.equal(
      portfolioLiveValuation({
        holdings: [aapl, msft],
        cashUsd,
        marks: { AAPL: good.AAPL, MSFT: close(400, "2026-12-11") },
        now,
      }),
      null,
    );
    // Structurally invalid mark (untimed regular print) never qualifies.
    assert.equal(
      portfolioLiveValuation({
        holdings: [aapl],
        cashUsd,
        marks: { AAPL: { price: 210, kind: "regular_live", sessionYmd: "2026-12-14", asOfSec: null } },
        now,
      }),
      null,
    );
  });

  it("pre-market values equities at the last completed session close", () => {
    const v = portfolioLiveValuation({ holdings: [aapl], cashUsd, marks: { AAPL: close(210, "2026-12-11") }, now: MON_PRE });
    assert.deepEqual(v, { navUsd: 5_100, tailYmd: "2026-12-11", tailTimeSec: sec("2026-12-11T21:00:00Z") });
  });

  it("after the close, today's last regular mark (official close pending) sits at its print time", () => {
    const v = portfolioLiveValuation({
      holdings: [aapl],
      cashUsd,
      marks: { AAPL: live(210, "2026-12-14", mon("20:59")) },
      now: MON_POST,
    });
    assert.deepEqual(v, { navUsd: 5_100, tailYmd: "2026-12-14", tailTimeSec: mon("20:59") });
  });

  it("weekend: equities at Friday close, crypto 24/7 at its own time, UTC crypto day", () => {
    const v = portfolioLiveValuation({
      holdings: [aapl, btc],
      cashUsd,
      marks: { AAPL: close(210, "2026-12-18"), BTC: crypto(60_000, sec("2026-12-19T13:59:00Z")) },
      now: SAT,
    });
    assert.deepEqual(v, { navUsd: 11_100, tailYmd: "2026-12-19", tailTimeSec: sec("2026-12-19T13:59:00Z") });
    const eqOnly = portfolioLiveValuation({ holdings: [aapl], cashUsd, marks: { AAPL: close(210, "2026-12-18") }, now: SAT });
    assert.deepEqual(eqOnly, { navUsd: 5_100, tailYmd: "2026-12-18", tailTimeSec: sec("2026-12-18T21:00:00Z") });
  });

  it("custom assets have no market mark → null; cash-only is the ledger balance", () => {
    assert.equal(
      portfolioLiveValuation({ holdings: [holding("CUST:abc", 1, 100, 100)], cashUsd, marks: {}, now: MON_RTH }),
      null,
    );
    assert.equal(portfolioLiveValuation({ holdings: [], cashUsd, marks: {}, now: MON_RTH })?.navUsd, 3_000);
  });
});

describe("portfolioMarkFromPerformance", () => {
  it("equity EOD row with a closed bar date is that session's official close; untagged rows are reference", () => {
    assert.deepEqual(portfolioMarkFromPerformance("AAPL", { price: 210, priceDate: "2026-12-11" }, MON_RTH), {
      price: 210,
      kind: "official_close",
      sessionYmd: "2026-12-11",
      asOfSec: null,
    });
    assert.equal(portfolioMarkFromPerformance("AAPL", { price: 210 }, MON_RTH)?.kind, "reference");
    assert.equal(portfolioMarkFromPerformance("BTC", { price: 60_000, priceDate: "2026-12-11" }, MON_RTH)?.kind, "reference");
    assert.equal(portfolioMarkFromPerformance("AAPL", { price: 0, priceDate: "2026-12-11" }, MON_RTH), null);
    assert.equal(portfolioMarkFromPerformance("AAPL", null, MON_RTH), null);
  });

  it("verifies the close date: a bar for a session that has not closed is not an official close", () => {
    // Partial "today" bar during RTH, and a future-dated row.
    assert.equal(portfolioMarkFromPerformance("AAPL", { price: 210, priceDate: "2026-12-14" }, MON_RTH)?.kind, "reference");
    assert.equal(portfolioMarkFromPerformance("AAPL", { price: 210, priceDate: "2026-12-15" }, MON_POST)?.kind, "reference");
    // After the bell, today's bar is the official close.
    assert.equal(portfolioMarkFromPerformance("AAPL", { price: 210, priceDate: "2026-12-14" }, MON_POST)?.kind, "official_close");
  });

  it("a cached Overview EOD fill never overrides today's regular mark (G1)", () => {
    const today = live(212, "2026-12-14", mon("15:59"));
    const eod = portfolioMarkFromPerformance("AAPL", { price: 205, priceDate: "2026-12-11" }, MON_RTH)!;
    const untagged = portfolioMarkFromPerformance("AAPL", { price: 205 }, MON_RTH)!;
    assert.equal(acceptPortfolioMark(today, eod), false);
    assert.equal(acceptPortfolioMark(today, untagged), false);
    const merged = mergePortfolioMarks({ AAPL: today }, { AAPL: eod });
    assert.equal(merged.AAPL, today);
  });
});

describe("inferred event time survives the shared equity store", () => {
  it("wire + acceptance keep the flag, so the portfolio overlay rejects the print", () => {
    const payload = equityLiveQuotesToPayload(
      {
        AAPL: { price: 201, previousClose: 200, source: "tiingo", stale: false, quotedAtSec: mon("16:00"), quotedAtInferred: true },
        MSFT: { price: 401, previousClose: 400, source: "tiingo", stale: false, quotedAtSec: mon("15:59") },
      },
      mon("16:00"),
    );
    const back = equityLiveQuotesFromPayload(JSON.parse(JSON.stringify(payload)));
    assert.equal(back.AAPL!.quotedAtInferred, true);
    assert.equal(back.MSFT!.quotedAtInferred, undefined);
    const accepted = acceptedFromEquityLiveQuote("AAPL", back.AAPL!);
    assert.equal(accepted?.quotedAtInferred, true);
    assert.equal(equityRegularLiveMark(accepted!, MON_RTH), null);
    assert.deepEqual(equityRegularLiveMark(back.MSFT!, MON_RTH), live(401, "2026-12-14", mon("15:59")));
  });
});


describe("cold post-close gap: verified same-session evidence or explicit last-known", () => {
  const MON_1601 = new Date("2026-12-14T21:01:00Z"); // 16:01 ET, EOD row still Fri Dec 11
  const FRI_CLOSE_ROW = close(100, "2026-12-11");

  it("right after 16:00 the prior close is flagged last-known, not current, and gets no live tail", () => {
    const hs = [holding("AAPL", 10, 100, 900), holding("BTC-USD", 1, 50_000, 40_000)];
    const marks = { AAPL: FRI_CLOSE_ROW, "BTC-USD": crypto(50_000, sec("2026-12-14T21:00:30Z")) };
    const pending = portfolioPendingMarks(hs, marks, MON_1601);
    assert.deepEqual(pending, {
      expectedSessionYmd: "2026-12-14",
      symbols: ["AAPL"],
      asOfYmd: "2026-12-11",
    });
    assert.equal(portfolioLiveValuation({ holdings: hs, cashUsd: 0, marks, now: MON_1601 }), null);
  });

  it("a timestamped last regular print from today's session qualifies; EH, untimed, stale and prior-session prints do not", () => {
    const at1559 = sec("2026-12-14T20:59:58Z");
    const ok = equityLastRegularPrintMark({ price: 101, quotedAtSec: at1559 }, "2026-12-14", MON_1601);
    assert.deepEqual(ok, { price: 101, kind: "regular_live", sessionYmd: "2026-12-14", asOfSec: at1559 });
    const atBell = sec("2026-12-14T21:00:00Z");
    assert.equal(
      equityLastRegularPrintMark({ price: 101, quotedAtSec: atBell }, "2026-12-14", MON_1601)?.asOfSec,
      atBell,
    );
    const eh = sec("2026-12-14T21:00:30Z");
    assert.equal(equityLastRegularPrintMark({ price: 101.5, quotedAtSec: eh }, "2026-12-14", MON_1601), null);
    assert.equal(equityLastRegularPrintMark({ price: 101, quotedAtSec: null }, "2026-12-14", MON_1601), null);
    assert.equal(
      equityLastRegularPrintMark(
        { price: 101, quotedAtSec: at1559, quotedAtInferred: true },
        "2026-12-14",
        MON_1601,
      ),
      null,
    );
    assert.equal(
      equityLastRegularPrintMark({ price: 101, quotedAtSec: at1559, stale: true }, "2026-12-14", MON_1601),
      null,
    );
    const friPrint = sec("2026-12-11T20:59:00Z");
    assert.equal(equityLastRegularPrintMark({ price: 99, quotedAtSec: friPrint }, "2026-12-14", MON_1601), null);
  });

  it("accepted same-session evidence clears pending and drives the valuation at the print time", () => {
    const at1559 = sec("2026-12-14T20:59:58Z");
    const evidence = equityLastRegularPrintMark({ price: 101, quotedAtSec: at1559 }, "2026-12-14", MON_1601)!;
    const ledger = mergePortfolioMarks({ AAPL: FRI_CLOSE_ROW }, { AAPL: evidence });
    assert.equal(ledger.AAPL, evidence);
    const hs = [holding("AAPL", 10, 101, 900)];
    assert.deepEqual(portfolioPendingMarks(hs, ledger, MON_1601).symbols, []);
    const v = portfolioLiveValuation({ holdings: hs, cashUsd: 0, marks: ledger, now: MON_1601 });
    assert.deepEqual(v, { navUsd: 1010, tailYmd: "2026-12-14", tailTimeSec: at1559 });
  });

  it("arrival of the official close replaces the last-regular evidence and is then final", () => {
    const at1559 = sec("2026-12-14T20:59:58Z");
    const evidence = live(101, "2026-12-14", at1559);
    const official = close(101.2, "2026-12-14");
    assert.equal(acceptPortfolioMark(evidence, official), true);
    assert.equal(acceptPortfolioMark(official, live(101.4, "2026-12-14", at1559 + 1)), false);
    assert.equal(acceptPortfolioMark(official, FRI_CLOSE_ROW), false);
  });

  it("automatic recovery: pending → official close clears without another tick", () => {
    const at1700 = new Date("2026-12-14T22:00:00Z");
    const before = [holding("AAPL", 10, 100, 900)];
    assert.deepEqual(portfolioPendingMarks(before, { AAPL: FRI_CLOSE_ROW }, at1700).symbols, ["AAPL"]);
    const recovered = mergePortfolioMarks({ AAPL: FRI_CLOSE_ROW }, { AAPL: close(101.2, "2026-12-14") });
    const after = [holding("AAPL", 10, 101.2, 900)];
    assert.deepEqual(portfolioPendingMarks(after, recovered, at1700).symbols, []);
    assert.equal(
      portfolioLiveValuation({ holdings: after, cashUsd: 0, marks: recovered, now: at1700 })?.navUsd,
      1012,
    );
    assert.equal(mergePortfolioMarks(recovered, { AAPL: close(101.2, "2026-12-14") }), recovered, "no-op merge");
  });

  it("early close (Fri Nov 27 2026, 13:00 ET): window ends at 13:00 and 13:05 is post-close", () => {
    assert.equal(isUsEquityExchangeEarlyCloseYmd("2026-11-27"), true);
    const at1305 = new Date("2026-11-27T18:05:00Z");
    const hs = [holding("AAPL", 10, 100, 900)];
    const wedClose = close(100, "2026-11-25");
    assert.deepEqual(portfolioPendingMarks(hs, { AAPL: wedClose }, at1305), {
      expectedSessionYmd: "2026-11-27",
      symbols: ["AAPL"],
      asOfYmd: "2026-11-25",
    });
    const at1259 = sec("2026-11-27T17:59:30Z");
    assert.ok(equityLastRegularPrintMark({ price: 102, quotedAtSec: at1259 }, "2026-11-27", at1305));
    const at1302 = sec("2026-11-27T18:02:00Z");
    assert.equal(equityLastRegularPrintMark({ price: 102, quotedAtSec: at1302 }, "2026-11-27", at1305), null);
  });

  it("Friday evening and the weekend expect Friday's session; Friday's close is current, Thursday's is pending", () => {
    const friEve = new Date("2026-12-19T00:30:00Z"); // Fri Dec 18 19:30 ET
    const hs = [holding("AAPL", 10, 100, 900)];
    for (const now of [friEve, SAT]) {
      assert.equal(portfolioPendingMarks(hs, { AAPL: close(100, "2026-12-18") }, now).symbols.length, 0);
      const p = portfolioPendingMarks(hs, { AAPL: close(99, "2026-12-17") }, now);
      assert.equal(p.expectedSessionYmd, "2026-12-18");
      assert.deepEqual(p.symbols, ["AAPL"]);
    }
  });

  it("pending ignores closed positions, crypto, custom assets and symbols with no mark; reference fills are flagged with no date", () => {
    const hs = [
      holding("AAPL", 0, 100, 0),
      holding("BTC-USD", 1, 50_000, 40_000),
      holding("MSFT", 1, 400, 300),
      holding("NVDA", 1, 500, 300),
    ];
    const p = portfolioPendingMarks(
      hs,
      { AAPL: close(100, "2026-12-11"), NVDA: reference(500) },
      MON_1601,
    );
    assert.deepEqual(p.symbols, ["NVDA"]);
    assert.equal(p.asOfYmd, null);
  });

  it("pre-market Monday expects Friday's session: Friday's close is current", () => {
    const hs = [holding("AAPL", 10, 100, 900)];
    assert.deepEqual(portfolioPendingMarks(hs, { AAPL: close(100, "2026-12-11") }, MON_PRE).symbols, []);
    assert.deepEqual(portfolioPendingMarks(hs, { AAPL: close(100, "2026-12-11") }, MON_RTH).symbols, ["AAPL"]);
  });
});
