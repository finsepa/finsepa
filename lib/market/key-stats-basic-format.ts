/** Large USD amounts: $66.17B, -$773.05M, etc. */
export function formatUsdCompact(n: number): string {
  if (!Number.isFinite(n)) return "—";
  const neg = n < 0;
  const abs = Math.abs(n);
  const prefix = neg ? "-$" : "$";
  if (abs >= 1e12) return `${prefix}${(abs / 1e12).toFixed(2)}T`;
  if (abs >= 1e9) return `${prefix}${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${prefix}${(abs / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${prefix}${(abs / 1e3).toFixed(2)}K`;
  return `${prefix}${abs.toFixed(2)}`;
}

/** Round to the same precision as {@link formatUsdCompact} before period-over-period USD deltas. */
export function roundToUsdCompactPrecision(n: number): number {
  if (!Number.isFinite(n)) return n;
  const abs = Math.abs(n);
  const sign = n < 0 ? -1 : 1;
  if (abs >= 1e12) return sign * Math.round(abs / 1e10) * 1e10;
  if (abs >= 1e9) return sign * Math.round(abs / 1e7) * 1e7;
  if (abs >= 1e6) return sign * Math.round(abs / 1e4) * 1e4;
  if (abs >= 1e3) return sign * Math.round(abs / 10) * 10;
  return sign * Math.round(abs * 100) / 100;
}

/**
 * Compact USD with at most `sigDigits` significant figures in the mantissa
 * (e.g. `$91.91B`, `$275B`, `$1.024K`). Uses the same K/M/B/T tiers as {@link formatUsdCompact}.
 */
export function formatUsdCompactSigDigits(n: number, sigDigits: number = 4): string {
  if (!Number.isFinite(n)) return "—";
  if (n === 0) return "$0";
  const neg = n < 0;
  const abs = Math.abs(n);

  const mantissa = (quotient: number, suffix: string): string => {
    const rounded = Number.parseFloat(quotient.toPrecision(sigDigits));
    let t = String(rounded);
    if (t.includes("e") || t.includes("E")) {
      t = rounded.toFixed(8).replace(/\.?0+$/, "");
    }
    return `${neg ? "-" : ""}$${t}${suffix}`;
  };

  if (abs >= 1e12) return mantissa(abs / 1e12, "T");
  if (abs >= 1e9) return mantissa(abs / 1e9, "B");
  if (abs >= 1e6) return mantissa(abs / 1e6, "M");
  if (abs >= 1e3) return mantissa(abs / 1e3, "K");
  const rounded = Number.parseFloat(abs.toPrecision(sigDigits));
  let t = String(rounded);
  if (t.includes("e") || t.includes("E")) {
    t = rounded.toFixed(8).replace(/\.?0+$/, "");
  }
  return `${neg ? "-" : ""}$${t}`;
}

/** Shares count → e.g. 14.7B, 502.33M */
export function formatSharesOutstanding(n: number): string {
  if (!Number.isFinite(n)) return "—";
  const abs = Math.abs(n);
  if (abs >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
  if (abs >= 1e6) return `${(n / 1e6).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}M`;
  if (abs >= 1e3) return `${(n / 1e3).toFixed(2)}K`;
  return n.toLocaleString("en-US", { maximumFractionDigits: 0 });
}

/** Holdings table share count → 943, 23.30K, 12.30M, 1.30B */
export function formatSharesCompact(n: number): string {
  if (!Number.isFinite(n)) return "—";
  const neg = n < 0;
  const abs = Math.abs(n);
  const sign = neg ? "-" : "";
  if (abs >= 1e9) return `${sign}${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}${(abs / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${sign}${(abs / 1e3).toFixed(2)}K`;
  return `${sign}${Math.round(abs).toLocaleString("en-US")}`;
}

/** Stock-style USD price */
export function formatUsdPrice(n: number): string {
  if (!Number.isFinite(n)) return "—";
  const neg = n < 0;
  const abs = Math.abs(n);
  const body = abs.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return neg ? `-$${body}` : `$${body}`;
}

/** Dollar amount with grouping, no currency symbol (e.g. header change `-3,700.00`). */
export function formatUsdAmountGrouped2dp(n: number): string {
  if (!Number.isFinite(n)) return "—";
  return n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** Signed dollar change for headers — `+1,234.56` / `-1,234.56` / `0.00`. */
export function formatSignedUsdAmountGrouped2dp(n: number): string {
  if (!Number.isFinite(n)) return "—";
  const body = formatUsdAmountGrouped2dp(Math.abs(n));
  if (n > 0) return `+${body}`;
  if (n < 0) return `-${body}`;
  return body;
}

const GROUPED_2DP = new Intl.NumberFormat("en-US", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/** Percent body with thousands separators — `120,204,885.78` (no sign, no `%`). */
export function formatPercentNumberGrouped2dp(n: number): string {
  return GROUPED_2DP.format(n);
}

/** Signed percent for headers — `+1.23%` / `-1.23%` / `+12,345.67%`. */
export function formatSignedPercent2dp(n: number): string {
  if (!Number.isFinite(n)) return "—";
  if (n > 0) return `+${formatPercentNumberGrouped2dp(n)}%`;
  return `${formatPercentNumberGrouped2dp(n)}%`;
}

export function formatBeta(n: number): string {
  if (!Number.isFinite(n)) return "—";
  return n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** Headcount → e.g. 166.00K, 1.50M */
export function formatEmployeesCount(n: number): string {
  if (!Number.isFinite(n)) return "—";
  const abs = Math.abs(n);
  if (abs >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${(n / 1e3).toFixed(2)}K`;
  return Math.round(n).toLocaleString("en-US");
}

/**
 * Unknown-unit sources only: provider may send ratio (0.2203) or percent points (22.03).
 * Values with |x| ≤ 1 (and nonzero) are treated as ratios × 100, so a ratio above 1.0
 * (growth > 100%, ROE > 100%) would render 100× too small — use {@link formatRatioAsPercent}
 * whenever the value is known to be a decimal ratio (EODHD Highlights, derived fundamentals).
 */
export function formatPercentMetric(n: number): string {
  if (!Number.isFinite(n)) return "—";
  const p = Math.abs(n) <= 1 && n !== 0 ? n * 100 : n;
  return formatPercentPoints(p);
}

/** Decimal ratio → percent text (`1.032` → `103.20%`, `-0.0017` → `-0.17%`). */
export function formatRatioAsPercent(ratio: number): string {
  if (!Number.isFinite(ratio)) return "—";
  return formatPercentPoints(ratio * 100);
}

/** Percent points → text (`25.5` → `25.50%`). */
export function formatPercentPoints(points: number): string {
  if (!Number.isFinite(points)) return "—";
  return `${points.toLocaleString("en-US", { maximumFractionDigits: 2, minimumFractionDigits: 2 })}%`;
}

/**
 * Normalize a rate of unknown units (e.g. `Financials.Ratios` rows) to a decimal ratio.
 * Only for sources that are documented to mix units; |x| > 1.5 is read as percent points.
 */
export function unknownUnitRateToRatio(n: number | null): number | null {
  if (n == null || !Number.isFinite(n)) return null;
  return Math.abs(n) > 1.5 ? n / 100 : n;
}

/** Valuation multiples (P/E, EV/EBITDA, etc.) */
export function formatRatio(n: number): string {
  if (!Number.isFinite(n)) return "—";
  return n.toLocaleString("en-US", { maximumFractionDigits: 2, minimumFractionDigits: 2 });
}
