import type { ChartingSeriesPoint } from "@/lib/market/charting-series-types";
import { formatFinancialsPeriodEndDisplay } from "@/lib/market/charting-period-display";
import type { IncomeStatementRowModel, IncomeStatementTableModel } from "@/lib/market/stock-financials-income-table";
import {
  filterFinancialsTableEmptyRows,
  financialsRowHasNumericValues,
  pctChange,
} from "@/lib/market/stock-financials-annual-slice";

/** ChartingSeriesPoint yield/ratio fields are decimal ratios (0.052 = 5.2%). */
export function yieldOrRatioToDisplayPercent(v: number | null): number | null {
  if (v == null || !Number.isFinite(v)) return null;
  return v * 100;
}

export function financialsTableTtmMeta(
  ttm: ChartingSeriesPoint,
): NonNullable<IncomeStatementTableModel["ttm"]> {
  return {
    columnLabel: "TTM",
    periodEnd: formatFinancialsPeriodEndDisplay(ttm.periodEnd),
    placement: "trailing",
  };
}

/** Append TTM as the trailing column when `ttmPoint` is present. */
export function withTtmColumnValues(
  annual: (number | null)[],
  ttmValue: number | null,
  ttmPoint: ChartingSeriesPoint | null | undefined,
): (number | null)[] {
  return ttmPoint ? [...annual, ttmValue] : annual;
}

const TTM_ALIGNED_WITH_FY_MS = 45 * 86400000;

function ttmEndsWithFiscalYear(ttm: ChartingSeriesPoint, annual: ChartingSeriesPoint): boolean {
  const a = Date.parse(`${ttm.periodEnd.slice(0, 10)}T12:00:00.000Z`);
  const b = Date.parse(`${annual.periodEnd.slice(0, 10)}T12:00:00.000Z`);
  return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= TTM_ALIGNED_WITH_FY_MS;
}

/**
 * YoY % for the TTM column.
 * - `ttmYoyDecimal`: TTM vs prior TTM (decimal), set on the TTM point from eight quarters.
 * - When the TTM window *is* the latest fiscal year, the FY column's own YoY applies.
 * - `flow` metrics (revenue, income, cash flow) never compare TTM to an overlapping fiscal year —
 *   that understates growth (identical windows → 0%). Point-in-time `stock` metrics (cash, market cap)
 *   keep the change since the latest fiscal year end.
 */
export function ttmGrowthVsPriorYear(
  ttm: ChartingSeriesPoint,
  priorAnnual: ChartingSeriesPoint | null,
  getValue: (p: ChartingSeriesPoint) => number | null,
  ttmYoyDecimal: number | null | undefined,
  opts: { kind: "flow" | "stock"; annualYoyDecimal?: (p: ChartingSeriesPoint) => number | null | undefined } = {
    kind: "flow",
  },
): number | null {
  if (ttmYoyDecimal != null && Number.isFinite(ttmYoyDecimal)) return ttmYoyDecimal * 100;
  if (!priorAnnual) return null;
  if (ttmEndsWithFiscalYear(ttm, priorAnnual)) {
    const fy = opts.annualYoyDecimal?.(priorAnnual);
    return fy != null && Number.isFinite(fy) ? fy * 100 : null;
  }
  if (opts.kind === "flow") return null;
  return pctChange(getValue(ttm), getValue(priorAnnual));
}

export function attachTtmToFinancialsRows(
  model: IncomeStatementTableModel,
  ttmPoint: ChartingSeriesPoint | null | undefined,
  priorAnnual: ChartingSeriesPoint | null,
  valueForRow: (row: IncomeStatementRowModel) => number | null,
): IncomeStatementTableModel {
  if (!ttmPoint) return filterFinancialsTableEmptyRows(model);
  const rows = model.rows.map((row) => ({
    ...row,
    values: withTtmColumnValues(row.values, valueForRow(row), ttmPoint),
  }));
  const anyTtm = rows.some((r) => {
    const v = r.values[r.values.length - 1];
    return financialsRowHasNumericValues([v], r.format);
  });
  if (!anyTtm) return filterFinancialsTableEmptyRows(model);
  return filterFinancialsTableEmptyRows({
    ...model,
    ttm: financialsTableTtmMeta(ttmPoint),
    rows,
  });
}
