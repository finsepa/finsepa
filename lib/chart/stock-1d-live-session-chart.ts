import type { IChartApi, UTCTimestamp } from "lightweight-charts";

import { fitContentWithMobilePlotGutter, mobileTimeScaleOptions } from "@/lib/chart/mobile-plot-horizontal-gutter";
import { STOCK_DISPLAY_TZ, usSessionWallClockUnix, usSessionYmdFromUnixSeconds } from "@/lib/market/chart-timestamp-format";
import {
  getUsEquityMarketSession,
  isUsEquityExtendedHoursHeaderEligible,
} from "@/lib/market/us-equity-market-session";
import type { StockChartPoint, StockChartRange } from "@/lib/market/stock-chart-types";
import {
  resolveStock1DMultiSessionYmd,
  stock1DMultiSessionWallClockBounds,
} from "@/lib/market/stock-1d-multi-session";

export type Stock1DLiveSessionChartOptions = {
  /** False on US holidays — plot the last completed session instead of today's clock window. */
  liveSessionMinute?: boolean;
};

function stock1DUsesLiveSessionClock(now: Date, options?: Stock1DLiveSessionChartOptions): boolean {
  return options?.liveSessionMinute !== false && getUsEquityMarketSession(now) === "regular";
}

export { stock1DUsesLiveSessionClock };

function stock1DSessionEndSec(
  sessionYmd: string,
  timeZone: string,
  now: Date,
  options?: Stock1DLiveSessionChartOptions,
): number {
  const close = usSessionWallClockUnix(sessionYmd, 16, 0, timeZone);
  if (!stock1DUsesLiveSessionClock(now, options)) return close;
  const nowSec = Math.floor(now.getTime() / 1000);
  return Math.min(nowSec, close);
}

/** US equities 1D live session is always anchored to the NYSE regular-hours clock. */
export const STOCK_1D_LIVE_SESSION_TZ = STOCK_DISPLAY_TZ;

/** 1D live session: one point per minute from the 9:30 open (matches ~60s spot refresh). */
export const STOCK_1D_LIVE_SESSION_BAR_INTERVAL_SEC = 60;

/** Forward-fill minute buckets only when the last bar is this recent (dense tick-by-tick look). */
export const STOCK_1D_LIVE_SESSION_MAX_FORWARD_FILL_SEC = 120;

/** 5m buckets for sparse intraday (BAC, RACE, etc.) — smooth like pre–1m rollout charts. */
export const STOCK_1D_LIVE_SESSION_SPARSE_BAR_INTERVAL_SEC = 300;

/** 15m buckets when very few source points exist. */
export const STOCK_1D_LIVE_SESSION_VERY_SPARSE_BAR_INTERVAL_SEC = 900;

/** US post-market ends at 8:00 PM ET on the 1D sparkline. */
export const STOCK_1D_EXTENDED_CLOSE_HOUR = 20;

/** After-hours segment line color (no gradient fill). */
export const STOCK_1D_EXTENDED_HOURS_LINE_COLOR = "#64748B";

/** 1D sparkline stops at the regular close — after-hours price is header-only. */
export function shouldUseStock1DExtendedHoursChart(_now: Date = new Date()): boolean {
  return false;
}

const MULTI_SESSION_PHASE_ORDER = ["overnight", "pre", "regular", "post"] as const;

/** True when the 1D payload carries overnight/pre/RTH/AH phase tags (JPM/TSLA tip charts). */
export function stockChartPointsHaveSessionPhases(
  points: readonly StockChartPoint[],
): boolean {
  return points.some((p) => p.sessionPhase != null);
}

export type Stock1DMultiSessionPhase = (typeof MULTI_SESSION_PHASE_ORDER)[number];

export type Stock1DMultiSessionPhaseSeries = {
  phase: Stock1DMultiSessionPhase;
  points: Array<{ time: number; value: number }>;
};

export type Stock1DMultiSessionPhases = {
  /** One series per present phase; junction points shared so the line stays continuous. */
  series: Stock1DMultiSessionPhaseSeries[];
  latest: Stock1DMultiSessionPhase;
};

/**
 * Fixed per-phase split for multi-session 1D.
 * Data is stable across hover — only bright/dim styling should change under the cursor.
 */
export function splitStock1DMultiSessionPhases(
  points: readonly StockChartPoint[],
): Stock1DMultiSessionPhases | null {
  if (!stockChartPointsHaveSessionPhases(points)) return null;
  const valued = points.filter(
    (p) =>
      typeof p.time === "number" &&
      Number.isFinite(p.time) &&
      Number.isFinite(p.value) &&
      p.sessionPhase != null,
  );
  if (valued.length < 2) return null;

  const present = MULTI_SESSION_PHASE_ORDER.filter((phase) =>
    valued.some((p) => p.sessionPhase === phase),
  );
  if (present.length < 2) return null;

  const series: Stock1DMultiSessionPhaseSeries[] = [];
  for (let i = 0; i < present.length; i++) {
    const phase = present[i]!;
    let pts = valued
      .filter((p) => p.sessionPhase === phase)
      .map((p) => ({ time: p.time, value: p.value }));
    if (!pts.length) continue;
    if (i > 0) {
      const prev = series[series.length - 1];
      if (prev?.points.length) {
        const join = prev.points[prev.points.length - 1]!;
        pts = [{ time: join.time, value: join.value }, ...pts];
      }
    }
    series.push({ phase, points: pts });
  }
  if (series.length < 2) return null;
  return { series, latest: series[series.length - 1]!.phase };
}

export type Stock1DMultiSessionSplit = {
  /** Dim sessions before the highlighted phase. */
  left: Array<{ time: number; value: number }>;
  /** Bright highlighted phase (idle = latest; hover = phase under cursor). */
  mid: Array<{ time: number; value: number }>;
  /** Dim sessions after the highlighted phase. */
  right: Array<{ time: number; value: number }>;
  highlightPhase: Stock1DMultiSessionPhase;
};

/**
 * Split multi-session 1D into dim | bright | dim by session phase.
 * Prefer {@link splitStock1DMultiSessionPhases} + style-only hover in the chart.
 */
export function splitStock1DMultiSessionDimBright(
  points: readonly StockChartPoint[],
  highlightPhase?: StockChartPoint["sessionPhase"] | null,
): Stock1DMultiSessionSplit | null {
  const phases = splitStock1DMultiSessionPhases(points);
  if (!phases) return null;
  const present = phases.series.map((s) => s.phase);
  const focus =
    highlightPhase && present.includes(highlightPhase as Stock1DMultiSessionPhase)
      ? (highlightPhase as Stock1DMultiSessionPhase)
      : phases.latest;
  const focusIdx = present.indexOf(focus);
  if (focusIdx < 0) return null;

  // Each phase series already carries a junction point from the prior phase.
  const flatten = (rows: typeof phases.series) => {
    const out: Array<{ time: number; value: number }> = [];
    for (let i = 0; i < rows.length; i++) {
      const pts = rows[i]!.points;
      if (!pts.length) continue;
      if (i === 0) out.push(...pts);
      else out.push(...pts.slice(1));
    }
    return out;
  };

  const left = flatten(phases.series.slice(0, focusIdx));
  const mid = phases.series[focusIdx]!.points.slice();
  const right = flatten(phases.series.slice(focusIdx + 1));
  if (!mid.length) return null;
  if (!left.length && !right.length) return null;
  return { left, mid, right, highlightPhase: focus };
}

export function stock1DLiveSessionExtendedWallClockBounds(
  sessionYmd: string,
  timeZone: string,
): { open: number; regularClose: number; extendedClose: number } {
  return {
    open: usSessionWallClockUnix(sessionYmd, 9, 30, timeZone),
    regularClose: usSessionWallClockUnix(sessionYmd, 16, 0, timeZone),
    extendedClose: usSessionWallClockUnix(sessionYmd, STOCK_1D_EXTENDED_CLOSE_HOUR, 0, timeZone),
  };
}

export function chartPointsIncludeExtendedHoursSegment(
  points: readonly StockChartPoint[],
  sessionYmd: string,
  timeZone: string = STOCK_1D_LIVE_SESSION_TZ,
): boolean {
  const { regularClose } = stock1DLiveSessionExtendedWallClockBounds(sessionYmd, timeZone);
  return points.some(
    (p) =>
      typeof p.time === "number" &&
      Number.isFinite(p.time) &&
      Number.isFinite(p.value) &&
      p.time > regularClose,
  );
}
export function chartPointsLookLikeIntradaySession(points: readonly StockChartPoint[]): boolean {
  const sorted = points
    .filter((p) => typeof p.time === "number" && Number.isFinite(p.time))
    .sort((a, b) => a.time - b.time);
  if (sorted.length < 2) return false;
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i]!.time - sorted[i - 1]!.time <= 3600) return true;
  }
  return false;
}

/** 1D stock overview — pin X-axis to 9:30–16:00 ET for every US equity ticker. */
export function shouldUseStock1DLiveSessionChart(
  kind: "stock" | "crypto",
  range: StockChartRange,
  _points: readonly StockChartPoint[],
  holdingsStyle: boolean,
  _now: Date = new Date(),
): boolean {
  return !holdingsStyle && kind === "stock" && range === "1D";
}

export function stock1DLiveSessionYmd(
  points: readonly StockChartPoint[],
  timeZone: string,
): string | null {
  const data = points.filter((p) => typeof p.time === "number" && Number.isFinite(p.time));
  if (!data.length) return null;
  const last = data[data.length - 1]!;
  const sd = last.sessionDate?.trim();
  if (sd && /^\d{4}-\d{2}-\d{2}$/.test(sd)) return sd;
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(last.time * 1000));
}

function lastUsRegularSessionYmdFromPoints(
  points: readonly StockChartPoint[],
  timeZone: string,
): string | null {
  const regular = points
    .filter((p) => typeof p.time === "number" && Number.isFinite(p.time))
    .filter((p) => {
      const ymd = p.sessionDate?.trim() || usSessionYmdFromUnixSeconds(p.time);
      const open = usSessionWallClockUnix(ymd, 9, 30, timeZone);
      const close = usSessionWallClockUnix(ymd, 16, 0, timeZone);
      return p.time >= open && p.time <= close;
    })
    .sort((a, b) => a.time - b.time);
  if (!regular.length) return null;
  const last = regular[regular.length - 1]!;
  const sd = last.sessionDate?.trim();
  if (sd && /^\d{4}-\d{2}-\d{2}$/.test(sd)) return sd;
  return usSessionYmdFromUnixSeconds(last.time);
}

/** During live regular session, pin to today's US session; otherwise use the payload session. */
export function resolveStock1DLiveSessionYmd(
  points: readonly StockChartPoint[],
  timeZone: string,
  now: Date = new Date(),
  options?: Stock1DLiveSessionChartOptions,
): string | null {
  if (stock1DUsesLiveSessionClock(now, options)) {
    const todayYmd = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(now);
    const todayBars = filterStock1DLiveSessionPointsByTimeWindow(
      points,
      todayYmd,
      timeZone,
      now,
      { liveSessionMinute: false },
    );
    // Holiday / stale payload: clock says live but bars are from the prior session.
    if (points.length >= 2 && todayBars.length < 2) {
      return (
        lastUsRegularSessionYmdFromPoints(points, timeZone) ??
        stock1DLiveSessionYmd(points, timeZone) ??
        todayYmd
      );
    }
    return todayYmd;
  }
  return lastUsRegularSessionYmdFromPoints(points, timeZone) ?? stock1DLiveSessionYmd(points, timeZone);
}

export function filterStock1DLiveSessionPoints(
  points: readonly StockChartPoint[],
  sessionYmd: string,
  timeZone: string,
  now: Date = new Date(),
  options?: Stock1DLiveSessionChartOptions,
): StockChartPoint[] {
  const open = usSessionWallClockUnix(sessionYmd, 9, 30, timeZone);
  const endSec = stock1DSessionEndSec(sessionYmd, timeZone, now, options);

  return points.filter((p) => {
    if (typeof p.time !== "number" || !Number.isFinite(p.time)) return false;
    if (p.time < open || p.time > endSec) return false;
    return usSessionYmdFromUnixSeconds(p.time) === sessionYmd;
  });
}

/** Session window filter without `sessionDate` — catches bars when metadata is stale. */
export function filterStock1DLiveSessionPointsByTimeWindow(
  points: readonly StockChartPoint[],
  sessionYmd: string,
  timeZone: string = STOCK_1D_LIVE_SESSION_TZ,
  now: Date = new Date(),
  options?: Stock1DLiveSessionChartOptions,
): StockChartPoint[] {
  const open = usSessionWallClockUnix(sessionYmd, 9, 30, timeZone);
  const endSec = stock1DSessionEndSec(sessionYmd, timeZone, now, options);

  return points.filter((p) => {
    if (typeof p.time !== "number" || !Number.isFinite(p.time) || !Number.isFinite(p.value)) return false;
    return p.time >= open && p.time <= endSec;
  });
}

function collectStock1DLiveSessionPostMarketSourcePoints(
  points: readonly StockChartPoint[],
  sessionYmd: string,
  timeZone: string,
  now: Date,
): StockChartPoint[] {
  const { regularClose, extendedClose } = stock1DLiveSessionExtendedWallClockBounds(sessionYmd, timeZone);
  const nowSec = Math.floor(now.getTime() / 1000);
  const endSec = getUsEquityMarketSession(now) === "post" ? Math.min(nowSec, extendedClose) : extendedClose;

  return points
    .filter((p) => {
      if (typeof p.time !== "number" || !Number.isFinite(p.time) || !Number.isFinite(p.value)) return false;
      const ymd = p.sessionDate?.trim() || usSessionYmdFromUnixSeconds(p.time);
      return ymd === sessionYmd && p.time > regularClose && p.time <= endSec;
    })
    .sort((a, b) => a.time - b.time);
}

/** Resample post-market bars from the 16:00 close anchor through 20:00 ET (or now during post). */
export function resampleStock1DLiveSessionExtendedSegment(
  points: readonly StockChartPoint[],
  sessionYmd: string,
  timeZone: string,
  anchorValue: number,
  now: Date = new Date(),
): StockChartPoint[] {
  const { regularClose, extendedClose } = stock1DLiveSessionExtendedWallClockBounds(sessionYmd, timeZone);
  const nowSec = Math.floor(now.getTime() / 1000);
  const endSec = getUsEquityMarketSession(now) === "post" ? Math.min(nowSec, extendedClose) : extendedClose;
  if (endSec <= regularClose || !Number.isFinite(anchorValue)) return [];

  const interval = STOCK_1D_LIVE_SESSION_BAR_INTERVAL_SEC;
  const sorted = points
    .filter(
      (p) =>
        typeof p.time === "number" &&
        Number.isFinite(p.time) &&
        Number.isFinite(p.value) &&
        p.time > regularClose &&
        p.time <= endSec,
    )
    .sort((a, b) => a.time - b.time);

  if (!sorted.length) return [];

  const out: StockChartPoint[] = [];
  for (let bucketTime = regularClose; bucketTime <= endSec; bucketTime += interval) {
    let value = anchorValue;
    for (const p of sorted) {
      if (p.time <= bucketTime) value = p.value;
      else break;
    }
    out.push({ time: bucketTime, value, sessionDate: sessionYmd, timeZone });
  }

  if (out.length && endSec > out[out.length - 1]!.time) {
    let tailValue = out[out.length - 1]!.value;
    for (const p of sorted) {
      if (p.time <= endSec) tailValue = p.value;
      else break;
    }
    out.push({ time: endSec, value: tailValue, sessionDate: sessionYmd, timeZone });
  }

  return out;
}

function buildMinimalExtendedSegmentFromSpot(
  sessionYmd: string,
  timeZone: string,
  closeValue: number,
  extendedSpotUsd: number,
  now: Date,
  tailTimeUnix?: number,
): StockChartPoint[] {
  const { regularClose, extendedClose } = stock1DLiveSessionExtendedWallClockBounds(sessionYmd, timeZone);
  const nowSec = Math.floor(now.getTime() / 1000);
  const endSec = Math.min(
    tailTimeUnix != null && Number.isFinite(tailTimeUnix) ? tailTimeUnix : nowSec,
    extendedClose,
  );
  if (endSec <= regularClose) return [];
  return resampleStock1DLiveSessionExtendedSegment(
    [
      { time: endSec, value: extendedSpotUsd, sessionDate: sessionYmd, timeZone },
    ],
    sessionYmd,
    timeZone,
    closeValue,
    now,
  );
}

/** Pin extended-hours tail at a fixed provider timestamp (frozen post quote). */
export function appendExtendedTailAtTime(
  extendedPoints: StockChartPoint[],
  tailValue: number,
  sessionYmd: string,
  timeZone: string,
  tailTimeUnix: number,
): StockChartPoint[] {
  if (!Number.isFinite(tailValue) || !Number.isFinite(tailTimeUnix)) return extendedPoints;

  const { regularClose, extendedClose } = stock1DLiveSessionExtendedWallClockBounds(sessionYmd, timeZone);
  const tailTime = Math.min(Math.max(tailTimeUnix, regularClose), extendedClose);
  if (tailTime <= regularClose) return extendedPoints;

  const tailPoint: StockChartPoint = {
    time: tailTime,
    value: tailValue,
    sessionDate: sessionYmd,
    timeZone,
  };

  const sorted = [...extendedPoints]
    .filter(
      (p) =>
        typeof p.time === "number" &&
        Number.isFinite(p.time) &&
        Number.isFinite(p.value) &&
        p.time >= regularClose &&
        p.time <= tailTime,
    )
    .sort((a, b) => a.time - b.time);

  if (!sorted.length) return [tailPoint];

  const last = sorted[sorted.length - 1]!;
  if (last.time === tailTime) {
    return [...sorted.slice(0, -1), { ...last, value: tailValue }];
  }
  if (last.time > tailTime) {
    return [...sorted.filter((p) => p.time < tailTime), tailPoint];
  }
  return [...sorted, tailPoint];
}

/** Pin the after-hours tail to the current wall-clock time (never beyond 20:00 ET). */
export function appendLiveSessionExtendedTail(
  extendedPoints: StockChartPoint[],
  tailValue: number,
  sessionYmd: string,
  timeZone: string,
  now: Date,
): StockChartPoint[] {
  if (!Number.isFinite(tailValue)) return extendedPoints;

  const nowSec = Math.floor(now.getTime() / 1000);
  const { regularClose, extendedClose } = stock1DLiveSessionExtendedWallClockBounds(sessionYmd, timeZone);
  const tailTime = Math.min(nowSec, extendedClose);
  if (tailTime <= regularClose) return extendedPoints;

  const tailPoint: StockChartPoint = {
    time: tailTime,
    value: tailValue,
    sessionDate: sessionYmd,
    timeZone,
  };

  const sorted = [...extendedPoints]
    .filter(
      (p) =>
        typeof p.time === "number" &&
        Number.isFinite(p.time) &&
        Number.isFinite(p.value) &&
        p.time >= regularClose &&
        p.time <= tailTime,
    )
    .sort((a, b) => a.time - b.time);

  if (!sorted.length) return [tailPoint];

  const last = sorted[sorted.length - 1]!;
  if (last.time === tailTime) {
    return [...sorted.slice(0, -1), { ...last, value: tailValue }];
  }
  if (last.time > tailTime) {
    return [...sorted.filter((p) => p.time < tailTime), tailPoint];
  }
  return [...sorted, tailPoint];
}

function dropIsolatedLiveTailAnchors(
  points: readonly StockChartPoint[],
  sessionYmd: string,
  timeZone: string,
  now: Date,
  options?: Stock1DLiveSessionChartOptions,
): StockChartPoint[] {
  if (options?.liveSessionMinute !== false && stock1DUsesLiveSessionClock(now, options)) {
    return [...points];
  }
  if (points.length < 2) return [...points];
  const close = usSessionWallClockUnix(sessionYmd, 16, 0, timeZone);
  const nowSec = Math.floor(now.getTime() / 1000);
  const endSec = Math.min(nowSec, close);
  const sorted = [...points].sort((a, b) => a.time - b.time);
  const last = sorted[sorted.length - 1]!;
  const prev = sorted[sorted.length - 2]!;
  if (
    last.time >= endSec - STOCK_1D_LIVE_SESSION_MAX_FORWARD_FILL_SEC &&
    last.time - prev.time > STOCK_1D_LIVE_SESSION_SPARSE_BAR_INTERVAL_SEC
  ) {
    return sorted.slice(0, -1);
  }
  return sorted;
}

function collectStock1DLiveSessionSourcePoints(
  points: readonly StockChartPoint[],
  sessionYmd: string,
  timeZone: string,
  now: Date,
  options?: Stock1DLiveSessionChartOptions,
): StockChartPoint[] {
  const byYmd = filterStock1DLiveSessionPoints(points, sessionYmd, timeZone, now, options);
  if (byYmd.length) return dropIsolatedLiveTailAnchors(byYmd, sessionYmd, timeZone, now, options);
  return dropIsolatedLiveTailAnchors(
    filterStock1DLiveSessionPointsByTimeWindow(points, sessionYmd, timeZone, now, options),
    sessionYmd,
    timeZone,
    now,
    options,
  );
}

function sessionSourceStats(
  sorted: readonly StockChartPoint[],
  open: number,
  endSec: number,
): { coverage: number; maxGapSec: number; pointCount: number } {
  if (!sorted.length) {
    return { coverage: 0, maxGapSec: Number.POSITIVE_INFINITY, pointCount: 0 };
  }
  let maxGap = Math.max(0, sorted[0]!.time - open);
  for (let i = 1; i < sorted.length; i++) {
    maxGap = Math.max(maxGap, sorted[i]!.time - sorted[i - 1]!.time);
  }
  const expected = Math.max(
    1,
    Math.floor((endSec - open) / STOCK_1D_LIVE_SESSION_BAR_INTERVAL_SEC) + 1,
  );
  return {
    coverage: sorted.length / expected,
    maxGapSec: maxGap,
    pointCount: sorted.length,
  };
}

function typicalSourceGapSec(sorted: readonly StockChartPoint[]): number {
  if (sorted.length < 2) return Number.POSITIVE_INFINITY;
  const gaps: number[] = [];
  for (let i = 1; i < sorted.length; i++) {
    gaps.push(sorted[i]!.time - sorted[i - 1]!.time);
  }
  gaps.sort((a, b) => a - b);
  return gaps[Math.floor(gaps.length / 2)]!;
}

/** Open + live tail only (no intraday) — forward-fill flatlines until a cliff at the close. */
export function isUltraSparseLiveSessionSource(
  sorted: readonly StockChartPoint[],
  open: number,
  endSec: number,
): boolean {
  if (sorted.length > 8) return false;
  const inSession = sorted.filter((p) => p.time >= open && p.time <= endSec);
  if (inSession.length <= 3) {
    const span = inSession[inSession.length - 1]!.time - inSession[0]!.time;
    return span >= 20 * 60;
  }
  return false;
}

/**
 * Native ~1m intraday — plot as-is (no forward-fill grid).
 * 5m/1h sources must resample onto the 60s grid so every ticker’s 1D looks 1m-aligned.
 */
export function liveSessionSourceIsDenseIntraday(
  sorted: readonly StockChartPoint[],
  open: number,
  endSec: number,
): boolean {
  const inSession = sorted.filter(
    (p) => p.time >= open && p.time <= endSec && Number.isFinite(p.value),
  );
  if (inSession.length < 6) return false;
  // Allow small jitter above 60s; treat ≥2m median gaps as coarse (5m/1h).
  return typicalSourceGapSec(inSession) <= STOCK_1D_LIVE_SESSION_BAR_INTERVAL_SEC * 1.5;
}

function filterLiveSessionWindow(
  sorted: readonly StockChartPoint[],
  sessionYmd: string,
  timeZone: string,
  open: number,
  endSec: number,
): StockChartPoint[] {
  return sorted
    .filter((p) => p.time >= open && p.time <= endSec)
    .map((p) => ({ ...p, sessionDate: sessionYmd, timeZone }));
}

export function resampleStock1DLiveSession(
  points: readonly StockChartPoint[],
  sessionYmd: string,
  timeZone: string,
  openValue: number,
  now: Date = new Date(),
  options?: Stock1DLiveSessionChartOptions,
): StockChartPoint[] {
  const open = usSessionWallClockUnix(sessionYmd, 9, 30, timeZone);
  const endSec = stock1DSessionEndSec(sessionYmd, timeZone, now, options);

  const sorted = points
    .filter(
      (p) =>
        typeof p.time === "number" &&
        Number.isFinite(p.time) &&
        Number.isFinite(p.value) &&
        p.time <= endSec,
    )
    .sort((a, b) => a.time - b.time);

  if (!sorted.length) return [];

  const useLiveMinuteGrid =
    options?.liveSessionMinute !== false && stock1DUsesLiveSessionClock(now, options);

  // Closed / historical: plot native ~1m as-is; upsample coarser EODHD (5m/1h) onto 60s.
  // Live: always rebuild the 60s grid so trailing DB holes step-forward (no diagonal).
  if (
    !useLiveMinuteGrid &&
    (isUltraSparseLiveSessionSource(sorted, open, endSec) ||
      liveSessionSourceIsDenseIntraday(sorted, open, endSec))
  ) {
    return filterLiveSessionWindow(sorted, sessionYmd, timeZone, open, endSec);
  }

  // All stock 1D charts share a 1-minute bucket grid (live WS and closed EODHD).
  const interval = STOCK_1D_LIVE_SESSION_BAR_INTERVAL_SEC;

  const out: StockChartPoint[] = [];
  for (let bucketTime = open; bucketTime <= endSec; bucketTime += interval) {
    let value = openValue;
    // Step-forward at each bucket — never synthesize a diagonal between sparse anchors.
    for (const p of sorted) {
      if (p.time <= bucketTime) value = p.value;
      else break;
    }
    out.push({ time: bucketTime, value, sessionDate: sessionYmd, timeZone });
  }

  if (out.length && endSec > out[out.length - 1]!.time) {
    let tailValue = out[out.length - 1]!.value;
    for (const p of sorted) {
      if (p.time <= endSec) tailValue = p.value;
      else break;
    }
    out.push({ time: endSec, value: tailValue, sessionDate: sessionYmd, timeZone });
  }

  return out;
}

export function resolveSessionOpenAnchorValue(
  points: readonly StockChartPoint[],
  sessionYmd: string,
  timeZone: string,
  liveSpotUsd: number | null | undefined,
  now: Date = new Date(),
  options?: Stock1DLiveSessionChartOptions,
): number | null {
  const open = usSessionWallClockUnix(sessionYmd, 9, 30, timeZone);
  const endSec = stock1DSessionEndSec(sessionYmd, timeZone, now, options);
  const sorted = points
    .filter((p) => typeof p.time === "number" && Number.isFinite(p.time) && Number.isFinite(p.value))
    .sort((a, b) => a.time - b.time);
  const inSession = sorted.filter((p) => p.time >= open && p.time <= endSec);
  const atOpen = inSession.find((p) => p.time === open);
  if (atOpen != null) return atOpen.value;
  if (inSession.length) return inSession[0]!.value;
  const beforeOpen = sorted.filter((p) => p.time < open);
  const lastBefore = beforeOpen[beforeOpen.length - 1];
  if (lastBefore != null) {
    const sameSessionDay = usSessionYmdFromUnixSeconds(lastBefore.time) === sessionYmd;
    if (!stock1DUsesLiveSessionClock(now, options) || sameSessionDay) {
      return lastBefore.value;
    }
  }
  if (liveSpotUsd != null && Number.isFinite(liveSpotUsd) && liveSpotUsd > 0) return liveSpotUsd;
  return sorted.find((p) => Number.isFinite(p.value))?.value ?? null;
}

/** Pin the visible line end to the current wall-clock time (never beyond `now`) during live session. */
export function appendLiveSessionNowTail(
  sessionPoints: StockChartPoint[],
  tailValue: number,
  sessionYmd: string,
  timeZone: string,
  now: Date,
  options?: Stock1DLiveSessionChartOptions,
): StockChartPoint[] {
  if (!Number.isFinite(tailValue)) return sessionPoints;

  const nowSec = Math.floor(now.getTime() / 1000);
  const close = usSessionWallClockUnix(sessionYmd, 16, 0, timeZone);
  const useMinuteTail =
    stock1DUsesLiveSessionClock(now, options) && options?.liveSessionMinute !== false;
  const tailTime = useMinuteTail
    ? Math.min(stock1DLiveSessionMinuteBucketUnix(sessionYmd, nowSec, timeZone), close)
    : stock1DUsesLiveSessionClock(now, options)
      ? Math.min(nowSec, close)
      : close;
  const tailPoint: StockChartPoint = {
    time: tailTime,
    value: tailValue,
    sessionDate: sessionYmd,
    timeZone,
  };

  const sorted = [...sessionPoints]
    .filter(
      (p) =>
        typeof p.time === "number" &&
        Number.isFinite(p.time) &&
        Number.isFinite(p.value) &&
        p.time <= tailTime,
    )
    .sort((a, b) => a.time - b.time);

  if (!sorted.length) return [tailPoint];

  const last = sorted[sorted.length - 1]!;
  if (last.time === tailTime) {
    return [...sorted.slice(0, -1), { ...last, value: tailValue }];
  }
  if (last.time > tailTime) {
    return [...sorted.filter((p) => p.time < tailTime), tailPoint];
  }
  return [...sorted, tailPoint];
}

/** Client tick interval — advances the live 1D tail across minute buckets without an API call. */
export const STOCK_1D_LIVE_SESSION_CLOCK_TICK_MS = 1_000;

/** Merge polled live spot minute closes into provider bars (live wins on the same minute). */
export function mergeLiveSpotMinuteBarsIntoPoints(
  points: readonly StockChartPoint[],
  liveMinuteBars: readonly StockChartPoint[],
): StockChartPoint[] {
  if (!liveMinuteBars.length) return [...points];
  const byTime = new Map<number, StockChartPoint>();
  for (const p of points) {
    if (typeof p.time === "number" && Number.isFinite(p.time) && Number.isFinite(p.value)) {
      byTime.set(p.time, p);
    }
  }
  for (const p of liveMinuteBars) {
    if (typeof p.time === "number" && Number.isFinite(p.time) && Number.isFinite(p.value)) {
      byTime.set(p.time, p);
    }
  }
  return Array.from(byTime.values()).sort((a, b) => a.time - b.time);
}

/** Client live-price poll during regular session — see {@link STOCK_1D_LIVE_PRICE_POLL_MS} in stock-live-poll-intervals. */
export {
  STOCK_1D_LIVE_CHART_POLL_MS,
  STOCK_1D_LIVE_PRICE_POLL_MS,
} from "@/lib/chart/stock-live-poll-intervals";

/** Client poll for non–top-50 1D historical intraday (matches ~15m server cache). */
export const STOCK_1D_INTRADAY_HISTORICAL_POLL_MS = 900_000;

/** Snap wall-clock time to the 9:30-anchored 60s bucket used by {@link resampleStock1DLiveSession}. */
export function stock1DLiveSessionMinuteBucketUnix(
  sessionYmd: string,
  nowSec: number,
  timeZone: string = STOCK_1D_LIVE_SESSION_TZ,
): number {
  const open = usSessionWallClockUnix(sessionYmd, 9, 30, timeZone);
  const close = usSessionWallClockUnix(sessionYmd, 16, 0, timeZone);
  if (nowSec <= open) return open;
  const capped = Math.min(nowSec, close);
  const elapsed = capped - open;
  const bucketIndex = Math.floor(elapsed / STOCK_1D_LIVE_SESSION_BAR_INTERVAL_SEC);
  return open + bucketIndex * STOCK_1D_LIVE_SESSION_BAR_INTERVAL_SEC;
}

/** 1m bucket after the 16:00 regular close through 20:00 ET. */
export function stock1DLiveSessionPostMarketMinuteBucketUnix(
  sessionYmd: string,
  nowSec: number,
  timeZone: string = STOCK_1D_LIVE_SESSION_TZ,
): number {
  const { regularClose, extendedClose } = stock1DLiveSessionExtendedWallClockBounds(sessionYmd, timeZone);
  if (nowSec <= regularClose) return regularClose;
  const capped = Math.min(nowSec, extendedClose);
  const elapsed = capped - regularClose;
  const bucketIndex = Math.ceil(elapsed / STOCK_1D_LIVE_SESSION_BAR_INTERVAL_SEC);
  return regularClose + bucketIndex * STOCK_1D_LIVE_SESSION_BAR_INTERVAL_SEC;
}

/** One minute close from the latest live spot poll. */
export function liveSpotToMinuteBar(
  liveSpotUsd: number,
  sessionYmd: string,
  now: Date = new Date(),
  timeZone: string = STOCK_1D_LIVE_SESSION_TZ,
): StockChartPoint | null {
  if (!Number.isFinite(liveSpotUsd) || liveSpotUsd <= 0) return null;
  const nowSec = Math.floor(now.getTime() / 1000);
  const bucketTime = stock1DLiveSessionMinuteBucketUnix(sessionYmd, nowSec, timeZone);
  return { time: bucketTime, value: liveSpotUsd, sessionDate: sessionYmd, timeZone };
}

/**
 * Crypto-style tip pin: adjust only the final minute bucket from the header live spot.
 * Requires {@link liveQuotedAtSec} (quote data time) — no wall-clock fallback (matches crypto tip).
 *
 * Never span more than {@link STOCK_1D_LIVE_SESSION_MAX_FORWARD_FILL_SEC} from the last real bar —
 * a longer gap means missing minute data; connecting forward draws a false straight chord.
 */
export function pinLiveWsMinuteChartTail(
  points: readonly StockChartPoint[],
  liveSpotUsd: number | null | undefined,
  now: Date = new Date(),
  timeZone: string = STOCK_1D_LIVE_SESSION_TZ,
  liveQuotedAtSec?: number | null,
): StockChartPoint[] {
  if (!points.length) return [...points];
  if (liveSpotUsd == null || !Number.isFinite(liveSpotUsd) || liveSpotUsd <= 0) {
    return [...points];
  }
  if (
    liveQuotedAtSec == null ||
    !Number.isFinite(liveQuotedAtSec) ||
    liveQuotedAtSec <= 0
  ) {
    return [...points];
  }
  if (getUsEquityMarketSession(now) !== "regular") return [...points];

  const nowSec = Math.floor(now.getTime() / 1000);
  const tipSec = Math.floor(liveQuotedAtSec);
  const sessionYmd = usSessionYmdFromUnixSeconds(nowSec);
  const openSec = usSessionWallClockUnix(sessionYmd, 9, 30, timeZone);
  const closeSec = usSessionWallClockUnix(sessionYmd, 16, 0, timeZone);
  if (nowSec < openSec || nowSec > closeSec) return [...points];

  const bucketTime = stock1DLiveSessionMinuteBucketUnix(sessionYmd, tipSec, timeZone);
  const last = points[points.length - 1]!;
  if (bucketTime < last.time) return [...points];

  const gapSec = bucketTime - last.time;
  if (gapSec > STOCK_1D_LIVE_SESSION_MAX_FORWARD_FILL_SEC) {
    return [...points];
  }

  const tail: StockChartPoint = {
    time: bucketTime,
    value: liveSpotUsd,
    sessionDate: sessionYmd,
    timeZone,
  };

  if (last.time === bucketTime) {
    return [...points.slice(0, -1), tail];
  }
  return [...points, tail];
}

/**
 * Post-market tail pin for live WS allowlist tickers.
 * Regular session (≤16:00 ET) is immutable; only append/replace AH minute buckets after the close.
 */
export function pinLiveWsPostMarketChartTail(
  points: readonly StockChartPoint[],
  extendedPrice: number | null | undefined,
  now: Date = new Date(),
  timeZone: string = STOCK_1D_LIVE_SESSION_TZ,
  frozenTailTimeUnix?: number | null,
): StockChartPoint[] {
  if (!points.length) return [...points];
  if (extendedPrice == null || !Number.isFinite(extendedPrice) || extendedPrice <= 0) {
    return [...points];
  }

  const session = getUsEquityMarketSession(now);
  const nowSec = Math.floor(now.getTime() / 1000);
  const sessionYmd = usSessionYmdFromUnixSeconds(nowSec);
  const { regularClose, extendedClose } = stock1DLiveSessionExtendedWallClockBounds(sessionYmd, timeZone);

  const regularOnly = points.filter((p) => p.time <= regularClose);
  if (!regularOnly.length) return [...points];

  let tailTime: number;
  if (session === "post") {
    tailTime = stock1DLiveSessionPostMarketMinuteBucketUnix(sessionYmd, nowSec, timeZone);
  } else if (
    session === "closed" &&
    frozenTailTimeUnix != null &&
    Number.isFinite(frozenTailTimeUnix) &&
    frozenTailTimeUnix > regularClose
  ) {
    tailTime = Math.min(
      stock1DLiveSessionPostMarketMinuteBucketUnix(sessionYmd, frozenTailTimeUnix, timeZone),
      extendedClose,
    );
  } else {
    return [...regularOnly];
  }

  tailTime = Math.min(tailTime, extendedClose);
  if (tailTime <= regularClose) return [...regularOnly];

  const tail: StockChartPoint = {
    time: tailTime,
    value: extendedPrice,
    sessionDate: sessionYmd,
    timeZone,
  };

  const ahPoints = points.filter((p) => p.time > regularClose).sort((a, b) => a.time - b.time);
  const lastAh = ahPoints.at(-1);

  if (lastAh?.time === tailTime) {
    return [...regularOnly, ...ahPoints.slice(0, -1), tail];
  }
  if (!lastAh || lastAh.time < tailTime) {
    return [...regularOnly, ...ahPoints, tail];
  }
  return [...regularOnly, ...ahPoints.filter((p) => p.time < tailTime), tail];
}

/** Merge chart sources by UNIX bucket (later sources win). Client-safe for live minute accumulation. */
export function mergeStockChartPointsByTime(
  sources: readonly (readonly StockChartPoint[])[],
): StockChartPoint[] {
  const byTime = new Map<number, StockChartPoint>();
  for (const points of sources) {
    for (const p of points) {
      if (typeof p.time === "number" && Number.isFinite(p.time) && Number.isFinite(p.value)) {
        byTime.set(p.time, p);
      }
    }
  }
  return Array.from(byTime.values()).sort((a, b) => a.time - b.time);
}

/** Pin the current minute bucket (and series tail) to the latest live spot. */
export function pinLiveSessionChartPointsToSpot(
  points: readonly StockChartPoint[],
  liveSpotUsd: number | null | undefined,
  now: Date = new Date(),
  options?: Stock1DLiveSessionChartOptions,
): StockChartPoint[] {
  if (
    !stock1DUsesLiveSessionClock(now, options) ||
    options?.liveSessionMinute === false ||
    liveSpotUsd == null ||
    !Number.isFinite(liveSpotUsd) ||
    liveSpotUsd <= 0 ||
    !points.length
  ) {
    return [...points];
  }

  const timeZone = STOCK_1D_LIVE_SESSION_TZ;
  const sessionYmd = resolveStock1DLiveSessionYmd(points, timeZone, now, options);
  if (!sessionYmd) return [...points];

  const nowSec = Math.floor(now.getTime() / 1000);
  const bucketTime = stock1DLiveSessionMinuteBucketUnix(sessionYmd, nowSec, timeZone);
  const out = points.map((p) => ({ ...p }));
  let pinned = false;
  for (let i = out.length - 1; i >= 0; i--) {
    if (out[i]!.time === bucketTime) {
      out[i] = { ...out[i]!, value: liveSpotUsd };
      pinned = true;
      break;
    }
  }
  const lastIdx = out.length - 1;
  const last = out[lastIdx]!;
  if (!pinned) {
    const gapSec = bucketTime - last.time;
    if (gapSec > STOCK_1D_LIVE_SESSION_MAX_FORWARD_FILL_SEC) {
      return out.sort((a, b) => a.time - b.time);
    }
    out.push({
      time: bucketTime,
      value: liveSpotUsd,
      sessionDate: sessionYmd,
      timeZone,
    });
  } else if (last.time === bucketTime) {
    out[lastIdx] = { ...last, value: liveSpotUsd };
  } else if (last.time < bucketTime) {
    const gapSec = bucketTime - last.time;
    if (gapSec <= STOCK_1D_LIVE_SESSION_MAX_FORWARD_FILL_SEC) {
      out.push({
        time: bucketTime,
        value: liveSpotUsd,
        sessionDate: sessionYmd,
        timeZone,
      });
    }
  }
  return out.sort((a, b) => a.time - b.time);
}

/** Append or update the current 60s bucket from a live spot poll. */
export function appendLiveSpotMinuteBar(
  points: readonly StockChartPoint[],
  liveSpotUsd: number,
  sessionYmd: string,
  now: Date = new Date(),
): StockChartPoint[] {
  const bar = liveSpotToMinuteBar(liveSpotUsd, sessionYmd, now);
  if (!bar) return [...points];
  return mergeStockChartPointsByTime([points, [bar]]);
}

/** Filter to the session window, resample to 1m, and pin the tail (live spot or prior close). */
export function prepareStock1DLiveSessionChartPoints(
  points: readonly StockChartPoint[],
  liveSpotUsd: number | null | undefined,
  _timeZone?: string,
  now: Date = new Date(),
  extendedSpotUsd?: number | null,
  extendedSpotTimeUnix?: number | null,
  options?: Stock1DLiveSessionChartOptions,
): StockChartPoint[] {
  const timeZone = STOCK_1D_LIVE_SESSION_TZ;
  const session = getUsEquityMarketSession(now);
  const useLiveSpot = stock1DUsesLiveSessionClock(now, options);
  const sessionYmd = resolveStock1DLiveSessionYmd(points, timeZone, now, options);
  if (!sessionYmd) return [...points];

  const sourcePoints = collectStock1DLiveSessionSourcePoints(points, sessionYmd, timeZone, now, options);
  const openValue = resolveSessionOpenAnchorValue(
    points,
    sessionYmd,
    timeZone,
    useLiveSpot ? liveSpotUsd : null,
    now,
    options,
  );
  if (openValue == null || !Number.isFinite(openValue)) {
    return sourcePoints.length ? sourcePoints : [...points];
  }

  if (!sourcePoints.length) {
    const fallbackYmd =
      lastUsRegularSessionYmdFromPoints(points, timeZone) ?? stock1DLiveSessionYmd(points, timeZone);
    if (fallbackYmd) {
      const windowed = filterStock1DLiveSessionPointsByTimeWindow(
        points,
        fallbackYmd,
        timeZone,
        now,
        { liveSessionMinute: false },
      );
      if (windowed.length) return windowed;
    }
    return points.length ? [...points] : [];
  }

  const open = usSessionWallClockUnix(sessionYmd, 9, 30, timeZone);
  const endSec = stock1DSessionEndSec(sessionYmd, timeZone, now, options);
  const sortedSource = [...sourcePoints].sort((a, b) => a.time - b.time);
  const useLiveMinuteGrid = useLiveSpot && options?.liveSessionMinute !== false;

  let resampleInput = sourcePoints;
  if (useLiveMinuteGrid) {
    const openSec = usSessionWallClockUnix(sessionYmd, 9, 30, timeZone);
    const hasOpenBucket = sortedSource.some((p) => p.time === openSec);
    if (!hasOpenBucket) {
      resampleInput = [
        { time: openSec, value: openValue, sessionDate: sessionYmd, timeZone },
        ...sourcePoints,
      ];
    }
  }

  const sessionPoints =
    !useLiveMinuteGrid &&
    (isUltraSparseLiveSessionSource(sortedSource, open, endSec) ||
      liveSessionSourceIsDenseIntraday(sortedSource, open, endSec))
      ? filterLiveSessionWindow(sortedSource, sessionYmd, timeZone, open, endSec)
      : resampleStock1DLiveSession(resampleInput, sessionYmd, timeZone, openValue, now, options);

  if (!sessionPoints.length) {
    return [];
  }

  const lastResampled = sessionPoints[sessionPoints.length - 1]!;
  const tailValue =
    useLiveSpot && liveSpotUsd != null && Number.isFinite(liveSpotUsd) && liveSpotUsd > 0
      ? liveSpotUsd
      : lastResampled.value;

  let regularPoints: StockChartPoint[];
  if (useLiveSpot) {
    regularPoints = appendLiveSessionNowTail(sessionPoints, tailValue, sessionYmd, timeZone, now, options);
  } else {
    const close = usSessionWallClockUnix(sessionYmd, 16, 0, timeZone);
    const trimmed = sessionPoints.filter((p) => p.time <= close);
    if (!trimmed.length) {
      regularPoints = [{ time: close, value: tailValue, sessionDate: sessionYmd, timeZone }];
    } else {
      const last = trimmed[trimmed.length - 1]!;
      regularPoints =
        last.time === close
          ? [...trimmed.slice(0, -1), { ...last, value: tailValue }]
          : [...trimmed, { time: close, value: tailValue, sessionDate: sessionYmd, timeZone }];
    }
  }

  if (!shouldUseStock1DExtendedHoursChart(now)) {
    return pinLiveSessionChartPointsToSpot(regularPoints, liveSpotUsd, now, options);
  }

  const { regularClose } = stock1DLiveSessionExtendedWallClockBounds(sessionYmd, timeZone);
  const closeValue =
    regularPoints.find((p) => p.time === regularClose)?.value ??
    regularPoints.filter((p) => p.time <= regularClose).at(-1)?.value;
  if (closeValue == null || !Number.isFinite(closeValue)) {
    return regularPoints;
  }

  const postSource = collectStock1DLiveSessionPostMarketSourcePoints(points, sessionYmd, timeZone, now);
  let extendedResampled = resampleStock1DLiveSessionExtendedSegment(
    postSource,
    sessionYmd,
    timeZone,
    closeValue,
    now,
  );

  const ethSpot =
    extendedSpotUsd != null && Number.isFinite(extendedSpotUsd) && extendedSpotUsd > 0
      ? extendedSpotUsd
      : null;
  const ethTime =
    extendedSpotTimeUnix != null && Number.isFinite(extendedSpotTimeUnix) && extendedSpotTimeUnix > 0
      ? extendedSpotTimeUnix
      : null;

  if (!extendedResampled.length && ethSpot != null) {
    const tailUnix = session === "post" ? Math.floor(now.getTime() / 1000) : ethTime;
    extendedResampled = buildMinimalExtendedSegmentFromSpot(
      sessionYmd,
      timeZone,
      closeValue,
      ethSpot,
      now,
      tailUnix ?? undefined,
    );
  } else if (ethSpot != null) {
    if (session === "post") {
      extendedResampled = appendLiveSessionExtendedTail(
        extendedResampled,
        ethSpot,
        sessionYmd,
        timeZone,
        now,
      );
    } else if (ethTime != null && ethTime > regularClose) {
      extendedResampled = appendExtendedTailAtTime(
        extendedResampled,
        ethSpot,
        sessionYmd,
        timeZone,
        ethTime,
      );
    }
  }

  const extendedOnly = extendedResampled.filter((p) => p.time > regularClose);
  if (!extendedOnly.length) {
    return regularPoints;
  }

  const regularTrimmed = regularPoints.filter((p) => p.time <= regularClose);
  return [...regularTrimmed, ...extendedOnly];
}

export type Stock1DLiveSessionLinePoint = { time: UTCTimestamp; value?: number };

export type Stock1DLiveSessionValuedPoint = { time: UTCTimestamp; value: number };

/** Pad 9:30 open anchor only — future session slots live on the invisible span series. */
export function padStock1DLiveSessionBaselineData(
  data: Stock1DLiveSessionValuedPoint[],
  sessionYmd: string,
  openValue: number,
  timeZone: string,
): Stock1DLiveSessionValuedPoint[] {
  if (!data.length || !Number.isFinite(openValue)) return data;
  const open = usSessionWallClockUnix(sessionYmd, 9, 30, timeZone) as UTCTimestamp;
  if (data[0]!.time <= open) return data;
  return [{ time: open, value: openValue }, ...data];
}

/** Invisible helper series — full 1-min grid through 16:00 (or 20:00 when extended) for the time scale. */
export function liveSessionSpanWhitespaceData(
  sessionYmd: string,
  timeZone: string,
  extended = false,
): Stock1DLiveSessionLinePoint[] {
  const openSec = usSessionWallClockUnix(sessionYmd, 9, 30, timeZone);
  const closeSec = extended
    ? usSessionWallClockUnix(sessionYmd, STOCK_1D_EXTENDED_CLOSE_HOUR, 0, timeZone)
    : usSessionWallClockUnix(sessionYmd, 16, 0, timeZone);
  const interval = STOCK_1D_LIVE_SESSION_BAR_INTERVAL_SEC;
  const out: Stock1DLiveSessionLinePoint[] = [];
  for (let t = openSec; t <= closeSec; t += interval) {
    out.push({ time: t as UTCTimestamp });
  }
  return out;
}

/**
 * Map valued 1D session points to lightweight-charts line data, inserting whitespace after any
 * gap larger than {@link STOCK_1D_LIVE_SESSION_MAX_FORWARD_FILL_SEC}. Without this, LineSeries
 * draws a straight chord across missing WS/REST minutes (looks like a confident wrong path).
 */
export function stock1DLiveSessionLineDataWithGapBreaks(
  points: readonly { time: number; value: number }[],
  maxConnectGapSec: number = STOCK_1D_LIVE_SESSION_MAX_FORWARD_FILL_SEC,
): Array<{ time: UTCTimestamp; value: number } | { time: UTCTimestamp }> {
  const out: Array<{ time: UTCTimestamp; value: number } | { time: UTCTimestamp }> = [];
  for (let i = 0; i < points.length; i += 1) {
    const cur = points[i]!;
    if (i > 0) {
      const prev = points[i - 1]!;
      const gap = cur.time - prev.time;
      if (gap > maxConnectGapSec) {
        const breakAt = prev.time + STOCK_1D_LIVE_SESSION_BAR_INTERVAL_SEC;
        if (breakAt < cur.time) {
          out.push({ time: breakAt as UTCTimestamp });
        }
      }
    }
    out.push({ time: cur.time as UTCTimestamp, value: cur.value });
  }
  return out;
}

/** Extend 1D intraday series with the latest polled spot at the current wall-clock time. */
export function mergeLiveSpotInto1DSessionPoints(
  points: readonly StockChartPoint[],
  liveSpotUsd: number | null | undefined,
  timeZone: string,
  now: Date = new Date(),
): StockChartPoint[] {
  return prepareStock1DLiveSessionChartPoints(points, liveSpotUsd, timeZone, now);
}

const LIVE_SESSION_RANGE_RETRIES = 24;

export function stock1DLiveSessionWallClockBounds(
  sessionYmd: string,
  timeZone: string,
): { open: number; close: number } {
  return {
    open: usSessionWallClockUnix(sessionYmd, 9, 30, timeZone),
    close: usSessionWallClockUnix(sessionYmd, 16, 0, timeZone),
  };
}

/** Map a session wall-clock unix time to plot X — matches `setVisibleRange(open, close)`. */
export function liveSessionTimeToPlotLeftPx(
  chart: IChartApi,
  unix: number,
  open: number,
  close: number,
): number | null {
  const plotW = chart.timeScale().width();
  if (plotW <= 0 || close <= open) return null;
  const fraction = (unix - open) / (close - open);
  if (!Number.isFinite(fraction)) return null;
  return Math.max(0, Math.min(plotW, fraction * plotW));
}

export function stock1DLiveSessionPlotLeftPx(
  chart: IChartApi,
  unix: number,
  sessionYmd: string,
  timeZone: string,
  extended = false,
): number | null {
  if (extended) {
    const { open, extendedClose } = stock1DLiveSessionExtendedWallClockBounds(sessionYmd, timeZone);
    return liveSessionTimeToPlotLeftPx(chart, unix, open, extendedClose);
  }
  const { open, close } = stock1DLiveSessionWallClockBounds(sessionYmd, timeZone);
  return liveSessionTimeToPlotLeftPx(chart, unix, open, close);
}

export function applyStock1DLiveSessionTimeScale(
  chart: IChartApi,
  sessionYmd: string,
  timeZone: string,
  _logicalPointCount: number,
  onApplied?: () => void,
  extended = false,
): void {
  const { open: from, close: regularClose } = stock1DLiveSessionWallClockBounds(sessionYmd, timeZone);
  const to = extended
    ? stock1DLiveSessionExtendedWallClockBounds(sessionYmd, timeZone).extendedClose
    : regularClose;

  const apply = (attempt = 0) => {
    const ts = chart.timeScale();
    const plotW = ts.width();
    if (plotW < 12 && attempt < LIVE_SESSION_RANGE_RETRIES) {
      requestAnimationFrame(() => apply(attempt + 1));
      return;
    }

    const spanBarCount =
      Math.floor((to - from) / STOCK_1D_LIVE_SESSION_BAR_INTERVAL_SEC) + 1;
    const barSpacing =
      spanBarCount > 1 && plotW > 0 ? plotW / (spanBarCount - 1) : Math.max(0.001, plotW);

    ts.applyOptions({
      fixLeftEdge: true,
      fixRightEdge: false,
      rightOffset: 0,
      lockVisibleTimeRangeOnResize: true,
      shiftVisibleRangeOnNewBar: false,
      allowShiftVisibleRangeOnWhitespaceReplacement: false,
      barSpacing: Math.max(0.001, barSpacing),
      minBarSpacing: 0.001,
    });

    try {
      ts.setVisibleRange({ from: from as UTCTimestamp, to: to as UTCTimestamp });
    } catch {
      if (attempt < LIVE_SESSION_RANGE_RETRIES) {
        requestAnimationFrame(() => apply(attempt + 1));
        return;
      }
    }

    if (onApplied) {
      requestAnimationFrame(() => {
        requestAnimationFrame(onApplied);
      });
    }
  };

  apply();
}

/** Whitespace anchors for the Robinhood-style multi-session axis (4a–8p in pre / completed). */
export function multiSessionSpanWhitespaceData(
  sessionYmd: string,
  timeZone: string = STOCK_1D_LIVE_SESSION_TZ,
): Stock1DLiveSessionLinePoint[] {
  const { start, end } = stock1DMultiSessionWallClockBounds(sessionYmd, timeZone, { now: new Date() });
  const interval = STOCK_1D_LIVE_SESSION_BAR_INTERVAL_SEC;
  const out: Stock1DLiveSessionLinePoint[] = [];
  for (let t = start; t <= end; t += interval) {
    out.push({ time: t as UTCTimestamp });
  }
  return out;
}

/** Pin visible range to the multi-session window (empty future hours stay on the right). */
export function applyStock1DMultiSessionTimeScale(
  chart: IChartApi,
  sessionYmd: string,
  timeZone: string = STOCK_1D_LIVE_SESSION_TZ,
  onApplied?: () => void,
): void {
  const { start: from, end: to } = stock1DMultiSessionWallClockBounds(sessionYmd, timeZone, {
    now: new Date(),
  });

  const apply = (attempt = 0) => {
    const ts = chart.timeScale();
    const plotW = ts.width();
    if (plotW < 12 && attempt < LIVE_SESSION_RANGE_RETRIES) {
      requestAnimationFrame(() => apply(attempt + 1));
      return;
    }

    const spanBarCount =
      Math.floor((to - from) / STOCK_1D_LIVE_SESSION_BAR_INTERVAL_SEC) + 1;
    const barSpacing =
      spanBarCount > 1 && plotW > 0 ? plotW / (spanBarCount - 1) : Math.max(0.001, plotW);

    ts.applyOptions({
      fixLeftEdge: true,
      fixRightEdge: false,
      rightOffset: 0,
      lockVisibleTimeRangeOnResize: true,
      shiftVisibleRangeOnNewBar: false,
      allowShiftVisibleRangeOnWhitespaceReplacement: false,
      barSpacing: Math.max(0.001, barSpacing),
      minBarSpacing: 0.001,
    });

    try {
      ts.setVisibleRange({ from: from as UTCTimestamp, to: to as UTCTimestamp });
    } catch {
      if (attempt < LIVE_SESSION_RANGE_RETRIES) {
        requestAnimationFrame(() => apply(attempt + 1));
        return;
      }
    }

    if (onApplied) {
      requestAnimationFrame(() => {
        requestAnimationFrame(onApplied);
      });
    }
  };

  apply();
}

export function stock1DMultiSessionPlotLeftPx(
  chart: IChartApi,
  unix: number,
  sessionYmd: string,
  timeZone: string = STOCK_1D_LIVE_SESSION_TZ,
): number | null {
  const { start, end } = stock1DMultiSessionWallClockBounds(sessionYmd, timeZone, { now: new Date() });
  return liveSessionTimeToPlotLeftPx(chart, unix, start, end);
}

export { resolveStock1DMultiSessionYmd };

export function fitOverviewChartTimeScale(
  chart: IChartApi,
  containerWidthPx: number,
  logicalPointCount: number,
  ctx: {
    kind: "stock" | "crypto";
    range: StockChartRange;
    points: readonly StockChartPoint[];
    timeZone: string;
    holdingsStyle: boolean;
    liveSessionMinute?: boolean;
  },
  onLiveSessionApplied?: () => void,
): void {
  if (
    !ctx.holdingsStyle &&
    ctx.kind === "stock" &&
    ctx.range === "1D" &&
    stockChartPointsHaveSessionPhases(ctx.points)
  ) {
    const ymd = resolveStock1DMultiSessionYmd(ctx.points);
    applyStock1DMultiSessionTimeScale(chart, ymd, ctx.timeZone, onLiveSessionApplied);
    return;
  }
  if (
    shouldUseStock1DLiveSessionChart(ctx.kind, ctx.range, ctx.points, ctx.holdingsStyle) &&
    !stockChartPointsHaveSessionPhases(ctx.points)
  ) {
    const ymd = resolveStock1DLiveSessionYmd(ctx.points, ctx.timeZone, new Date(), {
      liveSessionMinute: ctx.liveSessionMinute,
    });
    if (ymd) {
      const extended = chartPointsIncludeExtendedHoursSegment(ctx.points, ymd, ctx.timeZone);
      applyStock1DLiveSessionTimeScale(
        chart,
        ymd,
        ctx.timeZone,
        logicalPointCount,
        onLiveSessionApplied,
        extended,
      );
      return;
    }
  }
  // Dense ranges (e.g. crypto/stock ALL with thousands of daily bars) can't fit in the plot
  // width at the default 0.5px min bar spacing, which silently scrolls the earliest history off
  // the left edge. Lower the floor just enough to fit every bar when needed; normal ranges are
  // unaffected because they already need > 0.5px per bar.
  const plotWidthPx = chart.timeScale().width() || containerWidthPx;
  // Divide by point count (not count − 1) so the floor is a hair below what fitContent needs,
  // guaranteeing every bar fits with no clamp-induced left-edge clipping.
  const neededBarSpacing =
    logicalPointCount > 1 && plotWidthPx > 0 ? plotWidthPx / logicalPointCount : 6;
  const minBarSpacing = Math.min(0.5, Math.max(0.02, neededBarSpacing));
  chart.timeScale().applyOptions({
    ...mobileTimeScaleOptions(containerWidthPx),
    lockVisibleTimeRangeOnResize: false,
    barSpacing: 6,
    minBarSpacing,
  });
  fitContentWithMobilePlotGutter(chart, containerWidthPx, logicalPointCount);
}
