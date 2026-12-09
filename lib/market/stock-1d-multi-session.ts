import {
  STOCK_DISPLAY_TZ,
  usSessionWallClockUnix,
  usSessionYmdFromUnixSeconds,
} from "@/lib/market/chart-timestamp-format";
import type { Stock1DSessionPhase, StockChartPoint } from "@/lib/market/stock-chart-types";
import { resolveLiveTipProvider } from "@/lib/market/live-tip-provider";
import { usesMassiveLiveStockSpot } from "@/lib/market/massive-live-tickers";
import { tiingoSymbolForEquity } from "@/lib/market/tiingo-equity-symbol";
import { usesTiingoLiveStockSpot } from "@/lib/market/tiingo-live-tickers";
import {
  resolveStockDataTicker,
  usesStockFeelTestMultiSessionChart,
} from "@/lib/market/stock-feel-test-aliases";
import {
  getUsEquityMarketSession,
  lastCompletedUsRegularSessionYmd,
  usEquityTodayRegularSessionComplete,
} from "@/lib/market/us-equity-market-session";
import { usesYahooLiveStockSpot } from "@/lib/market/yahoo-live-tickers";

/** Legacy midnight start — retained for callers that force a full calendar-day window. */
export const STOCK_1D_MULTI_SESSION_AXIS_START_HOUR = 0;
export const STOCK_1D_MULTI_SESSION_PRE_START_HOUR = 4;
export const STOCK_1D_MULTI_SESSION_AXIS_END_HOUR = 20;

/** Full slots: 12a · 4a · 8a · 12p · 4p · 8p. Live/completed days drop 12a (start at pre). */
export const STOCK_1D_MULTI_SESSION_AXIS_SLOTS = [
  { hour: 0, minute: 0 },
  { hour: 4, minute: 0 },
  { hour: 8, minute: 0 },
  { hour: 12, minute: 0 },
  { hour: 16, minute: 0 },
  { hour: 20, minute: 0 },
] as const;

/**
 * Use a 4a–8p axis (no empty overnight gutter). US equity prints start at pre-market 4a —
 * keeping 12a–4a during RTH/AH left a blank strip on the left once the market is open.
 */
export function stock1DMultiSessionAxisFromPre(now: Date = new Date()): boolean {
  if (isStock1DMultiSessionShowingCompletedDay(now)) return true;
  const session = getUsEquityMarketSession(now);
  return session === "pre" || session === "regular" || session === "post";
}

/** Bottom-axis slots for the current multi-session mode (default → 4a–8p). */
export function stock1DMultiSessionAxisSlots(
  opts?: { fromPreMarket?: boolean; now?: Date },
): readonly { hour: number; minute: number }[] {
  const fromPre = opts?.fromPreMarket ?? stock1DMultiSessionAxisFromPre(opts?.now ?? new Date());
  if (!fromPre) return STOCK_1D_MULTI_SESSION_AXIS_SLOTS;
  return STOCK_1D_MULTI_SESSION_AXIS_SLOTS.filter((s) => s.hour >= STOCK_1D_MULTI_SESSION_PRE_START_HOUR);
}

/** Temporary overnight/feel test — plain TSLA/JPM use multi-session 1D too. */
const MULTI_SESSION_TEST_UNDERLYINGS = new Set(["TSLA", "JPM"]);

function nyDayMinutes(sec: number): number {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: STOCK_DISPLAY_TZ,
    hour: "numeric",
    minute: "numeric",
    hour12: false,
  });
  const parts = fmt.formatToParts(new Date(sec * 1000));
  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? 0);
  const minute = Number(parts.find((p) => p.type === "minute")?.value ?? 0);
  return hour * 60 + minute;
}

/**
 * Calendar-day session phases on the fixed 12 AM–8 PM axis:
 * overnight 12a–4a · pre 4a–9:30 · regular 9:30–4p · post 4p–8p.
 */
export function classifyStock1DMultiSessionPhase(sec: number): Stock1DSessionPhase | null {
  const mins = nyDayMinutes(sec);
  if (mins >= 0 && mins < 4 * 60) return "overnight";
  if (mins >= 4 * 60 && mins < 9 * 60 + 30) return "pre";
  if (mins >= 9 * 60 + 30 && mins <= 16 * 60) return "regular";
  if (mins > 16 * 60 && mins <= 20 * 60) return "post";
  return null;
}

/** Hover axis copy under the timestamp (Robinhood-style session name). */
export function stock1DSessionPhaseHoverLabel(
  phase: Stock1DSessionPhase | null | undefined,
): string | null {
  switch (phase) {
    case "overnight":
      return "Overnight";
    case "pre":
      return "Pre-market";
    case "regular":
      return "Market open";
    case "post":
      return "After-hours";
    default:
      return null;
  }
}

/** Status dot colors — matches trading-hours hover (green open / orange pre / blue AH). */
export function stock1DSessionPhaseHoverDotClass(
  phase: Stock1DSessionPhase | null | undefined,
): string | null {
  switch (phase) {
    case "overnight":
      return "bg-fg-muted";
    case "pre":
      return "bg-[#EA580C] dark:bg-[var(--fs-orange)]";
    case "post":
      // Prefer theme `bg-accent` so the AH dot always emits (arbitrary blue can get purged).
      return "bg-accent";
    case "regular":
      return "bg-up";
    default:
      return null;
  }
}

/** Solid fill for session dots — inline style so AH blue never depends on Tailwind JIT. */
export function stock1DSessionPhaseHoverDotColor(
  phase: Stock1DSessionPhase | null | undefined,
): string | null {
  switch (phase) {
    case "overnight":
      return "#71717A";
    case "pre":
      return "#EA580C";
    case "post":
      return "#2563EB";
    case "regular":
      return "#16A34A";
    default:
      return null;
  }
}

/** Resolve phase for hover chrome even if the bar omitted `sessionPhase`. */
export function resolveStock1DSessionPhaseForHover(
  point: { time?: number; sessionPhase?: Stock1DSessionPhase | null },
): Stock1DSessionPhase | null {
  if (point.sessionPhase) return point.sessionPhase;
  if (typeof point.time === "number" && Number.isFinite(point.time)) {
    return classifyStock1DMultiSessionPhase(point.time);
  }
  return null;
}

/** First print of a session phase (true open — ignores dim/bright join stubs). */
export function stock1DMultiSessionPhaseOpen(
  points: readonly StockChartPoint[],
  phase: Stock1DSessionPhase,
): number | null {
  for (const p of points) {
    if (p.sessionPhase === phase && typeof p.value === "number" && Number.isFinite(p.value)) {
      return p.value;
    }
  }
  return null;
}

/** Last print of a session phase. */
export function stock1DMultiSessionPhaseLast(
  points: readonly StockChartPoint[],
  phase: Stock1DSessionPhase,
): number | null {
  for (let i = points.length - 1; i >= 0; i--) {
    const p = points[i]!;
    if (p.sessionPhase === phase && typeof p.value === "number" && Number.isFinite(p.value)) {
      return p.value;
    }
  }
  return null;
}

/** First bar of a session phase (for open badge placement). */
export function stock1DMultiSessionPhaseFirstPoint(
  points: readonly StockChartPoint[],
  phase: Stock1DSessionPhase,
): StockChartPoint | null {
  for (const p of points) {
    if (p.sessionPhase === phase && typeof p.value === "number" && Number.isFinite(p.value)) {
      return p;
    }
  }
  return null;
}

/**
 * Robinhood-style calendar-day 1D (12a–8p).
 * Feel-test aliases + plain TSLA/JPM overnight test + env Yahoo/Massive tip allowlists.
 */
export function usesStock1DMultiSessionChart(ticker: string): boolean {
  if (usesStockFeelTestMultiSessionChart(ticker)) return true;
  const underlying = resolveStockDataTicker(ticker);
  if (MULTI_SESSION_TEST_UNDERLYINGS.has(underlying)) return true;
  // Global Tiingo tip → all mapped US equities/ETFs use multi-session 1D (Tiingo 1m bars).
  if (resolveLiveTipProvider(ticker) === "tiingo" && tiingoSymbolForEquity(underlying)) {
    return true;
  }
  // `LIVE_TIP_PROVIDER` only swaps vendor; Yahoo/Massive/Tiingo allowlists still gate surfaces.
  // Cash indices (`.INDX`) are excluded — no real pre/AH tape; index pages stay RTH-only.
  if (/\.INDX$/i.test(underlying) || /\.INDX$/i.test(ticker)) return false;
  if (
    usesYahooLiveStockSpot(ticker) ||
    usesMassiveLiveStockSpot(ticker) ||
    usesTiingoLiveStockSpot(ticker)
  ) {
    return true;
  }
  // IWM (Russell proxy on index cards) may still multi-session via stock/Tiingo gates above —
  // do not treat YAHOO_LIVE_INDICES as multi-session for cash indices.
  return false;
}

/**
 * Which ET calendar day the 1D multi-session chart should show:
 * - Pre / RTH / AH → today (sessions accumulate L→R)
 * - After 8 PM on a trading day → today complete (all 3 sessions)
 * - Overnight / weekend / holiday closed → last completed session (yesterday’s 3 sessions)
 */
export function resolveStock1DMultiSessionDisplayYmd(now: Date = new Date()): string {
  const nowSec = Math.floor(now.getTime() / 1000);
  const todayYmd = usSessionYmdFromUnixSeconds(nowSec);
  const wall = getUsEquityMarketSession(now);
  if (wall === "pre" || wall === "regular" || wall === "post") return todayYmd;
  if (usEquityTodayRegularSessionComplete(now)) return todayYmd;
  return lastCompletedUsRegularSessionYmd(now, STOCK_DISPLAY_TZ);
}

/** True when the chart is a finished day (prior overnight, or after 8 PM ET) — no live tip pin. */
export function isStock1DMultiSessionShowingCompletedDay(now: Date = new Date()): boolean {
  const nowSec = Math.floor(now.getTime() / 1000);
  const todayYmd = usSessionYmdFromUnixSeconds(nowSec);
  const displayYmd = resolveStock1DMultiSessionDisplayYmd(now);
  if (displayYmd !== todayYmd) return true;
  const wall = getUsEquityMarketSession(now);
  // After 8 PM on a trading day: today is the display day but the session is done.
  return wall === "closed" && usEquityTodayRegularSessionComplete(now);
}

export type Stock1DMultiSessionBar = { time: number; value: number };

/** 1m step grid for multi-session 1D (hover + flat line through quiet minutes). */
export const STOCK_1D_MULTI_SESSION_BAR_INTERVAL_SEC = 60;

/**
 * Carry the last print across empty minutes so LineSeries stays horizontal (no diagonal chord)
 * and every minute has a hoverable point. Quiet pre-market / thin AH often has no volume for
 * many minutes — without this, charts jump between sparse Tiingo/Yahoo prints.
 */
export function forwardFillStock1DMultiSessionMinutes(
  points: readonly StockChartPoint[],
  opts?: { throughSec?: number; allowOvernight?: boolean },
): StockChartPoint[] {
  const valued = points
    .filter(
      (p) =>
        typeof p.time === "number" &&
        Number.isFinite(p.time) &&
        Number.isFinite(p.value) &&
        p.value > 0,
    )
    .sort((a, b) => a.time - b.time);
  if (!valued.length) return [];

  const interval = STOCK_1D_MULTI_SESSION_BAR_INTERVAL_SEC;
  const allowOvernight =
    opts?.allowOvernight ?? valued.some((p) => p.sessionPhase === "overnight");
  const first = valued[0]!;
  const lastSrc = valued[valued.length - 1]!;
  const start = Math.floor(first.time / interval) * interval;
  const endLimit =
    opts?.throughSec != null ? Math.max(lastSrc.time, opts.throughSec) : lastSrc.time;
  const end = Math.floor(endLimit / interval) * interval;

  const out: StockChartPoint[] = [];
  for (let bucketTime = start; bucketTime <= end; bucketTime += interval) {
    const phase = classifyStock1DMultiSessionPhase(bucketTime);
    if (!phase) continue;
    if (phase === "overnight" && !allowOvernight) continue;

    let value = first.value;
    let template = first;
    for (const p of valued) {
      if (p.time <= bucketTime) {
        value = p.value;
        template = p;
      } else {
        break;
      }
    }
    out.push({
      time: bucketTime,
      value,
      sessionDate: template.sessionDate,
      timeZone: template.timeZone,
      sessionPhase: phase,
    });
  }
  return out;
}

/**
 * When pre-market (or overnight closed) has no prints yet for the display day — common for cash
 * indices with no Yahoo pre/AH — rebuild as the last completed session day so 1D is not empty.
 */
export function buildStock1DMultiSessionPointsOrLastCompleted(
  bars: readonly Stock1DMultiSessionBar[],
  now: Date,
): StockChartPoint[] {
  const points = buildStock1DMultiSessionPoints(bars, now);
  if (points.length >= 2) return points;
  if (isStock1DMultiSessionShowingCompletedDay(now)) return points;
  const wall = getUsEquityMarketSession(now);
  if (wall !== "pre" && wall !== "closed") return points;
  const completedYmd = lastCompletedUsRegularSessionYmd(now, STOCK_DISPLAY_TZ);
  // After 8 PM ET on that session day → completed-day path (full pre + RTH + AH window).
  const syntheticSec = usSessionWallClockUnix(completedYmd, 20, 5, STOCK_DISPLAY_TZ);
  return buildStock1DMultiSessionPoints(bars, new Date(syntheticSec * 1000));
}

/**
 * Robinhood-style 1D for the display session day.
 * Live (pre/RTH/AH) + completed days → 4a–8p (no empty overnight gutter before prints).
 * Sessions accumulate L→R up to `now` on a forming day.
 */
export function buildStock1DMultiSessionPoints(
  bars: readonly Stock1DMultiSessionBar[],
  now: Date,
): StockChartPoint[] {
  if (!bars.length) return [];
  const nowSec = Math.floor(now.getTime() / 1000);
  const displayYmd = resolveStock1DMultiSessionDisplayYmd(now);
  const todayYmd = usSessionYmdFromUnixSeconds(nowSec);
  const wall = getUsEquityMarketSession(now);
  // `usEquityTodayRegularSessionComplete` is true during RTH/AH — do not use it alone.
  const showingCompletedDay =
    displayYmd !== todayYmd ||
    (wall === "closed" && displayYmd === todayYmd);
  const fromPre = stock1DMultiSessionAxisFromPre(now);
  const { start, end } = stock1DMultiSessionWallClockBounds(displayYmd, STOCK_DISPLAY_TZ, {
    fromPreMarket: fromPre,
    now,
  });

  const out: StockChartPoint[] = [];
  for (const bar of bars) {
    if (bar.time < start || bar.time > end) continue;
    if (usSessionYmdFromUnixSeconds(bar.time) !== displayYmd) continue;
    // Forming day: don't draw future minutes. Completed day: full window through 8 PM.
    if (!showingCompletedDay && bar.time > nowSec) continue;
    const phase = classifyStock1DMultiSessionPhase(bar.time);
    if (!phase) continue;
    // 4a–8p axis: skip empty overnight 12a–4a.
    if (fromPre && phase === "overnight") continue;
    // Progressive: before open, hide RTH/AH placeholders; during pre only pre prints.
    if (!showingCompletedDay && (wall === "pre" || wall === "closed")) {
      if (phase === "regular" || phase === "post") continue;
    }
    out.push({
      time: bar.time,
      value: bar.value,
      sessionDate: displayYmd,
      timeZone: STOCK_DISPLAY_TZ,
      sessionPhase: phase,
    });
  }
  if (!out.length) return [];
  const throughSec = showingCompletedDay ? end : Math.min(nowSec, end);
  return forwardFillStock1DMultiSessionMinutes(out, {
    throughSec,
    allowOvernight: !fromPre && out.some((p) => p.sessionPhase === "overnight"),
  });
}

export function stock1DMultiSessionWallClockBounds(
  sessionYmd: string,
  timeZone: string = STOCK_DISPLAY_TZ,
  opts?: { fromPreMarket?: boolean; now?: Date },
): { start: number; end: number } {
  const fromPre = opts?.fromPreMarket ?? stock1DMultiSessionAxisFromPre(opts?.now ?? new Date());
  const startHour = fromPre
    ? STOCK_1D_MULTI_SESSION_PRE_START_HOUR
    : STOCK_1D_MULTI_SESSION_AXIS_START_HOUR;
  return {
    start: usSessionWallClockUnix(sessionYmd, startHour, 0, timeZone),
    end: usSessionWallClockUnix(sessionYmd, STOCK_1D_MULTI_SESSION_AXIS_END_HOUR, 0, timeZone),
  };
}

export function stockChartPointsHaveSessionPhases(
  points: readonly StockChartPoint[],
): boolean {
  return points.some((p) => p.sessionPhase != null);
}

export function resolveStock1DMultiSessionYmd(
  points: readonly StockChartPoint[],
  now: Date = new Date(),
): string {
  for (let i = points.length - 1; i >= 0; i--) {
    const p = points[i]!;
    const sd = p.sessionDate?.trim();
    if (sd && /^\d{4}-\d{2}-\d{2}$/.test(sd)) return sd;
    if (typeof p.time === "number" && Number.isFinite(p.time)) {
      return usSessionYmdFromUnixSeconds(p.time);
    }
  }
  return resolveStock1DMultiSessionDisplayYmd(now);
}

/**
 * Pin header spot onto the multi-session tip.
 * Forming day → tip at `now` (clamped to 8p). Completed day → sync last print to header AH/pre
 * (Yahoo/Robinhood: tip badge matches the extended-hours header price).
 */
export function mergeLiveSpotIntoMultiSessionPoints(
  points: readonly StockChartPoint[],
  liveSpotUsd: number | null | undefined,
  now: Date = new Date(),
  tipTimeUnix?: number | null,
): StockChartPoint[] {
  if (!points.length) return [];
  if (liveSpotUsd == null || !Number.isFinite(liveSpotUsd) || liveSpotUsd <= 0) {
    return [...points];
  }
  const ymd = resolveStock1DMultiSessionYmd(points, now);
  const completed = isStock1DMultiSessionShowingCompletedDay(now);
  const fromPre = stock1DMultiSessionAxisFromPre(now);
  const { start, end } = stock1DMultiSessionWallClockBounds(ymd, STOCK_DISPLAY_TZ, {
    fromPreMarket: fromPre,
    now,
  });
  const last = points[points.length - 1]!;
  const allowOvernight =
    !fromPre && points.some((p) => p.sessionPhase === "overnight");

  if (completed) {
    let tipSec = last.time;
    if (
      tipTimeUnix != null &&
      Number.isFinite(tipTimeUnix) &&
      tipTimeUnix >= start &&
      tipTimeUnix <= end
    ) {
      tipSec = Math.floor(tipTimeUnix);
    }
    const phase =
      classifyStock1DMultiSessionPhase(tipSec) ?? last.sessionPhase ?? "post";
    const tip: StockChartPoint = {
      time: tipSec,
      value: liveSpotUsd,
      sessionDate: ymd,
      timeZone: STOCK_DISPLAY_TZ,
      sessionPhase: phase,
    };
    const merged = [...points.filter((p) => p.time < tipSec), tip];
    return forwardFillStock1DMultiSessionMinutes(merged, {
      throughSec: tipSec,
      allowOvernight,
    });
  }

  const nowSec = Math.min(Math.floor(now.getTime() / 1000), end);
  const phase = classifyStock1DMultiSessionPhase(nowSec) ?? last.sessionPhase;
  const tip: StockChartPoint = {
    time: nowSec,
    value: liveSpotUsd,
    sessionDate: ymd,
    timeZone: STOCK_DISPLAY_TZ,
    sessionPhase: phase,
  };
  const withoutLastIfSameBucket = points.filter((p) => p.time < nowSec);
  const merged = [...withoutLastIfSameBucket, tip];
  return forwardFillStock1DMultiSessionMinutes(merged, {
    throughSec: nowSec,
    allowOvernight,
  });
}
