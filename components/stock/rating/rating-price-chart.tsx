"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { tooltipNarrative } from "@/lib/finsepa-rating/build";
import { ratingRangeWindow, type RatingRange } from "@/lib/finsepa-rating/history";
import type { RatingFullPayload, RatingInsight } from "@/lib/finsepa-rating/types";
import { ratingZoneFor } from "@/lib/finsepa-rating/zones";
import { cn } from "@/lib/utils";

export type RatingChartCategory = "classic" | "business" | "growth" | "health" | "valuation" | "technicals";
export type RatingChartRange = RatingRange;

export const CATEGORY_KEY: Record<RatingChartCategory, "s" | "b" | "g" | "h" | "p" | "t"> = {
  classic: "s",
  business: "b",
  growth: "g",
  health: "h",
  valuation: "p",
  technicals: "t",
};
export const RATING_CATEGORY_LABEL: Record<RatingChartCategory, string> = {
  classic: "Classic",
  business: "Business",
  growth: "Growth",
  health: "Financial Health",
  valuation: "Valuation",
  technicals: "Technicals",
};

const UNRATED = "#A1A1AA";
const OPPORTUNITY_FILL = "rgba(54, 74, 255, 0.12)";
const EXCEPTIONAL = "#2CD86F";
const BASELINE_DASH_COLOR = "rgba(113, 113, 122, 0.58)";
const PAD = { top: 12, right: 64, bottom: 26, left: 8 };

function fmtDate(ymd: string, style: "short" | "long" = "long"): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  return d.toLocaleDateString(
    "en-US",
    style === "long"
      ? { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }
      : { month: "short", year: "2-digit", timeZone: "UTC" },
  );
}

function fmtPrice(v: number): string {
  return `$${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** Insight version effective at `ymd` (point-in-time). */
export function insightAt(insights: readonly RatingInsight[], ymd: string): RatingInsight | null {
  let lo = 0;
  let hi = insights.length - 1;
  let found: RatingInsight | null = null;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (insights[mid]!.from <= ymd) {
      found = insights[mid]!;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found;
}

function niceTicks(min: number, max: number, count: number): number[] {
  const span = max - min || 1;
  const raw = span / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  const out: number[] = [];
  for (let v = Math.ceil(min / step) * step; v <= max; v += step) out.push(Number(v.toFixed(6)));
  return out;
}

export function RatingPriceChart({
  payload,
  category,
  range,
  focusDate,
  onActiveIndexChange,
  historyCount = 0,
}: {
  payload: RatingFullPayload;
  category: RatingChartCategory;
  range: RatingChartRange;
  /** Leading sessions that are price-only history (before the rating window). */
  historyCount?: number;
  /** When set, the chart opens centered on this date's year (historical deep link). */
  focusDate?: string | null;
  /** Hovered or pinned series index; `null` when nothing is active. */
  onActiveIndexChange?: (index: number | null) => void;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [hover, setHover] = useState<number | null>(null);
  const [pinned, setPinned] = useState(false);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setWidth(Math.round(entry!.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    setHover(null);
    setPinned(false);
  }, [range, category, historyCount]);

  useEffect(() => {
    onActiveIndexChange?.(hover);
  }, [hover, onActiveIndexChange]);

  useEffect(() => {
    if (!focusDate || !width) return;
    const idx = payload.series.d.findIndex((d) => d >= focusDate);
    if (idx >= 0) {
      setHover(idx);
      setPinned(true);
    }
    // Only on first layout for a deep link; range/category changes clear it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusDate, width > 0]);

  const height = width > 0 && width < 640 ? 240 : 320;
  const { series } = payload;
  const key = CATEGORY_KEY[category];

  const window_ = useMemo(() => ratingRangeWindow(series.d, range, focusDate), [series.d, range, focusDate]);

  const geo = useMemo(() => {
    const { start, end } = window_;
    const closes = series.c.slice(start, end);
    let min = Math.min(...closes);
    let max = Math.max(...closes);
    const pad = (max - min) * 0.06 || max * 0.05;
    min -= pad;
    max += pad;
    const plotW = Math.max(1, width - PAD.left - PAD.right);
    const plotH = height - PAD.top - PAD.bottom;
    const count = end - start;
    const x = (i: number) => PAD.left + (count <= 1 ? plotW / 2 : ((i - start) / (count - 1)) * plotW);
    const y = (v: number) => PAD.top + (1 - (v - min) / (max - min)) * plotH;
    return { start, end, min, max, plotW, plotH, x, y, count };
  }, [window_, series.c, width, height]);

  const segments = useMemo(() => {
    if (!width) return [];
    const out: { color: string; d: string }[] = [];
    const scores = series[key];
    let cur: { color: string; pts: string[] } | null = null;
    for (let i = geo.start; i < geo.end; i++) {
      const color = ratingZoneFor(scores[i])?.color ?? UNRATED;
      const pt = `${geo.x(i).toFixed(1)},${geo.y(series.c[i]!).toFixed(1)}`;
      if (!cur || cur.color !== color) {
        if (cur) {
          cur.pts.push(pt);
          out.push({ color: cur.color, d: `M${cur.pts.join("L")}` });
        }
        cur = { color, pts: [pt] };
      } else cur.pts.push(pt);
    }
    if (cur) out.push({ color: cur.color, d: `M${cur.pts.join("L")}` });
    return out;
  }, [geo, series, key, width]);

  const bands = useMemo(() => {
    const out: { x0: number; x1: number }[] = [];
    let s = -1;
    for (let i = geo.start; i <= geo.end; i++) {
      const on = i < geo.end && series.o[i] === 1;
      if (on && s < 0) s = i;
      if (!on && s >= 0) {
        out.push({ x0: geo.x(s), x1: geo.x(Math.min(i, geo.end - 1)) });
        s = -1;
      }
    }
    return out;
  }, [geo, series.o]);

  const markers = useMemo(() => {
    const idx = new Map(series.d.map((d, i) => [d, i]));
    return payload.exceptionalMarkers
      .map((d) => idx.get(d))
      .filter((i): i is number => i != null && i >= geo.start && i < geo.end);
  }, [payload.exceptionalMarkers, series.d, geo.start, geo.end]);

  const yTicks = useMemo(() => niceTicks(geo.min, geo.max, 4), [geo.min, geo.max]);
  const xTicks = useMemo(() => {
    const n = Math.max(2, Math.min(6, Math.floor(geo.plotW / 110)));
    return Array.from({ length: n }, (_, k) => Math.round(geo.start + ((geo.count - 1) * (k + 0.5)) / n));
  }, [geo.plotW, geo.start, geo.count]);

  const indexFromClientX = useCallback(
    (clientX: number) => {
      const el = wrapRef.current;
      if (!el || geo.count < 1) return null;
      const rect = el.getBoundingClientRect();
      const rel = (clientX - rect.left - PAD.left) / geo.plotW;
      return Math.max(geo.start, Math.min(geo.end - 1, Math.round(geo.start + rel * (geo.count - 1))));
    },
    [geo],
  );

  const openPrice = geo.count > 0 ? series.c[geo.start]! : null;
  const openY = openPrice != null ? geo.y(openPrice) : null;
  const lastIdx = geo.count > 0 ? geo.end - 1 : null;
  const lastPrice = lastIdx != null ? series.c[lastIdx]! : null;
  const lastY = lastPrice != null ? geo.y(lastPrice) : null;
  const lastColor = lastIdx != null ? (ratingZoneFor(series[key][lastIdx])?.color ?? UNRATED) : UNRATED;
  const fmtAxisPrice = (v: number) =>
    v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  const hi = hover;
  const tip = useMemo(() => {
    if (hi == null) return null;
    const d = series.d[hi]!;
    return {
      d,
      close: series.c[hi]!,
      score: series.s[hi],
      cat: category === "classic" ? null : series[key][hi],
      opp: series.o[hi] === 1,
      exc: series.x[hi] === 1,
      oppUnavailable: series.s[hi] != null && series.o[hi] === null,
      provider: payload.currentFromIndex != null && hi >= payload.currentFromIndex,
      priceOnly: hi < historyCount,
      insight: series.s[hi] != null ? insightAt(payload.insights, d) : null,
    };
  }, [hi, series, category, key, payload.currentFromIndex, payload.insights, historyCount]);

  const tipLeft = hi != null ? geo.x(hi) : 0;
  const tipOnLeft = tipLeft > width / 2;
  const tipW = Math.min(280, width - 16);

  return (
    <div
      ref={wrapRef}
      className="relative w-full select-none bg-[var(--fs-chart-plot-bg)]"
      style={{ height, touchAction: "pan-y" }}
      onPointerMove={(e) => {
        if (pinned && e.pointerType !== "mouse") return;
        setHover(indexFromClientX(e.clientX));
      }}
      onPointerDown={(e) => {
        setHover(indexFromClientX(e.clientX));
        setPinned(e.pointerType !== "mouse");
      }}
      onPointerLeave={(e) => {
        if (e.pointerType === "mouse") setHover(null);
      }}
      role="img"
      aria-label={`${payload.ticker} price colored by ${RATING_CATEGORY_LABEL[category]} rating`}
    >
      <div className="pointer-events-none absolute inset-0 z-0 chart-plot-dots" aria-hidden />
      {width > 0 ? (
        <svg width={width} height={height} className="relative z-10 block overflow-visible">
          {bands.map((b, k) => (
            <rect key={k} x={b.x0} y={PAD.top} width={Math.max(2, b.x1 - b.x0)} height={geo.plotH} fill={OPPORTUNITY_FILL} />
          ))}
          {openY != null ? (
            <line
              x1={PAD.left}
              x2={PAD.left + geo.plotW}
              y1={openY}
              y2={openY}
              stroke={BASELINE_DASH_COLOR}
              strokeDasharray="5.5 5.5"
              strokeWidth={1}
            />
          ) : null}
          {yTicks.map((v) => (
            <text key={v} x={width - PAD.right + 8} y={geo.y(v) + 4} className="fill-fg-muted text-[11px] tabular-nums">
              {fmtAxisPrice(v)}
            </text>
          ))}
          {hi == null
            ? xTicks.map((i) => (
                <text key={i} x={geo.x(i)} y={height - 6} textAnchor="middle" className="fill-fg-muted text-[11px]">
                  {fmtDate(series.d[i]!, "short")}
                </text>
              ))
            : null}
          {segments.map((s, k) => (
            <path key={k} d={s.d} fill="none" stroke={s.color} strokeWidth={1.75} strokeLinejoin="round" strokeLinecap="round" />
          ))}
          {markers.map((i) => (
            <g key={i} data-testid="rating-exceptional-marker">
              <circle cx={geo.x(i)} cy={geo.y(series.c[i]!)} r={8} fill="var(--fs-chart-plot-bg)" />
              <circle
                cx={geo.x(i)}
                cy={geo.y(series.c[i]!)}
                r={5.5}
                fill={EXCEPTIONAL}
                strokeWidth={2}
                className="stroke-[#11703A] dark:stroke-[#CFF7DE]"
              />
            </g>
          ))}
          {hi != null ? (
            <g>
              <line
                x1={geo.x(hi)}
                x2={geo.x(hi)}
                y1={PAD.top}
                y2={PAD.top + geo.plotH}
                stroke="var(--fs-fg-muted)"
                strokeWidth={1}
                strokeDasharray="3 3"
                opacity={0.55}
              />
              <circle
                cx={geo.x(hi)}
                cy={geo.y(series.c[hi]!)}
                r={5}
                fill="var(--fs-chart-plot-bg)"
                stroke={ratingZoneFor(series[key][hi])?.color ?? UNRATED}
                strokeWidth={2}
              />
            </g>
          ) : null}
        </svg>
      ) : null}

      {width > 0 && hi != null ? (
        <div
          className="pointer-events-none absolute z-[12] bg-[color-mix(in_srgb,var(--fs-chart-plot-bg)_55%,transparent)]"
          style={{ left: geo.x(hi), right: PAD.right, top: PAD.top, height: geo.plotH }}
          aria-hidden
        />
      ) : null}

      {width > 0 && tip && hi != null ? (
        <span
          className="pointer-events-none absolute z-20 -translate-x-1/2 whitespace-nowrap bg-[var(--fs-chart-plot-bg)] px-1.5 text-[11px] font-medium text-fg"
          style={{
            left: Math.min(Math.max(44, geo.x(hi)), width - PAD.right - 44),
            bottom: 4,
          }}
        >
          {fmtDate(tip.d)}
        </span>
      ) : null}

      {width > 0 && openPrice != null && openY != null ? (
        <span
          className="pointer-events-none absolute z-10 inline-block rounded-[6px] bg-stroke px-1.5 py-0.5 text-[11px] font-medium leading-4 tabular-nums text-fg"
          style={{ left: PAD.left, top: Math.max(2, openY - 24) }}
        >
          {fmtPrice(openPrice)}
        </span>
      ) : null}

      {width > 0 && lastPrice != null && lastY != null ? (
        <span
          className="pointer-events-none absolute z-10 inline-block rounded-[4px] px-1.5 py-0.5 text-[11px] font-semibold leading-4 tabular-nums text-[#09090B]"
          style={{ left: width - PAD.right + 4, top: Math.max(2, Math.min(height - PAD.bottom - 20, lastY - 10)), backgroundColor: lastColor }}
        >
          {fmtAxisPrice(lastPrice)}
        </span>
      ) : null}

      {tip && hi != null ? (
        <div
          className={cn(
            "pointer-events-none absolute z-20 rounded-xl border border-stroke bg-surface p-3 text-[12px] leading-[18px] text-fg shadow-card",
          )}
          style={{
            width: tipW,
            left: Math.min(Math.max(8, tipOnLeft ? tipLeft - 14 - tipW : tipLeft + 14), Math.max(8, width - tipW - 8)),
            top: Math.min(Math.max(8, geo.y(tip.close) - 64), Math.max(8, height - PAD.bottom - 160)),
          }}
          data-testid="rating-chart-tooltip"
        >
          <div className="flex items-center gap-3">
            <MiniScoreGauge score={category === "classic" ? tip.score : (tip.cat ?? tip.score)} />
            <div className="min-w-0 flex-1">
              {tip.score != null ? (
                <div
                  className="text-[15px] font-semibold leading-5"
                  style={{ color: ratingZoneFor(category === "classic" ? tip.score : (tip.cat ?? tip.score))?.color }}
                >
                  {ratingZoneFor(category === "classic" ? tip.score : (tip.cat ?? tip.score))?.label ?? "Not rated"}
                </div>
              ) : tip.priceOnly ? (
                <div className="text-[14px] font-semibold leading-5 text-fg-muted" data-testid="rating-tooltip-price-only">
                  Before rating history
                </div>
              ) : (
                <div className="text-[14px] font-semibold leading-5 text-fg-muted">Not rated</div>
              )}
              <div className="mt-0.5 text-[14px] font-medium leading-5 tabular-nums text-fg">{fmtPrice(tip.close)}</div>
              {tip.score != null && tip.cat != null ? (
                <div className="mt-0.5 text-[11px] text-fg-muted">
                  {RATING_CATEGORY_LABEL[category]} {tip.cat}
                </div>
              ) : null}
            </div>
          </div>
          {tip.opp || tip.exc || tip.oppUnavailable ? (
            <div className="mt-1.5 flex gap-1.5">
              {tip.exc ? <Tag className="bg-[#2CD86F]/15 text-[#1F8F4A] dark:text-[#2CD86F]">Exceptional</Tag> : null}
              {tip.opp ? <Tag className="bg-accent/10 text-accent">Opportunity</Tag> : null}
              {tip.oppUnavailable ? (
                <Tag className="border border-dashed border-stroke text-fg-muted">Opportunity n/a</Tag>
              ) : null}
            </div>
          ) : null}
          {tip.insight ? (
            <div className="mt-2 border-t border-stroke pt-2">
              <p className="text-fg-muted">{highlightNumbers(tooltipNarrative(tip.insight, tip.d))}</p>
              {tip.insight.market ? <p className="mt-1 text-fg">{tip.insight.market}</p> : null}
              <p className="mt-2 border-t border-stroke pt-2 text-[11px] text-fg-muted">
                Insight from {fmtDate(tip.insight.from)} · {tip.insight.reasonText}
              </p>
            </div>
          ) : null}
          {tip.provider ? <p className="mt-1 text-[11px] text-fg-muted">Close from current provider data</p> : null}
        </div>
      ) : null}
    </div>
  );
}

const MINI_GAUGE = { r: 20, stroke: 3.6, sweep: 240, segments: 5, gapDeg: 10, cx: 26, cy: 26, w: 52, h: 44 };

function miniGaugeArc(a0Deg: number, a1Deg: number): string {
  const rad = (deg: number) => ((deg - 90) * Math.PI) / 180;
  const pt = (deg: number) => [
    MINI_GAUGE.cx + MINI_GAUGE.r * Math.cos(rad(deg)),
    MINI_GAUGE.cy + MINI_GAUGE.r * Math.sin(rad(deg)),
  ];
  const [x0, y0] = pt(a0Deg);
  const [x1, y1] = pt(a1Deg);
  return `M ${x0.toFixed(2)} ${y0.toFixed(2)} A ${MINI_GAUGE.r} ${MINI_GAUGE.r} 0 ${a1Deg - a0Deg > 180 ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}

function MiniScoreGauge({ score }: { score: number | null }) {
  const zone = ratingZoneFor(score);
  const color = zone?.color ?? null;
  const start = -MINI_GAUGE.sweep / 2;
  const seg = MINI_GAUGE.sweep / MINI_GAUGE.segments;
  const fillTo = start + (Math.max(0, Math.min(100, score ?? 0)) / 100) * MINI_GAUGE.sweep;
  return (
    <svg
      width={MINI_GAUGE.w}
      height={MINI_GAUGE.h}
      viewBox={`0 0 ${MINI_GAUGE.w} ${MINI_GAUGE.h}`}
      style={{ flex: "none", display: "block" }}
      aria-hidden
    >
      {Array.from({ length: MINI_GAUGE.segments }, (_, i) => {
        const a0 = start + i * seg + MINI_GAUGE.gapDeg / 2;
        const a1 = start + (i + 1) * seg - MINI_GAUGE.gapDeg / 2;
        const f1 = Math.min(a1, fillTo);
        return (
          <g key={i}>
            <path d={miniGaugeArc(a0, a1)} fill="none" stroke="var(--fs-fg)" strokeOpacity={0.12} strokeWidth={MINI_GAUGE.stroke} strokeLinecap="round" />
            {color && score != null && f1 > a0 ? (
              <path d={miniGaugeArc(a0, f1)} fill="none" stroke={color} strokeWidth={MINI_GAUGE.stroke} strokeLinecap="round" />
            ) : null}
          </g>
        );
      })}
      <text
        x={MINI_GAUGE.cx}
        y={MINI_GAUGE.cy + 5}
        textAnchor="middle"
        className="text-[15px] font-semibold tabular-nums"
        fill={color ?? "var(--fs-fg-muted)"}
      >
        {score ?? "—"}
      </text>
    </svg>
  );
}

function stripScoreParens(text: string): string {
  return text.replace(
    /\b(Business|Growth|Financial Health|Valuation|Technicals|Strong sell|Sell|Hold|Buy|Strong buy|Poor|Weak|Fair|Strong|Excellent)\s*\((\d+)\)/g,
    "$1 $2",
  );
}

function highlightNumbers(text: string): React.ReactNode {
  const clean = stripScoreParens(text);
  const parts: React.ReactNode[] = [];
  const re = /[+-]?\d+(?:\.\d+)?[%×]?/g;
  let last = 0;
  for (const m of clean.matchAll(re)) {
    const pos = m.index!;
    if (pos > last) parts.push(clean.slice(last, pos));
    parts.push(
      <span key={pos} className="font-medium tabular-nums text-fg">
        {m[0]}
      </span>,
    );
    last = pos + m[0].length;
  }
  if (last < clean.length) parts.push(clean.slice(last));
  return parts;
}

function Tag({ children, className }: { children: React.ReactNode; className?: string }) {
  return <span className={cn("rounded-md px-1.5 py-0.5 text-[11px] font-medium leading-4", className)}>{children}</span>;
}

export function ZoneChip({ score, size = "sm" }: { score: number; size?: "sm" | "md" }) {
  const zone = ratingZoneFor(score);
  if (!zone) return null;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full font-medium tabular-nums",
        size === "md" ? "px-2.5 py-1 text-[13px] leading-5" : "px-2 py-0.5 text-[12px] leading-4",
      )}
      style={{ backgroundColor: `${zone.color}1F`, color: `color-mix(in srgb, ${zone.color} 72%, var(--fs-fg))` }}
    >
      <span className="size-1.5 rounded-full" style={{ backgroundColor: zone.color }} aria-hidden />
      {zone.label} {score}
    </span>
  );
}
