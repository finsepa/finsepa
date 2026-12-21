import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { ChartingSeriesPoint } from "@/lib/market/charting-series-types";
import {
  formatCalendarPeriodLabel,
  formatChartingPeriodAxisLabel,
  formatChartingPeriodLabel,
} from "@/lib/market/charting-period-display";
import {
  formatMultichartHeadlineValue,
  multichartComparisonFromLastTwo,
  multichartPriorPeriodComparisonLabel,
} from "@/lib/market/multichart-period-comparison";

describe("charting percent metrics are decimal ratios", () => {
  it("headline and period delta keep full magnitude (NVDA FY26 65.47% vs FY25 114.20%, Q3 FY27 103.21%)", () => {
    assert.equal(formatMultichartHeadlineValue("revenue_yoy", 115_844 / 57_006 - 1), "103.21%");
    assert.equal(formatMultichartHeadlineValue("revenue_yoy", 215_938 / 130_497 - 1), "65.47%");
    const cmp = multichartComparisonFromLastTwo(
      [
        { periodEnd: "2025-01-31", revenueYoy: 1.142 } as ChartingSeriesPoint,
        { periodEnd: "2026-01-31", revenueYoy: 215_938 / 130_497 - 1 } as ChartingSeriesPoint,
      ],
      "revenue_yoy",
    );
    assert.ok(cmp);
    assert.ok(Math.abs(cmp.delta - (65.47 - 114.2)) < 1e-9);
  });
});

describe("period labels avoid fiscal/calendar ambiguity", () => {
  it("quarterly uses the period-end month (NVDA Oct 2026 is fiscal Q3 FY27, not calendar Q4)", () => {
    assert.equal(formatChartingPeriodLabel("2026-10-31", "quarterly"), "Oct 2026");
    assert.equal(formatChartingPeriodAxisLabel("2026-10-31", "quarterly"), "Oct '26");
    assert.equal(multichartPriorPeriodComparisonLabel("2025-10-31", "quarterly"), "Oct '25");
  });

  it("annual uses the FY-end year, spelling out non-December year ends in titles", () => {
    assert.equal(formatChartingPeriodAxisLabel("2026-01-31", "annual"), "2026");
    assert.equal(formatChartingPeriodLabel("2026-01-31", "annual"), "FY Jan 2026");
    assert.equal(formatChartingPeriodLabel("2025-12-31", "annual"), "2025");
    assert.equal(formatChartingPeriodLabel("TTM", "annual"), "TTM");
  });

  it("cross-company compare keeps calendar-quarter keys", () => {
    assert.equal(formatCalendarPeriodLabel("2026-10-31", "quarterly"), "Q4 2026");
    assert.equal(formatCalendarPeriodLabel("2026-01-31", "annual"), "2026");
  });
});
