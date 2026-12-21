import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { ChartingSeriesPoint } from "@/lib/market/charting-series-types";
import { quartersAreContiguous, rollupChartingPointsToTtm, ttmYoyFromQuarterly } from "@/lib/market/charting-ttm-rollup";
import { overlayReportedEarningsOnChartingPoints } from "@/lib/market/earnings-reported-actuals-overlay";
import {
  buildChartingPointsFromFundamentalsRoot,
  buildTtmChartingPointFromFundamentalsRoot,
} from "@/lib/market/eodhd-charting-series";
import { fetchEodhdKeyStatsDividends } from "@/lib/market/eodhd-key-stats-dividends";
import { fetchEodhdKeyStatsAssetsLiabilities } from "@/lib/market/eodhd-key-stats-assets-liabilities";
import { currentQuarterlyGrowthFromRoot, fetchEodhdKeyStatsGrowth } from "@/lib/market/eodhd-key-stats-growth";
import { fetchEodhdKeyStatsReturns } from "@/lib/market/eodhd-key-stats-returns";
import { fetchEodhdKeyStatsRevenueProfit, validatedStatementTtmEps } from "@/lib/market/eodhd-key-stats-revenue-profit";
import { formatPercentMetric, formatPercentPoints, formatRatioAsPercent } from "@/lib/market/key-stats-basic-format";
import { buildSlowKeyIndicators } from "@/lib/market/stock-key-indicators-build";
import { buildIncomeStatementTableModel } from "@/lib/market/stock-financials-income-table";
import { ttmGrowthVsPriorYear, yieldOrRatioToDisplayPercent } from "@/lib/market/stock-financials-ttm";

/** NVDA quarterly revenue / net income (USD) as reported in EODHD statements (FY ends late January). */
const NVDA_QUARTERS: [string, number, number][] = [
  ["2024-10-31", 35_082e6, 19_309e6],
  ["2025-01-31", 39_331e6, 22_091e6],
  ["2025-04-30", 44_062e6, 18_775e6],
  ["2025-07-31", 46_743e6, 26_422e6],
  ["2025-10-31", 57_006e6, 31_910e6],
  ["2026-01-31", 68_127e6, 42_960e6],
  ["2026-04-30", 81_615e6, 58_321e6],
  ["2026-07-31", 96_221e6, 59_688e6],
  ["2026-10-31", 115_844e6, 65_287e6],
];

function nvdaLikeRoot(opts: { dropQuarter?: string } = {}): Record<string, unknown> {
  const quarterly: Record<string, unknown> = {};
  for (const [d, rev, ni] of NVDA_QUARTERS) {
    if (d === opts.dropQuarter) continue;
    quarterly[d] = { date: d, totalRevenue: rev, netIncome: ni, grossProfit: rev * 0.75, operatingIncome: rev * 0.66 };
  }
  return {
    General: { Type: "Common Stock", FiscalYearEnd: "January", CurrencyCode: "USD" },
    Highlights: {
      MostRecentQuarter: "2026-10-31",
      QuarterlyRevenueGrowthYOY: 1.032,
      QuarterlyEarningsGrowthYOY: 1.077,
      ReturnOnEquityTTM: 1.1736,
      DilutedEpsTTM: 9.54,
    },
    Financials: {
      Income_Statement: {
        quarterly,
        yearly: {
          "2025-01-31": { date: "2025-01-31", totalRevenue: 130_497e6, netIncome: 72_880e6 },
          "2026-01-31": { date: "2026-01-31", totalRevenue: 215_938e6, netIncome: 120_067e6 },
        },
      },
      Balance_Sheet: {
        yearly: { "2026-01-31": { date: "2026-01-31", totalAssets: 206_803e6, totalStockholderEquity: 157_293e6 } },
        quarterly: {
          "2026-10-31": {
            date: "2026-10-31",
            totalAssets: 372_188e6,
            totalStockholderEquity: 266_666e6,
            shortLongTermDebtTotal: 38_148e6,
          },
        },
      },
    },
  };
}

function rows(r: { rows: { label: string; value: string }[] } | null): Record<string, string> {
  return Object.fromEntries((r?.rows ?? []).map((x) => [x.label, x.value]));
}

function q(periodEnd: string, revenue: number | null): ChartingSeriesPoint {
  return { periodEnd, revenue, netIncome: revenue } as unknown as ChartingSeriesPoint;
}

describe("percent units (decimal ratios ≥ 1)", () => {
  it("formats ratios above 100% without shrinking them", () => {
    assert.equal(formatRatioAsPercent(1.032137), "103.21%");
    assert.equal(formatRatioAsPercent(-0.0017), "-0.17%");
    // Small percent-points axis ticks (0.5%, 1.0%) must not be multiplied by 100.
    assert.equal(formatPercentPoints(0.5), "0.50%");
    assert.equal(formatPercentPoints(1), "1.00%");
    // The unit-guessing formatter is the old defect — documented, kept only for unknown-unit sources.
    assert.equal(formatPercentMetric(1.032), "1.03%");
    assert.ok(Math.abs(yieldOrRatioToDisplayPercent(1.1736)! - 117.36) < 1e-9);
  });
});

describe("official NVDA press-release controls (Q3 FY27 & FY26)", () => {
  it("matches Q3 FY27 103.2137% YoY, FY26 65.47% YoY, and TTM 93.33% YoY", () => {
    const root = nvdaLikeRoot();
    const quarterly = buildChartingPointsFromFundamentalsRoot(root, "quarterly");
    const q3Fy27 = quarterly.find((p) => p.periodEnd === "2026-10-31")!;
    assert.equal((q3Fy27.revenueYoy! * 100).toFixed(4), "103.2137");

    const annual = buildChartingPointsFromFundamentalsRoot(root, "annual");
    const fy26 = annual.find((p) => p.periodEnd === "2026-01-31")!;
    assert.equal((fy26.revenueYoy! * 100).toFixed(2), "65.47");

    // Official TTM control: (9M FY27 293,681 + Q4 FY26 68,127) / (9M FY26 147,811 + Q4 FY25 39,331) - 1 = 93.33%
    const ttm = buildTtmChartingPointFromFundamentalsRoot(root)!;
    assert.equal((ttm.revenueYoy! * 100).toFixed(2), "93.33");
  });

  it("never falls back to 5Y provider keys under 3Y growth labels", async () => {
    const root = nvdaLikeRoot();
    (root.Highlights as Record<string, unknown>).RevenueGrowth5Y = 0.55;
    (root.Highlights as Record<string, unknown>).FiveYearAnnualRevenueGrowthRate = 0.55;
    (root.Highlights as Record<string, unknown>).EPSGrowth5Y = 0.66;
    (root.Highlights as Record<string, unknown>).FiveYearAnnualEPSGrowthRate = 0.66;
    const growth = rows(await fetchEodhdKeyStatsGrowth("NVDA", root, null));
    assert.notEqual(growth["Revenue (3Y)"], "55.00%");
    assert.notEqual(growth["EPS (3Y)"], "66.00%");
  });
});

describe("Key Stats on NVDA-shaped data", () => {
  it("shows growth and ROE above 100% at full magnitude", async () => {
    const root = nvdaLikeRoot();
    const growth = rows(await fetchEodhdKeyStatsGrowth("NVDA", root, null));
    // Precise statement YoY (115,844 / 57,006 − 1) beats Highlights' rounded 1.032.
    assert.equal(growth["Quarterly Revenue (YoY)"], "103.21%");
    const returns = rows(await fetchEodhdKeyStatsReturns("NVDA", root));
    assert.equal(returns["Return on Equity (ROE)"], "117.36%");
  });

  it("Revenue & Profit is TTM (four quarters), not the last fiscal year", async () => {
    const r = rows(await fetchEodhdKeyStatsRevenueProfit("NVDA", nvdaLikeRoot()));
    assert.equal(r.Revenue, "$361.81B");
    assert.equal(r["Net Income"], "$226.26B");
    assert.equal(r.EPS, "$9.54");
  });

  it("balance sheet uses the most recent quarter, debt/equity uses total debt", async () => {
    const r = rows(await fetchEodhdKeyStatsAssetsLiabilities("NVDA", nvdaLikeRoot()));
    assert.equal(r["Total Assets"], "$372.19B");
    assert.equal(r["Share Holder Equity"], "$266.67B");
    assert.equal(r["Debt/Equity"], "14.31%");
  });
});

describe("dividend payout", () => {
  it("uses SplitsDividends.PayoutRatio, else TTM dividends ÷ TTM net income (not the last FY)", async () => {
    const base = nvdaLikeRoot();
    const fin = base.Financials as Record<string, unknown>;
    const cfQuarterly: Record<string, unknown> = {};
    for (const [d, div] of [["2026-01-31", 242e6], ["2026-04-30", 243e6], ["2026-07-31", 6_047e6], ["2026-10-31", 6_026e6]] as const) {
      cfQuarterly[d] = { date: d, dividendsPaid: -div };
    }
    const withCf = {
      ...base,
      Financials: {
        ...fin,
        Cash_Flow: { quarterly: cfQuarterly, yearly: { "2026-01-31": { date: "2026-01-31", dividendsPaid: -974e6 } } },
      },
    };
    const provider = rows(await fetchEodhdKeyStatsDividends("NVDA", { ...withCf, SplitsDividends: { PayoutRatio: 0.0906 } }));
    assert.equal(provider.Payout, "9.06%");
    const derived = rows(await fetchEodhdKeyStatsDividends("NVDA", withCf));
    const ttmNi = 42_960e6 + 58_321e6 + 59_688e6 + 65_287e6;
    assert.equal(derived.Payout, formatRatioAsPercent((242e6 + 243e6 + 6_047e6 + 6_026e6) / ttmNi));
  });
});

describe("TTM growth", () => {
  it("TTM point carries TTM vs prior TTM (NVDA +93.33%)", () => {
    const ttm = buildTtmChartingPointFromFundamentalsRoot(nvdaLikeRoot());
    assert.ok(ttm);
    assert.equal(ttm.periodEnd, "2026-10-31");
    assert.ok(Math.abs(ttm.revenue! - 361_807e6) < 1);
    assert.ok(Math.abs(ttm.revenueYoy! - (361_807 / 187_142 - 1)) < 1e-9);
  });

  it("Financials TTM column shows TTM vs prior TTM, not TTM vs overlapping FY", () => {
    const root = nvdaLikeRoot();
    const annual = buildChartingPointsFromFundamentalsRoot(root, "annual");
    const ttm = buildTtmChartingPointFromFundamentalsRoot(root);
    const model = buildIncomeStatementTableModel(annual, ttm, "annual");
    const growth = model!.rows.find((r) => r.id === "revenue_growth")!.values;
    assert.equal(growth.at(-1)!.toFixed(2), "93.33");
    assert.equal(growth.at(-2)!.toFixed(2), "65.47");
  });

  it("TTM ending on the fiscal year end reuses the FY growth (AAPL case was 0.00%)", () => {
    const fy = { periodEnd: "2026-09-30", revenue: 478.834, revenueYoy: 0.1506 } as ChartingSeriesPoint;
    const ttm = { periodEnd: "2026-09-30", revenue: 478.834, revenueYoy: null } as ChartingSeriesPoint;
    const v = ttmGrowthVsPriorYear(ttm, fy, (p) => p.revenue, ttm.revenueYoy, {
      kind: "flow",
      annualYoyDecimal: (p) => p.revenueYoy,
    });
    assert.ok(Math.abs(v! - 15.06) < 1e-9);
  });

  it("never compares a flow TTM to an overlapping fiscal year", () => {
    const fy = { periodEnd: "2026-06-30", revenue: 331.839 } as ChartingSeriesPoint;
    const ttm = { periodEnd: "2026-09-30", revenue: 346.445 } as ChartingSeriesPoint;
    assert.equal(ttmGrowthVsPriorYear(ttm, fy, (p) => p.revenue, null, { kind: "flow" }), null);
    assert.ok(ttmGrowthVsPriorYear(ttm, fy, (p) => p.revenue, null, { kind: "stock" })! > 4);
  });

  it("rollup refuses partial or non-contiguous quarters for headline totals", () => {
    const gap = [q("2025-12-31", 1), q("2026-03-31", 1), q("2026-09-30", 1), q("2026-12-31", 1)];
    assert.equal(quartersAreContiguous(gap), false);
    assert.equal(rollupChartingPointsToTtm(gap)?.revenue ?? null, null);
    const missing = [q("2025-12-31", 1), q("2026-03-31", null), q("2026-06-30", 1), q("2026-09-30", 1)];
    assert.equal(rollupChartingPointsToTtm(missing)?.revenue ?? null, null);
    const ok = [q("2025-12-27", 1), q("2026-03-28", 2), q("2026-06-27", 3), q("2026-09-26", 4)];
    assert.equal(quartersAreContiguous(ok), true);
    assert.equal(rollupChartingPointsToTtm(ok)?.revenue, 10);
  });

  it("prior-TTM YoY needs eight contiguous quarters", () => {
    const eight = ["2024-12-31", "2025-03-31", "2025-06-30", "2025-09-30", "2025-12-31", "2026-03-31", "2026-06-30", "2026-09-30"].map(
      (d, i) => q(d, i < 4 ? 10 : 12),
    );
    assert.ok(Math.abs(ttmYoyFromQuarterly(eight, "2026-09-30").revenueYoy! - 0.2) < 1e-12);
    assert.deepEqual(ttmYoyFromQuarterly(eight.slice(1), "2026-09-30"), {});
  });
});

describe("period alignment", () => {
  it("quarterly YoY matches the same fiscal quarter by date even with a missing quarter", () => {
    const pts = buildChartingPointsFromFundamentalsRoot(nvdaLikeRoot({ dropQuarter: "2025-07-31" }), "quarterly");
    const byEnd = new Map(pts.map((p) => [p.periodEnd, p]));
    // Index lag would compare 2026-10-31 with 2025-07-31's neighbour; date lag keeps 2025-10-31.
    assert.ok(Math.abs(byEnd.get("2026-10-31")!.revenueYoy! - (115_844 / 57_006 - 1)) < 1e-9);
    assert.equal(byEnd.get("2026-07-31")!.revenueYoy, null);
  });

  it("quarterly Financials growth rows are YoY, never QoQ", () => {
    const pts = buildChartingPointsFromFundamentalsRoot(nvdaLikeRoot(), "quarterly");
    const model = buildIncomeStatementTableModel(pts, null, "quarterly");
    const ni = model!.rows.find((r) => r.id === "net_income_growth")!.values;
    assert.equal(ni.at(-1)!.toFixed(2), ((65_287 / 31_910 - 1) * 100).toFixed(2));
    assert.equal(ni[0], null);
  });

  it("earnings overlay merges into a statement quarter keyed a few days apart (52/53-week)", () => {
    const pts = [{ periodEnd: "2026-09-27", revenue: 100, eps: null as number | null }];
    const actuals = new Map([
      ["2026-09-30", { fiscalPeriodEndYmd: "2026-09-30", reportDateYmd: "2026-10-30", revenueUsd: null, eps: 1.1 }],
    ]);
    const out = overlayReportedEarningsOnChartingPoints(pts, actuals, "quarterly", () => {}, (p) => p);
    assert.equal(out.length, 1);
    assert.equal(out[0]!.eps, 1.1);
  });

  it("earnings overlay never replaces statement GAAP EPS with (possibly adjusted) epsActual", () => {
    // NVDA Q4 FY26: GAAP diluted 1.76 (statement) vs Earnings.History epsActual 1.62.
    const pts = [
      { periodEnd: "2026-01-31", revenue: 68_127e6, eps: 1.76 as number | null },
    ];
    const actuals = new Map([
      ["2026-01-31", { fiscalPeriodEndYmd: "2026-01-31", reportDateYmd: "2026-02-25", revenueUsd: null, eps: 1.62 }],
      ["2026-04-30", { fiscalPeriodEndYmd: "2026-04-30", reportDateYmd: "2026-05-20", revenueUsd: null, eps: 1.87 }],
    ]);
    const out = overlayReportedEarningsOnChartingPoints(pts, actuals, "quarterly", () => {}, (p) => p);
    assert.equal(out.find((p) => p.periodEnd === "2026-01-31")!.eps, 1.76);
    assert.equal(out.find((p) => p.periodEnd === "2026-04-30")!.eps, 1.87);
  });
});

describe("Revenue/Profit card EPS (statement TTM vs vendor)", () => {
  // Official NVDA control: 9M FY27 diluted 7.55 + Q4 FY26 1.76 = 9.31; vendor Highlights.DilutedEpsTTM 9.54.
  const SHARES: Record<string, number> = {
    "2025-10-31": 24_483e6,
    "2026-01-31": 24_432e6,
    "2026-04-30": 24_391e6,
    "2026-07-31": 24_285e6,
    "2026-10-31": 24_186e6,
  };
  const epsRoot = (extra: { split?: string; preferredGap?: boolean } = {}) => {
    const root = nvdaLikeRoot();
    const fin = root.Financials as Record<string, Record<string, Record<string, Record<string, unknown>>>>;
    const bsQ: Record<string, unknown> = {};
    for (const [d, sh] of Object.entries(SHARES)) {
      bsQ[d] = { ...(fin.Balance_Sheet.quarterly[d] ?? {}), date: d, commonStockSharesOutstanding: sh };
    }
    fin.Balance_Sheet.quarterly = bsQ as never;
    if (extra.preferredGap) {
      const row = fin.Income_Statement.quarterly["2026-01-31"]!;
      row.netIncomeApplicableToCommonShares = (row.netIncome as number) * 0.97;
    }
    if (extra.split) root.SplitsDividends = { LastSplitDate: extra.split, LastSplitFactor: "10:1" };
    else root.SplitsDividends = { LastSplitDate: "2024-06-10", LastSplitFactor: "10:1" };
    return root;
  };

  it("uses validated statement TTM EPS (NVDA $9.31, not vendor $9.54)", async () => {
    const root = epsRoot();
    const ttm = buildTtmChartingPointFromFundamentalsRoot(root);
    const expected = 42_960 / 24_432 + 58_321 / 24_391 + 59_688 / 24_285 + 65_287 / 24_186;
    assert.ok(Math.abs(validatedStatementTtmEps(root, ttm)! - expected) < 1e-9);
    assert.equal(rows(await fetchEodhdKeyStatsRevenueProfit("NVDA", root)).EPS, "$9.31");
  });

  it("falls back to vendor EPS when a split falls inside or after the TTM window", async () => {
    assert.equal(rows(await fetchEodhdKeyStatsRevenueProfit("NVDA", epsRoot({ split: "2026-06-10" }))).EPS, "$9.54");
  });

  it("falls back to vendor EPS when preferred dividends make derived EPS overstate common EPS", async () => {
    assert.equal(rows(await fetchEodhdKeyStatsRevenueProfit("NVDA", epsRoot({ preferredGap: true }))).EPS, "$9.54");
  });

  it("falls back to vendor EPS when quarterly share counts are missing", async () => {
    assert.equal(rows(await fetchEodhdKeyStatsRevenueProfit("NVDA", nvdaLikeRoot())).EPS, "$9.54");
  });
});

describe("JPM bank net-revenue normalization & safety guards", () => {
  const jpmBase = (opts: { alreadyNet?: boolean; industry?: string } = {}): Record<string, unknown> => ({
    General: {
      Type: "Common Stock",
      Sector: "Financial Services",
      Industry: opts.industry ?? "Banks - Diversified",
      GicSector: "Financials",
      GicGroup: opts.industry ? "Insurance" : "Banks",
      GicIndustry: opts.industry ? "Insurance" : "Banks",
    },
    Highlights: {
      MostRecentQuarter: "2026-09-30",
      QuarterlyRevenueGrowthYOY: 0.102, // EODHD grossProfit YoY, disagrees with net revenue YoY
    },
    Financials: {
      Income_Statement: {
        quarterly: {
          "2025-09-30": {
            date: "2025-09-30",
            totalRevenue: opts.alreadyNet ? 46_430e6 : 71_903e6,
            interestIncome: 49_439e6,
            interestExpense: 25_473e6,
            netInterestIncome: 23_966e6,
            grossProfit: 43_024e6,
            netIncome: 14_393e6,
          },
          "2026-09-30": {
            date: "2026-09-30",
            totalRevenue: opts.alreadyNet ? 50_172e6 : 76_192e6,
            interestIncome: 53_056e6,
            interestExpense: 26_020e6,
            netInterestIncome: 27_036e6,
            grossProfit: 47_429e6,
            netIncome: 15_305e6,
          },
        },
        yearly: {},
      },
    },
  });

  it("reconciles JPM Q3 2026 net revenue to 50,172M and +8.06% YoY", async () => {
    const root = jpmBase();
    const pts = buildChartingPointsFromFundamentalsRoot(root, "quarterly");
    const q3 = pts.find((p) => p.periodEnd === "2026-09-30")!;
    assert.equal(q3.revenue, 50_172e6);
    assert.equal((q3.revenueYoy! * 100).toFixed(2), "8.06");
    const growth = rows(await fetchEodhdKeyStatsGrowth("JPM", root, null));
    assert.equal(growth["Quarterly Revenue (YoY)"], "8.06%");
  });

  it("does not double-subtract interest when a bank already reports net revenue", () => {
    const pts = buildChartingPointsFromFundamentalsRoot(jpmBase({ alreadyNet: true }), "quarterly");
    assert.equal(pts.find((p) => p.periodEnd === "2026-09-30")!.revenue, 50_172e6);
  });

  it("does not apply bank normalization to non-bank financials (e.g. insurers)", () => {
    const pts = buildChartingPointsFromFundamentalsRoot(jpmBase({ industry: "Insurance - Diversified" }), "quarterly");
    assert.equal(pts.find((p) => p.periodEnd === "2026-09-30")!.revenue, 76_192e6);
  });
});

describe("current-quarter revenue YoY (Overview growth + indicator parity)", () => {
  const indicatorText = (root: Record<string, unknown>) =>
    buildSlowKeyIndicators({ root, price: null })
      .map((i) => i.parts.map((p) => p.value).join(""))
      .join("\n");

  it("both surfaces use the precise statement value", async () => {
    const root = nvdaLikeRoot();
    assert.equal(currentQuarterlyGrowthFromRoot(root).source, "statement");
    assert.equal(rows(await fetchEodhdKeyStatsGrowth("NVDA", root, null))["Quarterly Revenue (YoY)"], "103.21%");
    assert.match(indicatorText(root), /Revenue grew 103\.21% year-over-year/);
  });

  it("TSLA-style decline: statement −0.17% over Highlights' rounded −0.20%", async () => {
    const quarterly: Record<string, unknown> = {};
    const revs: [string, number][] = [
      ["2025-09-30", 28_095e6],
      ["2025-12-31", 25_707e6],
      ["2026-03-31", 22_496e6],
      ["2026-06-30", 26_000e6],
      ["2026-09-30", 28_047e6],
    ];
    for (const [d, rev] of revs) quarterly[d] = { date: d, totalRevenue: rev, netIncome: rev * 0.05 };
    const root = {
      General: { Type: "Common Stock", FiscalYearEnd: "December", CurrencyCode: "USD" },
      Highlights: { MostRecentQuarter: "2026-09-30", QuarterlyRevenueGrowthYOY: -0.002 },
      Financials: { Income_Statement: { quarterly, yearly: {} } },
    };
    const expected = formatRatioAsPercent(28_047 / 28_095 - 1);
    assert.equal(expected, "-0.17%");
    assert.equal(rows(await fetchEodhdKeyStatsGrowth("TSLA", root, null))["Quarterly Revenue (YoY)"], expected);
    assert.match(indicatorText(root), /Revenue fell 0\.17% year-over-year/);
  });

  it("missing current-quarter comparison falls back to Highlights, never an older quarter", async () => {
    // Without 2025-10-31 the current quarter has no prior-year match; 2026-07-31's YoY must not be used.
    const root = nvdaLikeRoot({ dropQuarter: "2025-10-31" });
    const g = currentQuarterlyGrowthFromRoot(root);
    assert.equal(g.source, "highlights");
    assert.equal(g.revenueYoy, 1.032);
    assert.equal(rows(await fetchEodhdKeyStatsGrowth("NVDA", root, null))["Quarterly Revenue (YoY)"], "103.20%");
    assert.match(indicatorText(root), /Revenue grew 103\.20%/);
  });

  it("statements lagging MostRecentQuarter use Highlights (the current quarter)", () => {
    const root = nvdaLikeRoot();
    (root.Highlights as Record<string, unknown>).MostRecentQuarter = "2027-01-31";
    assert.deepEqual(
      { ...currentQuarterlyGrowthFromRoot(root) },
      { revenueYoy: 1.032, epsYoy: null, source: "highlights" },
    );
  });

  it("Highlights-only records keep the sign-aware indicator", () => {
    const text = indicatorText({
      General: { Type: "Common Stock" },
      Highlights: { MostRecentQuarter: "2026-09-30", QuarterlyRevenueGrowthYOY: -0.002 },
    });
    assert.match(text, /Revenue fell 0\.20%/);
  });
});
