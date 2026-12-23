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
const PAD = { top: 12, right: 56, bottom: 26, left: 8 };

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

  const providerX =
    payload.currentFromIndex != null && payload.currentFromIndex >= geo.start && payload.currentFromIndex < geo.end
      ? geo.x(payload.currentFromIndex)
      : null;

  const hi = hover;
  const tip = useMemo(() => {
    if (hi == null) return null;
    const d = series.d[hi]!;
    return {
      d,
      close: series.c[hi]!,
      score: series.s[hi],
      raw: series.r[hi],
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
      className="relative w-full select-none"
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
      {width > 0 ? (
        <svg width={width} height={height} className="block overflow-visible">
          {bands.map((b, k) => (
            <rect key={k} x={b.x0} y={PAD.top} width={Math.max(2, b.x1 - b.x0)} height={geo.plotH} fill={OPPORTUNITY_FILL} />
          ))}
          {yTicks.map((v) => (
            <g key={v}>
              <line x1={PAD.left} x2={PAD.left + geo.plotW} y1={geo.y(v)} y2={geo.y(v)} stroke="var(--fs-stroke)" strokeDasharray="2 4" />
              <text x={width - PAD.right + 8} y={geo.y(v) + 4} className="fill-fg-muted text-[11px] tabular-nums">
                {v === 0 ? "0" : v >= 1000 ? v.toLocaleString("en-US", { maximumFractionDigits: 0 }) : v.toFixed(v < 10 ? 2 : 0)}
              </text>
            </g>
          ))}
          {xTicks.map((i) => (
            <text key={i} x={geo.x(i)} y={height - 6} textAnchor="middle" className="fill-fg-muted text-[11px]">
              {fmtDate(series.d[i]!, "short")}
            </text>
          ))}
          {providerX != null ? (
            <g>
              <line x1={providerX} x2={providerX} y1={PAD.top} y2={PAD.top + geo.plotH} stroke="var(--fs-fg-muted)" strokeDasharray="3 3" opacity={0.6} />
            </g>
          ) : null}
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
              <line x1={geo.x(hi)} x2={geo.x(hi)} y1={PAD.top} y2={PAD.top + geo.plotH} stroke="var(--fs-fg-muted)" strokeWidth={1} opacity={0.5} />
              <circle
                cx={geo.x(hi)}
                cy={geo.y(series.c[hi]!)}
                r={4.5}
                fill={ratingZoneFor(series[key][hi])?.color ?? UNRATED}
                stroke="var(--fs-chart-plot-bg)"
                strokeWidth={2}
              />
            </g>
          ) : null}
        </svg>
      ) : null}

      {tip ? (
        <div
          className={cn(
            "pointer-events-none absolute top-2 z-10 rounded-xl border border-stroke bg-surface p-3 text-[12px] leading-[18px] text-fg shadow-card",
          )}
          style={{
            width: tipW,
            maxHeight: height - 16,
            overflow: "hidden",
            left: Math.min(Math.max(8, tipOnLeft ? tipLeft - 12 - tipW : tipLeft + 12), Math.max(8, width - tipW - 8)),
          }}
          data-testid="rating-chart-tooltip"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold">{fmtDate(tip.d)}</span>
            <span className="tabular-nums text-fg-muted">{fmtPrice(tip.close)}</span>
          </div>
          {tip.score != null ? (
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
              <ZoneChip score={tip.score} />
              {tip.raw != null && tip.raw !== tip.score ? (
                <span className="text-fg-muted">Unconfirmed {tip.raw}</span>
              ) : null}
              {tip.cat != null ? (
                <span className="text-fg-muted">
                  · {RATING_CATEGORY_LABEL[category]} {tip.cat}
                </span>
              ) : null}
            </div>
          ) : tip.priceOnly ? (
            <p className="mt-1.5 text-fg-muted" data-testid="rating-tooltip-price-only">
              Not rated: before Finsepa Rating history. Adjusted close only.
            </p>
          ) : (
            <p className="mt-1.5 text-fg-muted">Not rated on this date (fundamentals snapshot unavailable or older than 35 days).</p>
          )}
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
              <p className={cn("text-fg-muted", height < 320 ? "line-clamp-2" : "line-clamp-4")}>
                {tooltipNarrative(tip.insight, tip.d)}
              </p>
              {tip.insight.market ? <p className="mt-1 text-fg">{tip.insight.market}</p> : null}
              <p className="mt-1 text-[11px] text-fg-muted">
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
