/**
 * Provider-based Preview generation on synthetic EODHD-shaped inputs (no network).
 *   npx tsx --test lib/finsepa-rating/provider-generate.test.ts
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { isCalendarMonthEnd } from "./monthly-ingest";
import {
  fiscalYtd,
  generateProviderRecord,
  parseFundamentals,
  trailing,
  type GenerateInputs,
  type PriceBar,
} from "./provider-generate";
import { addDaysYmd, isUsEquitySession } from "./sessions";

const TODAY = "2024-12-31";

function sessions(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDaysYmd(d, 1)) if (isUsEquitySession(d)) out.push(d);
  return out;
}

const QUARTER_ENDS = (() => {
  const out: string[] = [];
  for (let y = 2018; y <= 2024; y++) for (const md of ["03-31", "06-30", "09-30", "12-31"]) out.push(`${y}-${md}`);
  return out.filter((d) => d <= "2024-09-30");
})();

/** EODHD fundamentals shape: quarterly + yearly statements, filing 40 days after period end. */
function fundamentalsRoot(opts: { currency?: string; filingLag?: (period: string) => string | null; reportDate?: (period: string) => string | null } = {}) {
  const lag = opts.filingLag ?? ((p: string) => addDaysYmd(p, 40));
  const q = (i: number) => ({ revenue: 100 + 5 * i, ni: 10 + i, op: 15 + i, fcf: 12 + i });
  const isQ: Record<string, object> = {};
  const bsQ: Record<string, object> = {};
  const cfQ: Record<string, object> = {};
  const eh: Record<string, object> = {};
  QUARTER_ENDS.forEach((p, i) => {
    const v = q(i);
    const filing = lag(p);
    isQ[p] = { date: p, filing_date: filing, currency_symbol: opts.currency ?? "USD", totalRevenue: v.revenue, netIncome: v.ni, operatingIncome: v.op };
    bsQ[p] = {
      date: p,
      filing_date: filing,
      totalAssets: 1000 + 10 * i,
      totalCurrentAssets: 300,
      totalCurrentLiabilities: 200,
      totalStockholderEquity: 500 + 5 * i,
      cash: 100,
      commonStockSharesOutstanding: 10,
    };
    cfQ[p] = { date: p, filing_date: filing, freeCashFlow: v.fcf };
    const rd = opts.reportDate?.(p);
    if (rd) eh[p] = { reportDate: rd };
  });
  const isY: Record<string, object> = {};
  const bsY: Record<string, object> = {};
  const cfY: Record<string, object> = {};
  for (const p of QUARTER_ENDS.filter((d) => d.endsWith("12-31"))) {
    const idx = QUARTER_ENDS.indexOf(p);
    const sum = (k: "revenue" | "ni" | "op" | "fcf") => [0, 1, 2, 3].reduce((s, j) => s + q(idx - j)[k], 0);
    if (idx < 3) continue;
    isY[p] = { date: p, filing_date: lag(p), currency_symbol: opts.currency ?? "USD", totalRevenue: sum("revenue"), netIncome: sum("ni"), operatingIncome: sum("op") };
    bsY[p] = bsQ[p]!;
    cfY[p] = { date: p, filing_date: lag(p), freeCashFlow: sum("fcf") };
  }
  return {
    General: { Code: "TST", Name: "Test Co", Sector: "Technology", Type: "Common Stock", Exchange: "NYSE", CurrencyCode: "USD" },
    Highlights: { MarketCapitalization: 10 * 120 },
    Earnings: { History: eh },
    Financials: {
      Income_Statement: { quarterly: isQ, yearly: isY },
      Balance_Sheet: { quarterly: bsQ, yearly: bsY },
      Cash_Flow: { quarterly: cfQ, yearly: cfY },
    },
  };
}

function bars(to = TODAY): PriceBar[] {
  return sessions("2018-01-02", to).map((date, i) => {
    const c = 60 + i * 0.05 + 5 * Math.sin(i / 15);
    return { date, close: c, adjusted: c };
  });
}

function inputs(over: Partial<GenerateInputs> = {}): GenerateInputs {
  const b = over.bars ?? bars();
  return {
    ticker: "TST",
    fundamentals: parseFundamentals(fundamentalsRoot(), TODAY)!,
    bars: b,
    splits: [],
    fx: [],
    spx: b.map((x) => ({ date: x.date, close: 4000 + x.close })),
    ...over,
  };
}

test("verified dates: filing date on/before period end falls back to the earnings report date, else dropped", () => {
  const bad = parseFundamentals(
    fundamentalsRoot({
      filingLag: (p) => (p === "2023-06-30" ? p : addDaysYmd(p, 40)),
      reportDate: (p) => (p === "2023-06-30" ? "2023-08-02" : null),
    }),
    TODAY,
  )!;
  const q = bad.quarterly.find((r) => r.period === "2023-06-30")!;
  assert.equal(q.available, "2023-08-02");
  assert.equal(q.dateSource, "report_date");

  const none = parseFundamentals(fundamentalsRoot({ filingLag: (p) => (p === "2023-06-30" ? null : addDaysYmd(p, 40)) }), TODAY)!;
  assert.equal(none.quarterly.some((r) => r.period === "2023-06-30"), false);
  assert.equal(none.dropped.noVerifiedDate, 1);

  const future = parseFundamentals(fundamentalsRoot(), "2024-10-15")!;
  assert.equal(future.quarterly.some((r) => r.period === "2024-09-30"), false, "filing after 'today' is not yet available");
  assert.equal(future.dropped.futureDate, 1);
});

test("annual reports inherit the matching quarterly verified date", () => {
  const f = parseFundamentals(fundamentalsRoot(), TODAY)!;
  const a = f.annual.find((r) => r.period === "2023-12-31")!;
  assert.equal(a.available, addDaysYmd("2023-12-31", 40));
  assert.deepEqual(f.fiscalYearEnds.at(-1), "2023-12-31");
});

test("trailing sums and fiscal year-to-date", () => {
  const f = parseFundamentals(fundamentalsRoot(), TODAY)!;
  const end = f.quarterly.findIndex((r) => r.period === "2024-06-30");
  const sum = (i0: number, i1: number) => f.quarterly.slice(i0, i1 + 1).reduce((s, r) => s + r.revenue!, 0);
  assert.equal(trailing(f.quarterly, end, "revenue"), sum(end - 3, end));
  assert.equal(fiscalYtd(f.quarterly, end, "revenue", f.fiscalYearEnds), sum(end - 1, end), "Q1+Q2 of fiscal 2024");
  const gap = f.quarterly.filter((r) => r.period !== "2024-03-31");
  assert.equal(fiscalYtd(gap, gap.findIndex((r) => r.period === "2024-06-30"), "revenue", f.fiscalYearEnds), null, "missing quarter → null");
});

test("rows exist only on last trading days of the month; filings strictly before the row date", () => {
  const out = generateProviderRecord(inputs());
  assert.ok(!("error" in out));
  for (const row of out.record.months) {
    assert.ok(isCalendarMonthEnd(String(row[0])), `${row[0]} is a month-end session`);
    if (row[4] != null) assert.ok(String(row[4]) < String(row[0]));
    if (row[5] != null) assert.ok(String(row[5]) < String(row[0]));
    assert.equal(row[1], null, "no simulated Opportunity flag");
  }
  assert.deepEqual(out.record.base, []);
});

test("no lookahead: rows up to a month-end are identical when later filings and prices are removed", () => {
  const full = generateProviderRecord(inputs());
  const cut = "2023-05-31";
  const root = fundamentalsRoot();
  const truncated = parseFundamentals(root, cut)!;
  const past = generateProviderRecord(inputs({ fundamentals: truncated, bars: bars(cut) }));
  assert.ok(!("error" in full) && !("error" in past));
  const rowsFull = full.record.months.filter((r) => String(r[0]) <= cut);
  assert.ok(rowsFull.length > 20);
  assert.deepEqual(past.record.months, rowsFull);
});

test("FX: foreign-currency statements are converted to USD before price ratios; margins unchanged", () => {
  const usd = generateProviderRecord(inputs());
  const eurFund = parseFundamentals(fundamentalsRoot({ currency: "EUR" }), TODAY)!;
  assert.equal(eurFund.reportCurrency, "EUR");
  const b = bars();
  const missing = generateProviderRecord(inputs({ fundamentals: eurFund }));
  assert.deepEqual(missing, { error: "fx_missing_EUR" });
  const eur = generateProviderRecord(inputs({ fundamentals: eurFund, fx: b.map((x) => ({ date: x.date, close: 2 })) }));
  assert.ok(!("error" in usd) && !("error" in eur));
  assert.ok(eur.notes.includes("fx_EUR_to_USD"));
  const u = usd.record.months.at(-1)!;
  const e = eur.record.months.at(-1)!;
  assert.equal(e[12], u[12], "net margin is currency-free");
  for (const c of [23, 24, 25]) assert.ok(Math.abs((e[c] as number) - (u[c] as number) / 2) < 0.002, `col ${c} halves at 2 USD/EUR`);
  assert.ok(Math.abs((e[26] as number) - (u[26] as number) * 2) < 0.002, "FCF yield doubles");
});

test("share-basis mismatch withholds valuation instead of guessing", () => {
  const f = parseFundamentals(fundamentalsRoot(), TODAY)!;
  const out = generateProviderRecord(inputs({ fundamentals: { ...f, marketCap: 10 * 120 * 4 } }));
  assert.ok(!("error" in out));
  assert.ok(out.notes.includes("valuation_withheld_share_basis_mismatch"));
  const last = out.record.months.at(-1)!;
  for (const c of [10, 23, 24, 25, 26]) assert.equal(last[c], null);
});

test("unknown or mixed currencies are errors, never assumed USD", () => {
  const root = fundamentalsRoot();
  const noCode = parseFundamentals({ ...root, General: { ...root.General, CurrencyCode: undefined } }, TODAY)!;
  assert.equal(noCode.priceCurrency, null);
  assert.deepEqual(generateProviderRecord(inputs({ fundamentals: noCode })), { error: "price_currency_unknown" });
  const noReport = parseFundamentals(fundamentalsRoot({ currency: "" }), TODAY)!;
  assert.deepEqual(generateProviderRecord(inputs({ fundamentals: noReport })), { error: "report_currency_unknown" });
  const f = parseFundamentals(root, TODAY)!;
  assert.deepEqual(generateProviderRecord(inputs({ fundamentals: { ...f, reportCurrencies: ["USD", "EUR"] } })), { error: "report_currency_mixed" });
});

test("stale reports are not reused indefinitely", () => {
  const f = parseFundamentals(fundamentalsRoot(), TODAY)!;
  const cut = (p: string) => ({ ...f, quarterly: f.quarterly.filter((r) => r.period <= p), annual: f.annual.filter((r) => r.period <= p) });
  const out = generateProviderRecord(inputs({ fundamentals: cut("2023-06-30") }));
  assert.ok(!("error" in out));
  const last = String(out.record.months.at(-1)![0]);
  assert.ok(last <= addDaysYmd("2023-06-30", 92 + 120) && last >= "2023-10-31", `last row ${last}`);
  assert.ok(out.notes.some((n) => n.startsWith("stale_report_months_")));
  assert.deepEqual(generateProviderRecord(inputs({ fundamentals: cut("2019-12-31"), fromMonth: "2022-01-01" })), { error: "stale_reports_only" });
});

test("stale FX withholds valuation for the affected months", () => {
  const eurFund = parseFundamentals(fundamentalsRoot({ currency: "EUR" }), TODAY)!;
  const fx = bars().filter((x) => x.date <= "2024-06-28").map((x) => ({ date: x.date, close: 2 }));
  const out = generateProviderRecord(inputs({ fundamentals: eurFund, fx }));
  assert.ok(!("error" in out));
  assert.ok(out.notes.some((n) => n.startsWith("stale_fx_months_")));
  const last = out.record.months.at(-1)!;
  for (const c of [10, 23, 24, 25, 26]) assert.equal(last[c], null);
  assert.equal(typeof last[12], "number", "currency-free metrics remain");
});

test("unexplained share-count jumps withhold valuation; splits explain them", () => {
  const f = parseFundamentals(fundamentalsRoot(), TODAY)!;
  const jumped = { ...f, marketCap: 10 * 120 * 4, quarterly: f.quarterly.map((r) => (r.period === "2024-09-30" ? { ...r, shares: 40 } : r)) };
  const out = generateProviderRecord(inputs({ fundamentals: jumped }));
  assert.ok(!("error" in out));
  assert.ok(out.notes.some((n) => n.startsWith("share_jump_months_")));
  assert.equal(out.record.months.at(-1)![23], null);
  const split = generateProviderRecord(inputs({ fundamentals: jumped, splits: [{ date: "2024-08-01", factor: 4 }] }));
  assert.ok(!("error" in split));
  assert.ok(!split.notes.some((n) => n.startsWith("share_jump_months_")));
  assert.equal(typeof split.record.months.at(-1)![23], "number");
});

test("no independent market cap: valuation withheld", () => {
  const f = parseFundamentals(fundamentalsRoot(), TODAY)!;
  const out = generateProviderRecord(inputs({ fundamentals: { ...f, marketCap: null } }));
  assert.ok(!("error" in out));
  assert.ok(out.notes.includes("valuation_withheld_no_market_cap"));
  for (const row of out.record.months) assert.equal(row[10], null);
});

test("rejects non-USD price listings and short histories", () => {
  const f = parseFundamentals(fundamentalsRoot(), TODAY)!;
  assert.deepEqual(generateProviderRecord(inputs({ fundamentals: { ...f, priceCurrency: "EUR" } })), { error: "price_currency_EUR" });
  assert.deepEqual(generateProviderRecord(inputs({ bars: bars().slice(0, 100) })), { error: "insufficient_price_history" });
});
