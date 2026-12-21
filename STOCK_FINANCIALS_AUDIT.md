# Stock financial data accuracy audit (Web, stocks only)

Date: 2026-12-21 · Scope: Finsepa Web stock pages — Asset Overview Key Stats + Key Indicators, Financials
(income / balance / cash flow tables incl. TTM column), fundamentals charting (bars, lines, tooltips,
axes, multicharts, peers). No iOS / DB / deploy changes.

## Method

1. Traced data path: EODHD `/fundamentals/{T}.US` → `fetchEodhdFundamentalsJson` (unstable_cache) →
   `buildChartingPointsFromFundamentalsRoot` / `buildTtmChartingPointFromFundamentalsRoot`
   (`lib/market/eodhd-charting-series.ts`, `charting-ttm-rollup.ts`) → Key Stats section builders
   (`lib/market/eodhd-key-stats-*.ts`, bundled by `stock-key-stats-bundle.ts`) / Financials table models
   (`stock-financials-income-table.ts`, `stock-financials-extra-tables.ts`, `stock-financials-ttm.ts`) /
   Key Indicators (`stock-key-indicators-build.ts`) → UI formatters (`key-stats-basic-format.ts`,
   `components/charting/*`, `components/stock/multichart-fundamentals-bar.tsx`, `lib/chart/fundamentals-chart-surface.ts`).
2. Pulled **one** real fundamentals record each for NVDA, AAPL, MSFT, META, TSLA, JPM (audit-only, saved to
   `/tmp/finsepa-fund/*.json`; no new routine provider calls added to the app).
3. Ran the real production code paths on those records (harness `tmp/fund-audit-harness.ts`) and compared
   against independent formulas computed straight from the raw statement rows, plus known 10-K/10-Q figures
   (e.g. NVDA FY2025 revenue $130.497B, FY2024 $60.922B, Q3 FY25 $35.082B; AAPL FY2024 $391.035B;
   MSFT FY2025 $281.724B; META 2024 $164.501B; TSLA 2024 $97.690B — all match EODHD statement rows).

Provider data itself checked clean for the sample: no missing/duplicate/unsorted recent periods
(JSON key order is newest-first, code sorts), split-adjusted share counts/EPS across NVDA 10:1 (2024),
TSLA 3:1 (2022), AAPL 4:1 (2020), USD reporting currency everywhere. Highlights growth/margin/return
fields are **decimal ratios** (`QuarterlyRevenueGrowthYOY: 1.032` = +103.2%).

## Findings (actual vs expected)

### D1 — Percent unit heuristic shrinks values ≥ 100% (CRITICAL — root cause of “rising NVDA revenue, tiny growth”)
`formatPercentMetric` (and clones `chartingPercentPlotValue`, `toPercentPoints`, `asPercentDisplay`) guess
units: `|x| ≤ 1` ⇒ ratio×100, else “already percent”. Ratios above 1.0 (growth > 100%, ROE > 100%,
D/E > 1×) render 100× too small.

| Surface | Ticker | Raw | Shown | Expected |
|---|---|---|---|---|
| Key Stats · Quarterly Revenue (YoY) | NVDA | 1.032 | 1.03% | **103.20%** (115.844B vs 57.006B) |
| Key Stats · Revenue (3Y) | NVDA | 1.0004 | 1.00% | **100.04%** ((215.938/26.974)^(1/3)−1) |
| Key Stats · Quarterly EPS (YoY) | NVDA | 1.071 | 1.07% | **107.1%** |
| Key Stats · EPS (3Y) | NVDA | 2.04 | 2.04% | **204%** |
| Key Stats · Quarterly EPS (YoY) | META | 2.638 | 2.64% | **263.8%** |
| Key Stats · ROE | NVDA / AAPL | 1.1736 / 1.4226 | 1.17% / 1.42% | **117.36% / 142.26%** |
| Key Stats · Debt/Equity | JPM | 1.197 | 1.20% | **119.7%** (and see D5) |
| Charts (bars/lines/tooltips/axis), multichart headline & Δ, charting tables, peers | NVDA revenue YoY FY2024/FY2025 | 1.2585 / 1.142 | plotted 1.26 / 1.14 next to 65.47 | **125.85 / 114.20** |
| Key Indicators “Revenue grew …” | NVDA 2024-era (2.62) | 2.62 | 2.62% (`≤2` heuristic) | 262% |

### D2 — Financials TTM growth compares TTM to the latest fiscal year (HIGH)
`ttmGrowthVsPriorYear` falls back to `TTM vs latest FY` because the TTM point’s YoY fields are cleared.
Those periods overlap (or are identical), so growth collapses toward 0.

| Ticker | TTM revenue | Shown “Revenue Growth (YoY)” TTM | Expected TTM vs prior TTM |
|---|---|---|---|
| AAPL (TTM = FY26) | 478.834B | **0.00%** (EPS −0.05%) | **+15.06%** |
| MSFT | 346.445B | 4.40% | **+17.91%** |
| NVDA | 361.807B | 67.55% | **+93.33%** |
| META | 241.607B | 20.22% | **+27.53%** |
| TSLA | 103.570B | 9.22% | +8.30% |
| JPM | 301.922B | 7.93% | +8.71% |

Same flaw for Net Income Growth, EPS Growth, Dividend Growth, OCF/FCF growth TTM cells.
TTM rollup also summed partial quarters (e.g. 3 of 4 present) and never checked quarter contiguity.

### D3 — Key Stats “Revenue & Profit” / “Margins” mix fiscal-year and TTM bases (HIGH)
`pickLatestIncomeStatementRow` returns the **latest fiscal year** when no provider `.ttm` block exists
(none of the 6 samples have one). NVDA shows Revenue **$215.94B (FY Jan-2026)** next to EPS **$9.54 (TTM)**;
TTM revenue is **$361.81B**. Margins mix Highlights TTM (operating/net) with FY-derived gross/EBITDA/pre-tax/FCF
(NVDA gross 71.07% FY vs 74.92% TTM). Valuation P/FCF used FY FCF (NVDA 35.06× vs TTM-based 22.8×).
Earnings-overlay additionally swapped a **single-quarter** revenue / (often non-GAAP) EPS into these
annual cells when `Earnings.History` was newer than `MostRecentQuarter`.

### D4 — Key Indicators wording ignores sign (MEDIUM)
`fmtPct` uses `Math.abs`: TSLA (−0.2% YoY) renders **“Revenue grew 0.20% year-over-year”**. Same for a
negative EPS forecast (“forecast to grow”). Trend row chosen by object order, not explicitly `+1y`.

### D5 — Key Stats balance sheet uses fiscal-year-end, not most recent quarter (HIGH)
`pickLatestBalanceSheetRow` prefers `yearly`. NVDA Total Assets **$206.80B (Jan-2026)** vs MRQ
**$372.19B (Oct-2026)**; equity $157.29B vs $266.67B; META $366.02B vs $478.84B. Debt/Equity used
long-term debt only (NVDA 0.0475 vs total-debt 0.143; JPM 1.20 vs 3.32). Cash/Debt, ROCE, ROI likewise stale.

### D6 — Growth series use array index lag, not dates (MEDIUM, latent)
`computeGrowthSeries` uses `points[i−4]` / `points[i−1]`; any missing/extra period (TSLA has 2 early
quarterly gaps; earnings overlay can add a period whose date differs from the statement key by days for
52/53-week filers) shifts YoY to the wrong comparison quarter. Overlay matched only exact YYYY-MM-DD.

### D7 — Dividend payout ignores provider ratio and uses last fiscal year (MEDIUM, found during QA)
Payout never read `SplitsDividends.PayoutRatio` and fell back to *latest fiscal year* dividends ÷ net income.
NVDA shows **0.81%** (FY Jan-2026 $0.97B ÷ $120.07B) while the provider ratio is **9.06%** and TTM
dividends ÷ TTM net income is 5.55% (the dividend was raised mid-year). Provider ratio ≈ DividendShare ÷ EPS
on all samples (AAPL 12.00%, MSFT 19.46%, JPM 28.05%).

### Verified OK
Quarterly YoY in charting (lag-4) matches independent math on all 6 tickers when no gaps
(e.g. NVDA Q3 FY27 +103.21%, MSFT +18.80%, TSLA −0.17%); split handling; currency; annual
revenue values; margins in Financials tables (explicit ×100); P/E / EV multiples from provider.

### Limitations (not changed)
- **Banks (JPM) — partially normalized with strict guards:** EODHD statement `totalRevenue` is gross (includes `interestExpense`, e.g. Q3 2026 `$76,192M` vs JPM's reported net revenue `$50,172M`), while `Highlights.QuarterlyRevenueGrowthYOY` (`10.2%`) tracks `grossProfit` (which also deducts credit-loss provisions). For banking issuers (`GicIndustry`/`GicGroup === "Banks"` or `Industry` starting with `"Banks"` — never all financials), `eodhd-charting-series.ts` now normalizes `revenue = totalRevenue - interestExpense` **only** when all guards pass: `interestIncome > 0`, `interestExpense > 0`, `|interestIncome - interestExpense - netInterestIncome| ≤ max($1M, 1% of interestIncome)`, `totalRevenue > interestIncome`, and `totalRevenue - interestExpense ≥ 0.99 × grossProfit` (preventing double subtraction). On JPM this reconciles Q3 2026 to `$50,172M` exact, Q3 2025 to `$46,430M` (vs `$46,427M` reported), and YoY to `+8.06%` (vs `+8.07%` reported) in charting, Financials, and Key Stats Growth. **Unresolved:** Key Indicators (`stock-key-indicators-build.ts`) still reads `Highlights.QuarterlyRevenueGrowthYOY` (`10.2%`); `Highlights.RevenueTTM` (`$190.7B`, `grossProfit` TTM) differs from net revenue TTM (`$203.2B`); Gross Margin / EBITDA remain non-standard for banks.
- **Statement EPS is derived** as net income ÷ period-end shares outstanding. EODHD rows in the samples carry no reported `dilutedEPS`, and the derivation doesn't use weighted diluted shares. It matches NVIDIA's reported diluted EPS (Q4 FY26 1.758 vs 1.76; 9M FY27 7.548 vs 7.55) but differs from vendor by up to about 3% (AAPL $8.97 vs $9.23, TSLA $0.92 vs $0.95). No issuer control was available for those, so they're unverified.
- `Earnings.History.epsActual` can be adjusted/non-GAAP. It is never used for statement quarters or the TTM card. It is still used for quarters newer than the statements (marked by the overlay), so the newest charted quarter can be on that basis until statements arrive.
- The overlay still replaces statement **revenue** with reported revenue for matching quarters (unchanged).
- No SEC XBRL cross-check is run at request time (would add provider calls).
- Provider `Highlights.QuarterlyRevenueGrowthYOY` may use a different revenue line than statements
  (JPM 10.2% vs statement 5.96%); Key Stats shows the provider value when present.

- **NVDA Long Term Debt shows “—”:** the most-recent-quarter balance-sheet row has no `longTermDebt` /
  `longTermDebtTotal` (only `shortLongTermDebtTotal` 38.148B). We do not mix in the stale fiscal-year value;
  Debt/Equity still uses total debt.
- **Quarterly EPS (YoY)** uses the computed diluted-EPS series (NVDA 107.11%). EODHD’s
  `Highlights.QuarterlyEarningsGrowthYOY` (1.077) is *net-income* growth, so it is intentionally not used for an EPS label.
- **Buybacks** = net reduction in annual shares outstanding (META 0.04% because SBC offsets repurchases), not
  repurchase $ ÷ market cap. Definition unchanged.
- Payout from the provider can differ from TTM cash dividends ÷ TTM net income after a dividend change
  (NVDA 9.06% vs 5.55%).
- **Key Indicators DB snapshot** (`market_snapshot`, segment `v1`) was not rewritten (no DB writes). Stale
  “grew 1.03%”-style text clears as rows hit their TTL (hot ≈ 24h, slow ≈ 4 days) and are recomputed by the fixed builder.
- **Browser UI QA blocked by login** (no credentials used). Verified instead through the same API routes the
  UI calls on a local dev server (`/api/stocks/{T}/key-stats-bundle`, `/fundamentals-series`), plus unit tests
  of the chart/table formatters.

## Status (all fixed locally, uncommitted)

| Defect | Fix | Files |
|---|---|---|
| D1 units | Known-ratio sources use `formatRatioAsPercent` (always ×100); `unknownUnitRateToRatio` only for `Financials.Ratios`; chart plot/axis/tooltip/line-end/marker, multichart headline + Δ, charting table, peers all ×100; indicators use raw×100 | `key-stats-basic-format.ts`, `eodhd-key-stats-{growth,margins,returns,assets-liabilities,dividends}.ts`, `fundamentals-chart-surface.ts`, `charting-workspace.tsx`, `charting-individual-company-table.tsx`, `multichart-fundamentals-bar.tsx`, `multichart-period-comparison.ts`, `peers-compare-payload.ts`, `stock-key-indicators-build.ts` |
| D2 TTM growth | TTM point carries TTM-vs-prior-TTM YoY (8 contiguous quarters); TTM column: TTM YoY → FY YoY when TTM end ≈ FY end (±45d) → flow metrics `null`, stock metrics vs prior FY; rollup requires 4 contiguous quarters for headline totals | `charting-ttm-rollup.ts`, `eodhd-charting-series.ts`, `stock-financials-ttm.ts`, `stock-financials-income-table.ts`, `stock-financials-extra-tables.ts` |
| D3 mixed bases | Revenue & Profit / Margins / Returns use the TTM point (Highlights fallback); EPS = `DilutedEpsTTM`; earnings-overlay removed from these cells; P/S and P/FCF fallbacks = strict 4-quarter sums; provider `0` EV multiples → “—” | `eodhd-key-stats-{revenue-profit,margins,returns,valuation}.ts`, `eodhd-pick-financial-block.ts`, `stock-key-stats-bundle.ts` |
| D4 wording | Sign-aware “grew / fell”, “grow / decline”; EPS forecast from Trend `+1y` then `0y` | `stock-key-indicators-build.ts` |
| D5 balance sheet | `pickMostRecentBalanceSheetRow` (newest dated row across quarterly + yearly); D/E = total debt ÷ equity | `eodhd-balance-sheet.ts`, `eodhd-key-stats-{assets-liabilities,valuation}.ts` |
| D6 period alignment | YoY/3Y/5Y matched by date (365.25d·n, ±20d quarterly / ±45d annual + 5d/yr); Financials growth rows use date-matched YoY (never QoQ/adjacent column); overlay merges into a statement period within 15 days | `eodhd-charting-series.ts`, `stock-financials-annual-slice.ts`, `stock-financials-income-table.ts`, `stock-financials-extra-tables.ts`, `earnings-reported-actuals-overlay.ts` |
| D7 payout | `SplitsDividends.PayoutRatio` first; fallback TTM dividends ÷ TTM net income | `eodhd-key-stats-dividends.ts` |
| D8 5Y-under-3Y & percent axis ticks | Removed 5Y provider fallbacks (`RevenueGrowth5Y`, `FiveYearAnnual*`, `EPSGrowth5Y`) from `"Revenue (3Y)"` / `"EPS (3Y)"`; `formatFundamentalsAxisTickLabel("percent", p)` now uses `formatPercentPoints(p)` so small ticks (`0.5`, `1`) don't render as `50%`/`100%`; `yieldOrRatioToDisplayPercent` always multiplies ratio by 100 | `eodhd-key-stats-growth.ts`, `fundamentals-chart-surface.ts`, `stock-financials-ttm.ts` |

| D9 Overview/indicator parity | New `currentQuarterlyGrowthFromRoot`, shared by Key Stats growth and the `revenue_yoy` indicator. It uses the latest statement quarter's YoY when that quarter is current (within 20 days of `MostRecentQuarter`). Otherwise it uses the rounded `Highlights` value. It never walks back to an older quarter's YoY when the current one is missing, and 3Y CAGR likewise reads only the latest period | `eodhd-key-stats-growth.ts`, `stock-key-indicators-build.ts` |
| D10 period labels | Quarterly labels were calendar quarters (NVDA quarter ending 2026-10-31 shown as "Q4 2026"; NVIDIA calls it Q3 FY27). Issuer fiscal naming isn't reliable at the label layer (start-year vs end-year conventions differ for Jan/Feb year-ends), so single-company quarterly labels now use the period-end month ("Oct 2026", axis "Oct '26"). Annual axis shows the year the fiscal year ends; titles and tooltips spell out non-December year-ends ("FY Jan 2026"). Cross-company compare keeps calendar-quarter keys (`formatCalendarPeriodLabel`) so different fiscal calendars still align | `charting-period-display.ts`, `charting-compare-workspace.tsx`, `charting-compare-company-table.tsx` |

| Ticker | Highlights (rounded) | Before (Overview / indicator) | After (both) |
|---|---|---|---|
| NVDA | 103.20% | 103.20% / 103.20% | **103.21%** (115,844 / 57,006 − 1 = 103.2137%) |
| AAPL | 11.70% | 11.70% | 11.72% |
| META | 26.10% | 26.10% | 26.07% |
| TSLA | −0.20% | −0.20% / "fell 0.20%" | **−0.17%** / "fell 0.17%" |
| JPM | 10.20% | 8.06% / "grew 10.20%" | 8.06% / "grew 8.06%" |

| D11 EPS basis | **Revenue/Profit card:** showed vendor `Highlights.DilutedEpsTTM` (NVDA $9.54), which reconciles neither to GAAP (issuer 9M FY27 diluted 7.55 + Q4 FY26 1.76 = **$9.31**) nor to the sum of the last four `Earnings.History.epsActual` values ($8.39). The card now uses statement TTM EPS from `validatedStatementTtmEps`, which returns null (vendor fallback) if any of these fail: four contiguous quarters with EPS; no split inside or after the window (`SplitsDividends.LastSplitDate` later than 92 days before the first quarter); quarterly share counts present with max/min ≤ 1.25; no preferred-dividend gap (`netIncome` vs `netIncomeApplicableToCommonShares` > 0.5% in any quarter); within 10% of TTM net income ÷ latest shares. **Earnings overlay:** no longer overwrites statement EPS with `epsActual` (NVDA Q4 FY26 1.62 vs GAAP 1.76); it only fills quarters with no statement EPS. The adjusted `normalizedDilutedEPS` key was removed from the GAAP EPS keys | `eodhd-key-stats-revenue-profit.ts`, `earnings-reported-actuals-overlay.ts`, `eodhd-charting-series.ts` |

| Ticker | Vendor `DilutedEpsTTM` | Card EPS now | Basis |
|---|---|---|---|
| NVDA | $9.54 | **$9.31** | statement; matches issuer 7.55 + 1.76 |
| AAPL | $9.23 | $8.97 | statement (derived net income ÷ period-end shares) |
| MSFT / META | $19.16 / $29.31 | $19.14 / $29.30 | statement |
| TSLA | $0.95 | $0.92 | statement |
| JPM | $24.10 | $24.10 | vendor; preferred-dividend guard (Q4 2025 net income $13.03B vs common $12.69B) |

**Vendor P/E basis (kept separate):** Valuation "P/E Ratio" / "Trailing P/E" are EODHD `Highlights.PERatio`, which is price ÷ vendor `DilutedEpsTTM` (NVDA 14.80 = price ÷ 9.54). It is **not** recomputed from the card EPS (on statement EPS, NVDA's P/E would be 15.17). So the card EPS and the P/E can differ by design; the P/E stays the vendor figure.

Cache keys bumped so old values are not served: `eodhd-charting-series-v30-gaap-eps-overlay`,
`stock-key-stats-bundle-v8-statement-ttm-eps`. Persisted Key Indicators snapshots are not rewritten (no DB writes),
so they move to the new value on their TTL refresh.

### Verified after fixes (real records → production code, and live local API)

| Ticker | Metric | Before | After = expected |
|---|---|---|---|
| NVDA | Quarterly Revenue YoY / Rev 3Y / Q EPS YoY / EPS 3Y | 1.03% / 1.00% / 1.07% / 2.04% | 103.20% / 100.05% / 107.11% / 204.06% |
| NVDA | Revenue (Key Stats) | $215.94B (FY) | $361.81B (TTM) |
| NVDA | Financials TTM revenue growth | 67.55% | 93.33% |
| NVDA | ROE · Total Assets · P/FCF · Payout | 1.17% · $206.80B · 35.06 · 0.81% | 117.36% · $372.19B · 22.79 · 9.06% |
| AAPL | TTM revenue growth · ROE | 0.00% · 1.42% | 15.06% · 142.26% |
| MSFT | TTM revenue growth | 4.40% | 17.91% |
| META | TTM revenue growth · Q EPS YoY | 20.22% · 2.64% | 27.53% · 263.83% |
| TSLA | Key indicator | “Revenue grew 0.20%” | “Revenue fell 0.20%” |
| JPM | D/E · EV/EBITDA | 1.20% · 0.00 | 331.63% · — |

Charts: NVDA FY revenue-growth bars plot 125.85 / 114.20 / 65.47 (was 1.26 / 1.14 / 65.47).

### Regression tests

`npm run fundamentals:test`, which runs:
- `lib/market/stock-fundamentals-accuracy.test.ts` (run with `--conditions=react-server` for `server-only`), 29 tests:
  - official NVDA press-release controls: Q3 FY27 (`115,844 / 57,006 - 1 = 103.2137%`), FY26 (`215,938 / 130,497 - 1 = 65.47%`), TTM (`(293,681 + 68,127) / (147,811 + 39,331) - 1 = 93.33%`)
  - 3Y growth labels never fall back to 5Y provider keys
  - units: ratios ≥ 1 aren't shrunk, `formatPercentPoints` on small ticks (`0.5` → `0.50%`, `1` → `1.00%`), `yieldOrRatioToDisplayPercent` without `|v| ≤ 1` heuristic
  - Key Stats on an NVDA-shaped record: growth/ROE > 100%, TTM revenue and profit, MRQ balance sheet, total-debt D/E
  - payout: provider ratio and TTM fallback
  - TTM vs prior TTM, aligned-FY reuse (the AAPL 0.00% case), no flow-vs-overlapping-FY comparison
  - strict/contiguous rollup, 8-quarter prior TTM
  - date-matched YoY with a missing quarter, quarterly table YoY never QoQ
  - 52/53-week overlay merge
  - sign-aware indicators
- `lib/market/multichart-percent-units.test.ts` (4 tests): multichart headline and Δ units; month-end quarterly labels (NVDA Oct 2026, not Q4); `FY Jan 2026` annual titles; calendar-quarter compare keys.
- EPS tests: NVDA card $9.31 (not vendor $9.54) against the issuer control; vendor fallback for a split inside the window, a preferred-dividend gap, and missing share counts; overlay keeps GAAP 1.76 over `epsActual` 1.62 and fills only new quarters.
- Overview/indicator parity tests (in the accuracy file): NVDA 103.21%, TSLA −0.17% / "fell 0.17%", missing current-quarter comparison → Highlights (not an older quarter), statements lagging `MostRecentQuarter` → Highlights, Highlights-only records.

Also run: `tsc --noEmit` reports no errors in changed files (the 422 errors are existing ones in unrelated test
files); eslint on changed files shows only existing findings; existing related tests (18) pass; `npm run build` passes.

## iOS handoff (JSON field semantics; no iOS changes made)

- **`/api/stocks/{T}/fundamentals-series`** → `points[]` and `ttmPoint` (`ChartingSeriesPoint`):
  - Every percent-kind field (`*Yoy`, `*3yCagr`, `*5yCagr`, `*Margin`, `roe`, `roa`, `roic`, `effectiveTaxRate`, …) is a **decimal ratio**: `1.032` = +103.2%. Always ×100 to display. Never guess the unit from magnitude.
  - `points[i].revenueYoy` means the same fiscal period one year earlier, matched by date. `null` means there's no comparable period; do not substitute the previous array element.
  - `ttmPoint` holds sums of the last four contiguous quarters. `periodEnd` is the latest quarter end.
  - `ttmPoint.revenueYoy`, `grossProfitYoy`, `netIncomeYoy`, `epsYoy`, `operatingCashFlowYoy`, `freeCashFlowYoy`, `dividendsPerShareYoy` and `sharesOutstandingYoy` compare TTM against the prior TTM (quarters t−7…t−4). They are `null` unless eight contiguous quarters exist.
  - Headline TTM totals (revenue, profits, EPS, cash flows) are `null` rather than partial sums when a quarter is missing.
  - Balance-sheet fields on `ttmPoint` are point-in-time values from the latest quarter.
- **Financials TTM column growth:** use `ttmPoint.*Yoy`. If that's `null` and `ttmPoint.periodEnd` is within 45 days of the latest FY `periodEnd`, use the FY `*Yoy`. Otherwise show "—" for flow metrics, and compare against the prior FY only for stock metrics (cash, net cash, shares, market cap).
- **`/api/stocks/{T}/key-stats-bundle`** returns preformatted strings. Their basis:
  - `revenueProfit` and `margins`: TTM.
  - EPS: validated statement TTM diluted EPS (sum of four GAAP quarters), else vendor `Highlights.DilutedEpsTTM`. Valuation P/E is the vendor `PERatio` (price ÷ vendor EPS) and is not recomputed from this EPS.
  - `assetsLiabilities`: the most recent quarter (newest dated balance-sheet row). Debt/Equity is total debt ÷ equity, shown as a percent.
  - `growth`: Quarterly YoY is the latest quarter vs the same quarter a year earlier. 3Y is a CAGR.
  - `dividends.Payout`: `SplitsDividends.PayoutRatio`, else TTM dividends ÷ TTM net income.
  - "—" means not available. A provider `0` for EV multiples is treated as missing.
- **Quarterly revenue YoY** (Overview growth and the `revenue_yoy` indicator) is the latest statement quarter vs the same quarter a year earlier, unrounded. It falls back to `Highlights` only when statements lag or the current quarter has no prior-year match.
- **Period labels:** quarterly = period-end month (`Oct 2026`); annual = year the fiscal year ends, with `FY Jan 2026` titles for non-December year-ends. Use `periodEnd` (ISO date) as the identity, never the label. Cross-company compare groups by calendar quarter.
- **Key Indicators** text parts are sign-aware ("grew/fell", "grow/decline") and carry full magnitude. Older persisted snapshots may still hold small-value text until their TTL refresh.
- Raw EODHD `Highlights` growth, margin and return fields are decimal ratios. `Financials.Ratios`, when present, may be percent points. `QuarterlyEarningsGrowthYOY` is net-income growth, not EPS.

## iOS readiness (final)

Web is ready as the reference for iOS parity. All changes are local and uncommitted. Final checks, run once:
- `npm run fundamentals:test`: 33 pass.
- 18 existing related tests pass.
- `tsc` shows no errors in changed files; the 422 existing errors are in unrelated test files.
- ESLint on changed files shows only existing findings.
- `npm run build` passes.
- The local live API matches the controls: NVDA quarterly revenue YoY 103.2137%, FY26 65.47%, TTM 93.33%, EPS $9.31; JPM net revenue 50,172M and +8.06%; TSLA −0.17%.
- Browser UI QA was blocked by login and not performed.

iOS should:
1. Treat every `ChartingSeriesPoint` percent field as a decimal ratio (×100).
2. Use `ttmPoint.*Yoy` for TTM growth.
3. Key period identity on `periodEnd`, never on labels.
4. Render Key Stats strings as delivered.
5. Not recompute P/E from card EPS.
6. Expect bank (GICS "Banks") revenue to be net revenue only where the guards pass.

