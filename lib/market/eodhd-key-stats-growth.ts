import "server-only";

import type { ChartingSeriesPoint } from "@/lib/market/charting-series-types";
import { buildChartingPointsFromFundamentalsRoot } from "@/lib/market/eodhd-charting-series";
import type { EarningsActualByPeriod } from "@/lib/market/earnings-reported-actuals-overlay";
import { fetchEodhdFundamentalsJson } from "@/lib/market/eodhd-fundamentals";
import { formatRatioAsPercent } from "@/lib/market/key-stats-basic-format";

function num(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim()) {
    const n = Number(v.replace(/,/g, ""));
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function firstNum(hl: Record<string, unknown> | null, keys: string[]): number | null {
  if (!hl) return null;
  for (const k of keys) {
    const n = num(hl[k]);
    if (n != null) return n;
  }
  return null;
}

export type KeyStatsGrowthRow = { label: string; value: string };

/** Value on the latest period only — never walks back to an older period when the current one is missing. */
function latestMetric(points: ChartingSeriesPoint[], key: keyof ChartingSeriesPoint): number | null {
  const v = points.at(-1)?.[key];
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

const QUARTERLY_REVENUE_YOY_KEYS = [
  "QuarterlyRevenueGrowth",
  "RevenueGrowthQuarterlyYoY",
  "QuarterlyRevenueGrowthYOY",
  "RevenueQuarterlyGrowth",
  "QuarterlyRevenueGrowthYoy",
];
const QUARTERLY_EPS_YOY_KEYS = [
  "QuarterlyEarningsGrowth",
  "QuarterlyEPSGrowth",
  "EPSGrowthQuarterlyYoY",
  "QuarterlyEPSGrowthYOY",
  "EpsGrowthQuarterlyYoY",
];
/** Statement quarter within this many days of `MostRecentQuarter` is the current quarter (52/53-week ends). */
const CURRENT_QUARTER_TOLERANCE_MS = 20 * 86400000;

function ymdMs(ymd: string): number | null {
  const t = Date.parse(`${ymd.slice(0, 10)}T12:00:00.000Z`);
  return Number.isFinite(t) ? t : null;
}

export type CurrentQuarterlyGrowth = {
  /** Decimal ratios (1.032137 = +103.2137%). */
  revenueYoy: number | null;
  epsYoy: number | null;
  /** `statement` = latest statement quarter vs same quarter a year earlier; `highlights` = provider (rounded). */
  source: "statement" | "highlights" | null;
};

/**
 * Latest-quarter YoY shared by Overview Key Stats and Key Indicators. Prefers the precise statement
 * figure for the current quarter (NVDA 103.21% vs Highlights' rounded 103.20%); falls back to Highlights
 * only when the statements lag `MostRecentQuarter` or the current quarter has no comparable prior year.
 */
export function currentQuarterlyGrowthFromRoot(
  root: Record<string, unknown>,
  quarterlyPts: ChartingSeriesPoint[] = buildChartingPointsFromFundamentalsRoot(root, "quarterly"),
): CurrentQuarterlyGrowth {
  const hl = root.Highlights && typeof root.Highlights === "object" ? (root.Highlights as Record<string, unknown>) : null;
  const hlRev = firstNum(hl, QUARTERLY_REVENUE_YOY_KEYS);
  const hlEps = firstNum(hl, QUARTERLY_EPS_YOY_KEYS);
  const mrqMs = typeof hl?.MostRecentQuarter === "string" ? ymdMs(hl.MostRecentQuarter.trim()) : null;
  const latest = quarterlyPts.at(-1);
  const latestMs = latest ? ymdMs(latest.periodEnd) : null;
  const statementIsCurrent =
    latestMs != null && (mrqMs == null || latestMs >= mrqMs - CURRENT_QUARTER_TOLERANCE_MS);
  const stRev = statementIsCurrent ? latestMetric(quarterlyPts, "revenueYoy") : null;
  const stEps = statementIsCurrent ? latestMetric(quarterlyPts, "epsYoy") : null;
  const revenueYoy = stRev ?? hlRev;
  return {
    revenueYoy,
    epsYoy: stEps ?? hlEps,
    source: stRev != null ? "statement" : hlRev != null ? "highlights" : null,
  };
}

export async function fetchEodhdKeyStatsGrowth(
  ticker: string,
  fundamentalsRoot?: Record<string, unknown> | null,
  earningsActuals?: EarningsActualByPeriod | null,
): Promise<{ rows: KeyStatsGrowthRow[] } | null> {
  const root = fundamentalsRoot ?? (await fetchEodhdFundamentalsJson(ticker));
  if (!root) return null;

  const hl = root.Highlights && typeof root.Highlights === "object" ? (root.Highlights as Record<string, unknown>) : null;

  const rev3y = firstNum(hl, [
    "RevenueGrowth3Y",
    "Revenue3YCAGR",
    "Revenue3YearCAGR",
    "3YearRevenueGrowth",
  ]);
  const eps3y = firstNum(hl, [
    "EPSGrowth3Y",
    "EPS3YCAGR",
    "EPS3YearCAGR",
    "3YearEPSGrowth",
  ]);

  const rootRec = root as Record<string, unknown>;
  const quarterlyPts = buildChartingPointsFromFundamentalsRoot(rootRec, "quarterly", earningsActuals);
  const annualPts = buildChartingPointsFromFundamentalsRoot(rootRec, "annual", earningsActuals);

  /** Decimal ratios; 3Y CAGR from the latest annual period (FY vs FY−3), else the latest quarter. */
  const current = currentQuarterlyGrowthFromRoot(rootRec, quarterlyPts);
  const qRevYoyResolved = current.revenueYoy;
  const qEpsYoyResolved = current.epsYoy;
  const rev3yResolved = rev3y ?? latestMetric(annualPts, "revenue3yCagr") ?? latestMetric(quarterlyPts, "revenue3yCagr");
  const eps3yResolved = eps3y ?? latestMetric(annualPts, "eps3yCagr") ?? latestMetric(quarterlyPts, "eps3yCagr");

  const rows: KeyStatsGrowthRow[] = [
    { label: "Quarterly Revenue (YoY)", value: qRevYoyResolved != null ? formatRatioAsPercent(qRevYoyResolved) : "—" },
    { label: "Revenue (3Y)", value: rev3yResolved != null ? formatRatioAsPercent(rev3yResolved) : "—" },
    { label: "Quarterly EPS (YoY)", value: qEpsYoyResolved != null ? formatRatioAsPercent(qEpsYoyResolved) : "—" },
    { label: "EPS (3Y)", value: eps3yResolved != null ? formatRatioAsPercent(eps3yResolved) : "—" },
  ];

  return { rows };
}
