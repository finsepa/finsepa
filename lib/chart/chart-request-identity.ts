/**
 * Chart request / dataset identity — used to refuse painting or applying data that
 * belongs to another instrument, timeframe, or session generation.
 *
 * Client-safe. Reuses Phase 2.1 {@link resolveInstrumentIdentity}.
 *
 * PriceChart live path (Phase 2.7.1): generation counters + AbortController +
 * {@link applyChartPointsIfCurrent} + {@link chartPointsMatchSessionYmd} + full-path
 * cache keys already enforce instrument/range/series/session safety. Prefer those
 * call sites over construct-and-discard identity objects.
 */

import {
  resolveInstrumentIdentity,
  type MarketAssetClass,
} from "@/lib/market/instrument-identity";
import type { StockChartPoint } from "@/lib/market/stock-chart-types";
import type { StockChartRange } from "@/lib/market/stock-chart-types";

export type ChartKind = "stock" | "crypto";

export type ChartRequestIdentity = {
  /** e.g. `equity:AAPL` / `crypto:BTC` */
  canonicalId: string;
  assetClass: MarketAssetClass;
  symbol: string;
  kind: ChartKind;
  range: StockChartRange | string;
  series: string;
  /** Optional NY session YMD for forming 1D; null when not applicable. */
  sessionYmd: string | null;
};

export type ChartDatasetIdentity = ChartRequestIdentity & {
  /** Monotonic request generation from the chart owner. */
  generation: number;
};

export function chartAssetClassForKind(kind: ChartKind): MarketAssetClass {
  return kind === "crypto" ? "crypto" : "equity";
}

export function buildChartRequestIdentity(args: {
  kind: ChartKind;
  symbol: string;
  range: StockChartRange | string;
  series: string;
  sessionYmd?: string | null;
}): ChartRequestIdentity {
  const assetClass = chartAssetClassForKind(args.kind);
  const identity = resolveInstrumentIdentity({
    symbol: args.symbol,
    assetClass,
  });
  return {
    canonicalId: identity.canonicalId,
    assetClass: identity.assetClass,
    symbol: identity.symbol || args.symbol.trim().toUpperCase(),
    kind: args.kind,
    range: args.range,
    series: args.series,
    sessionYmd: args.sessionYmd?.trim() || null,
  };
}

/** Stable string for cache / debug — not a URL. */
export function chartRequestIdentityKey(id: ChartRequestIdentity): string {
  const sess = id.sessionYmd ?? "-";
  return `${id.canonicalId}|${id.kind}|${id.range}|${id.series}|${sess}`;
}

export function chartRequestIdentitiesMatch(
  a: ChartRequestIdentity,
  b: ChartRequestIdentity,
  opts?: { requireSessionYmd?: boolean },
): boolean {
  if (a.canonicalId !== b.canonicalId) return false;
  if (a.kind !== b.kind) return false;
  if (a.range !== b.range) return false;
  if (a.series !== b.series) return false;
  if (opts?.requireSessionYmd) {
    if (!a.sessionYmd || !b.sessionYmd) return false;
    if (a.sessionYmd !== b.sessionYmd) return false;
  }
  return true;
}

/**
 * True when `points` look like they belong to `sessionYmd` (America/New_York calendar day).
 * Empty points → false. Missing sessionDate falls back to unix→NY YMD of the last point.
 */
export function chartPointsMatchSessionYmd(
  points: readonly StockChartPoint[],
  sessionYmd: string,
  ymdFromUnix: (sec: number) => string,
): boolean {
  if (!points.length || !sessionYmd) return false;
  for (let i = points.length - 1; i >= 0; i--) {
    const p = points[i]!;
    if (!Number.isFinite(p.time) || !Number.isFinite(p.value)) continue;
    const ymd = p.sessionDate?.trim() || ymdFromUnix(p.time);
    return ymd === sessionYmd;
  }
  return false;
}

/**
 * Apply API points only when the response generation still matches the owner.
 * Empty `next` never preserves `prev` across a generation boundary — callers pass
 * `prev` only for same-generation live refresh merges.
 */
export function applyChartPointsIfCurrent(args: {
  generation: number;
  currentGeneration: number;
  prev: readonly StockChartPoint[];
  next: readonly StockChartPoint[];
  /** When true, empty next keeps prev (same-gen live poll miss). */
  keepPrevOnEmpty?: boolean;
}): StockChartPoint[] | null {
  if (args.generation !== args.currentGeneration) return null;
  if (!args.next.length) {
    return args.keepPrevOnEmpty ? [...args.prev] : [];
  }
  return [...args.next];
}

/**
 * Live spot pin: refuse to apply a quote older than the last chart point timestamp
 * when both are known (prevents stale poll overwriting a fresher tip).
 */
export function shouldAcceptLiveSpotForChartTail(args: {
  liveQuotedAtSec: number | null | undefined;
  lastPointTimeSec: number | null | undefined;
}): boolean {
  const q = args.liveQuotedAtSec;
  const t = args.lastPointTimeSec;
  if (q == null || !Number.isFinite(q) || q <= 0) return true;
  if (t == null || !Number.isFinite(t) || t <= 0) return true;
  // Allow same-second or newer quotes; reject clearly older prints.
  return q >= t - 2;
}
