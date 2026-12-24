"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";

import { SegmentedControl } from "@/components/design-system";
import {
  MOBILE_PANEL_CARD_CLASS,
  OVERVIEW_SECTION_TITLE_GAP_CLASS,
  STOCK_OVERVIEW_SECTION_HEADING_CLASS,
} from "@/components/design-system/card-surface-styles";
import { SkeletonBox } from "@/components/markets/skeleton";
import { Spinner, SpinnerLabel } from "@/components/ui/spinner";
import { PATH_ACCOUNT_PLANS } from "@/lib/auth/routes";
import { tooltipNarrative } from "@/lib/finsepa-rating/build";
import { extendRatingSeries, needsRatingHistory } from "@/lib/finsepa-rating/history";
import { createQueuedRevalidator } from "@/lib/finsepa-rating/queued-revalidate";
import { autoRequestRegistry, runAutoRequest } from "@/lib/finsepa-rating/auto-request";
import {
  fetchRating,
  peekRating,
  requestRatingCoverage,
  stockRatingEndpoint,
  type RatingCoverageRequestResult,
} from "@/lib/finsepa-rating/rating-client";
import type {
  RatingDriverCategory,
  RatingDriverMetric,
  RatingFullPayload,
  RatingInsight,
  RatingNotCoveredPayload,
  RatingPayload,
  RatingPriceHistory,
} from "@/lib/finsepa-rating/types";
import { RATING_ZONES, ratingZoneFor } from "@/lib/finsepa-rating/zones";
import { Info, Lock } from "@/lib/icons";
import { cn } from "@/lib/utils";

import { ChartControls } from "../chart-controls";
import {
  CATEGORY_KEY,
  RATING_CATEGORY_LABEL,
  RatingPriceChart,
  type RatingChartCategory,
  type RatingChartRange,
} from "./rating-price-chart";

const CARD = cn(MOBILE_PANEL_CARD_CLASS, "p-4 sm:p-5");

/**
 * Structural layout for the score tabs and unified card, kept self-contained so it does not
 * depend on arbitrary/container Tailwind utilities being present in the route's CSS bundle.
 * Container queries with a viewport fallback for browsers without them.
 */
const RATING_LAYOUT_CSS = `
.fsr-root{container-type:inline-size;display:grid;grid-template-columns:minmax(0,1fr);row-gap:40px}
.fsr-tabs{scrollbar-width:none}
.fsr-tabs::-webkit-scrollbar{display:none}
.fsr-tab{padding-left:10px;padding-right:10px}
.fsr-tab-line{font-size:12px;column-gap:6px}
.fsr-top,.fsr-cats{display:grid;grid-template-columns:minmax(0,1fr);gap:12px;align-items:stretch}
.fsr-top>*,.fsr-cats>*{min-width:0}
.fsr-top>:only-child,.fsr-cats>:last-child:nth-child(odd){grid-column:1/-1}
.fsr-cat{display:flex;flex-direction:column}
.fsr-cat-head{position:relative;display:flex;align-items:center;justify-content:space-between;column-gap:12px}
.fsr-cat-name{display:inline-flex;align-items:center;column-gap:8px;min-width:0}
.fsr-cat-score{display:inline-flex;align-items:baseline;column-gap:8px;flex:none}
.fsr-metrics{margin:12px 0 0;padding:0;list-style:none}
.fsr-metric{display:grid;grid-template-columns:minmax(0,1fr) auto;column-gap:12px;align-items:baseline;padding:8px 0}
.fsr-metric+.fsr-metric{position:relative}
.fsr-metric+.fsr-metric::before,.fsr-dash-top::before{content:"";position:absolute;left:0;right:0;top:0;height:1px;background-image:repeating-linear-gradient(90deg,var(--fs-stroke) 0,var(--fs-stroke) 4px,transparent 4px,transparent 8px)}
.fsr-dash-top{position:relative}
.fsr-metric-name{min-width:0}
.fsr-metric-value{text-align:right;white-space:nowrap}
@container (min-width:64rem){
  .fsr-tab{padding-left:12px;padding-right:12px}
  .fsr-tab-line{font-size:13px;column-gap:8px}
}
@container (min-width:44rem){
  .fsr-top,.fsr-cats{grid-template-columns:repeat(2,minmax(0,1fr))}
}
@supports not (container-type:inline-size){
  @media (min-width:900px){
    .fsr-top,.fsr-cats{grid-template-columns:repeat(2,minmax(0,1fr))}
  }
}
`;
const CARD_TITLE = "text-[14px] font-semibold leading-5 text-fg-muted";

const RANGE_OPTIONS: { value: RatingChartRange; label: string }[] = [
  { value: "1Y", label: "1Y" },
  { value: "3Y", label: "3Y" },
  { value: "5Y", label: "5Y" },
  { value: "10Y", label: "10Y" },
  { value: "ALL", label: "All" },
];
const DEFAULT_RANGE: RatingChartRange = "5Y";

function fmtDate(ymd: string | null | undefined): string {
  if (!ymd) return "—";
  return new Date(`${ymd}T00:00:00Z`).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

type State =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "ok"; payload: RatingPayload }
  | { kind: "unauthorized" }
  | { kind: "error"; message: string };

export function StockRatingTab({
  ticker,
  isActive,
  endpoint,
  focusDate,
  sampleHref = (t) => `/stock/${t}?tab=rating`,
}: {
  ticker: string;
  /** Data is fetched only while the tab is active. */
  isActive: boolean;
  /** Override (local harness only). */
  endpoint?: string;
  /** Historical deep link (`?ratingDate=YYYY-MM-DD`). */
  focusDate?: string | null;
  sampleHref?: (ticker: string) => string;
}) {
  const url = endpoint ?? stockRatingEndpoint(ticker);
  const [state, setState] = useState<State>(() => {
    const cached = peekRating(url);
    return cached ? { kind: "ok", payload: cached } : { kind: "idle" };
  });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const cached = peekRating(url);
    setState(cached ? { kind: "ok", payload: cached } : { kind: "idle" });
  }, [url]);

  const needsFetch = state.kind === "idle" || state.kind === "loading";
  useEffect(() => {
    if (!isActive || !needsFetch) return;
    const ctrl = new AbortController();
    setState({ kind: "loading" });
    fetchRating(url, ctrl.signal)
      .then((r) => {
        if (r.kind === "ok") setState({ kind: "ok", payload: r.payload });
        else if (r.kind === "unauthorized") setState({ kind: "unauthorized" });
        else setState({ kind: "error", message: r.message });
      })
      .catch(() => {
        /* aborted */
      });
    return () => ctrl.abort();
  }, [isActive, url, attempt, needsFetch]);

  const [requested, setRequested] = useState(false);
  useEffect(() => setRequested(false), [url]);
  const queued =
    state.kind === "ok" && state.payload.access === "not_covered" && (state.payload.request?.status === "queued" || requested);
  useEffect(() => {
    if (!isActive || !queued) return;
    const ctrl = new AbortController();
    const revalidator = createQueuedRevalidator({
      check: async () => {
        const r = await fetchRating(url, ctrl.signal);
        if (r.kind !== "ok") return "pending";
        if (r.payload.access === "not_covered" && r.payload.request?.status === "queued") return "pending";
        setRequested(false);
        setState({ kind: "ok", payload: r.payload });
        return "done";
      },
      isVisible: () => document.visibilityState === "visible",
      setTimer: (fn, ms) => window.setTimeout(fn, ms),
      clearTimer: (id) => window.clearTimeout(id as number),
      now: () => Date.now(),
    });
    const wake = () => {
      if (document.visibilityState === "visible") revalidator.wake();
    };
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("focus", wake);
    revalidator.start();
    return () => {
      revalidator.stop();
      ctrl.abort();
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("focus", wake);
    };
  }, [isActive, queued, url]);

  if (state.kind === "idle" || state.kind === "loading") return <RatingTabSkeleton />;
  if (state.kind === "unauthorized") {
    return <Notice title="Sign in to see Finsepa Rating" body="Ratings are available to signed-in members." />;
  }
  if (state.kind === "error") {
    return (
      <Notice
        title="Rating couldn't load"
        body={state.message}
        action={
          <button
            type="button"
            onClick={() => {
              setState({ kind: "idle" });
              setAttempt((a) => a + 1);
            }}
            className="inline-flex h-9 items-center rounded-full border border-stroke bg-surface px-4 text-[14px] font-medium text-fg hover:bg-surface-muted"
          >
            Try again
          </button>
        }
      />
    );
  }
  const p = state.payload;
  if (p.access === "locked") return <LockedRating ticker={p.ticker} samples={p.samples} sampleHref={sampleHref} />;
  if (p.access === "not_covered") {
    return (
      <NotCovered
        ticker={p.ticker}
        samples={p.samples}
        sampleHref={sampleHref}
        request={p.request}
        endpoint={url}
        auto={isActive}
        onRequestResult={(status) => {
          if (status === "queued" || status === "already_queued") setRequested(true);
          else if (status === "covered") {
            setState({ kind: "idle" });
            setAttempt((a) => a + 1);
          }
        }}
      />
    );
  }
  return <RatingFull payload={p} focusDate={focusDate ?? null} historyEndpoint={withHistoryParam(url)} />;
}

function withHistoryParam(url: string): string {
  return `${url}${url.includes("?") ? "&" : "?"}history=1`;
}

function RatingFull({
  payload,
  focusDate,
  historyEndpoint,
}: {
  payload: RatingFullPayload;
  focusDate: string | null;
  historyEndpoint: string;
}) {
  const [category, setCategory] = useState<RatingChartCategory>("classic");
  const [range, setRange] = useState<RatingChartRange>(focusDate ? "1Y" : DEFAULT_RANGE);
  const [focus, setFocus] = useState<string | null>(focusDate);
  const [history, setHistory] = useState<RatingPriceHistory | null>(() => {
    const cached = peekRating(historyEndpoint);
    return cached?.access === "full" ? (cached.history ?? null) : null;
  });
  const [historyDone, setHistoryDone] = useState(history != null);
  const historyLoading = !historyDone && needsRatingHistory(payload, range);
  useEffect(() => {
    if (!historyLoading) return;
    const ctrl = new AbortController();
    fetchRating(historyEndpoint, ctrl.signal)
      .then((r) => {
        if (r.kind === "ok" && r.payload.access === "full") setHistory(r.payload.history ?? null);
        setHistoryDone(true);
      })
      .catch(() => {
        /* aborted */
      });
    return () => ctrl.abort();
  }, [historyLoading, historyEndpoint]);
  const { payload: chartPayload, historyCount } = useMemo(() => extendRatingSeries(payload, history), [payload, history]);
  const latestInsight = payload.currentInsight ?? null;
  const cur = payload.current;
  const insightLists =
    latestInsight && cur
      ? [
          { title: "Strengths", tone: "up" as const, items: latestInsight.strengths },
          { title: "Risks", tone: "down" as const, items: latestInsight.risks },
        ].filter((l) => l.items.length)
      : [];
  const changeRange = (r: RatingChartRange) => {
    setRange(r);
    setFocus(null);
  };

  return (
    <div className="fsr-root grid w-full min-w-0 grid-cols-1 gap-10" data-testid="finsepa-rating">
      <style>{RATING_LAYOUT_CSS}</style>
      <section className="min-w-0" aria-label="Rating history chart">
        <div className="mb-3 sm:hidden">
          <ScoreHeader payload={chartPayload} category={category} index={null} />
        </div>

        <ChartControls
          activeRange="1Y"
          onRangeChange={() => {}}
          titleSlot={
            <div className="hidden sm:block">
              <ScoreHeader payload={chartPayload} category={category} index={null} />
            </div>
          }
          rangeSlot={
            <SegmentedControl
              options={RANGE_OPTIONS}
              value={range}
              onChange={changeRange}
              size="sm"
              aria-label="Chart time range"
              className="min-w-min flex-nowrap"
            />
          }
          mobileRangeSlot={
            <SegmentedControl
              options={RANGE_OPTIONS}
              value={range}
              onChange={changeRange}
              size="sm"
              fullWidth
              aria-label="Chart time range"
              className="min-w-0 flex-1"
            />
          }
        >
          <div className="relative">
            <RatingPriceChart
              payload={chartPayload}
              category={category}
              range={range}
              focusDate={focus}
              historyCount={historyCount}
            />
            {historyLoading ? (
              <div className="pointer-events-none absolute left-3 top-3" data-testid="rating-history-loading">
                <Spinner className="size-4 text-[#71717A]" />
              </div>
            ) : null}
          </div>
        </ChartControls>

        <CategoryScoreTabs payload={payload} value={category} onChange={setCategory} />
      </section>

      <div className="fsr-top" data-testid="rating-cards">
        <section className={CARD} aria-labelledby="rating-insight-title" data-testid="rating-insight-card">
          <p
            id="rating-insight-title"
            className={CARD_TITLE}
            style={{ display: "inline-flex", alignItems: "center", columnGap: 8 }}
          >
            <RatingFilledIcon kind="insight" />
            <span>
              Insight
              {category !== "classic" ? (
                <span className="font-normal" data-testid="rating-insight-scope">
                  {" "}
                  · Classic rating
                </span>
              ) : null}
            </span>
          </p>
          {latestInsight && cur ? (
            <>
              {payload.asOf.stale && payload.asOf.scored ? (
                <p className="mt-2 text-[13px] leading-5 text-[#B45309] dark:text-[#F5B544]" data-testid="rating-stale-note">
                  Stale: this rating and insight are from the {fmtDate(payload.asOf.scored)} close. Closes through{" "}
                  {fmtDate(payload.asOf.close)} are not scored because the {fmtDate(payload.asOf.fundamentalsMonth)} fundamentals
                  snapshot is older than 35 days.
                </p>
              ) : null}
              <InsightSummary insight={latestInsight} asOf={payload.asOf.scored ?? payload.asOf.close} drivers={payload.drivers} />
            </>
          ) : (
            <p className="mt-2 text-[14px] leading-6 text-fg-muted">
              No rating for the latest close: the archived fundamentals snapshot is older than 35 days.
            </p>
          )}
        </section>

        {insightLists.length ? (
          <section className={CARD} aria-label="Supporting factors" data-testid="rating-insight-facts">
            <div className="space-y-4">
              {insightLists.map((l) => (
                <FactList key={l.title} title={l.title} tone={l.tone} items={l.items} />
              ))}
            </div>
          </section>
        ) : null}
      </div>

      <section aria-labelledby="rating-drivers-title" data-testid="rating-drivers">
        <h3 id="rating-drivers-title" className={cn(OVERVIEW_SECTION_TITLE_GAP_CLASS, STOCK_OVERVIEW_SECTION_HEADING_CLASS)}>
          Category breakdown
        </h3>
        <div className="fsr-cats">
          {payload.drivers.map((c) => (
            <CategoryCard key={c.id} category={c} />
          ))}
        </div>
      </section>

    </div>
  );
}

const zoneText = (color: string) => `color-mix(in srgb, ${color} 80%, var(--fs-fg))`;

const GAUGE_W = 86;
const GAUGE_H = 68;
const GAUGE = { cx: 43, cy: 42, r: 36, stroke: 6, sweep: 240, segments: 5, gapDeg: 13 } as const;

function gaugePoint(deg: number) {
  const a = (deg * Math.PI) / 180;
  return [GAUGE.cx + GAUGE.r * Math.sin(a), GAUGE.cy - GAUGE.r * Math.cos(a)] as const;
}

/** Arc from `a0` to `a1` degrees, measured clockwise from 12 o'clock. */
function gaugeArc(a0: number, a1: number) {
  const [x0, y0] = gaugePoint(a0);
  const [x1, y1] = gaugePoint(a1);
  return `M${x0.toFixed(2)} ${y0.toFixed(2)}A${GAUGE.r} ${GAUGE.r} 0 ${a1 - a0 > 180 ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}

/** Open-bottom 240° arc in five equal segments; fill is proportional to the 0–100 score. */
export function ScoreGauge({ score, color, label }: { score: number | null; color: string | null; label: string }) {
  const start = -GAUGE.sweep / 2;
  const seg = GAUGE.sweep / GAUGE.segments;
  const fillTo = start + (Math.max(0, Math.min(100, score ?? 0)) / 100) * GAUGE.sweep;
  return (
    <svg
      width={GAUGE_W}
      height={GAUGE_H}
      viewBox={`0 0 ${GAUGE_W} ${GAUGE_H}`}
      role="img"
      aria-label={label}
      style={{ flex: "none", display: "block" }}
      data-testid="rating-score-gauge"
    >
      {Array.from({ length: GAUGE.segments }, (_, i) => {
        const a0 = start + i * seg + GAUGE.gapDeg / 2;
        const a1 = start + (i + 1) * seg - GAUGE.gapDeg / 2;
        const f1 = Math.min(a1, fillTo);
        return (
          <g key={i}>
            <path d={gaugeArc(a0, a1)} fill="none" stroke="var(--fs-fg)" strokeOpacity={0.1} strokeWidth={GAUGE.stroke} strokeLinecap="round" />
            {color && score != null && f1 > a0 ? (
              <path
                d={gaugeArc(a0, f1)}
                fill="none"
                stroke={color}
                strokeWidth={GAUGE.stroke}
                strokeLinecap="round"
                data-testid="rating-gauge-fill"
              />
            ) : null}
          </g>
        );
      })}
      <text
        x={GAUGE.cx}
        y={GAUGE.cy + 9}
        textAnchor="middle"
        className="font-semibold tabular-nums"
        style={{
          fontSize: score === 100 ? 22 : 26,
          letterSpacing: "-0.02em",
          fill: color ? zoneText(color) : "var(--fs-fg-muted)",
        }}
        data-testid="rating-score-value"
      >
        {score ?? "—"}
      </text>
    </svg>
  );
}

/** Overview-style headline: the score sits where the price would, following category and hover/pin. */
function ScoreHeader({
  payload,
  category,
  index,
}: {
  payload: RatingFullPayload;
  category: RatingChartCategory;
  index: number | null;
}) {
  const s = payload.series;
  const cur = payload.current;
  const classic = category === "classic";
  let score: number | null;
  let subtitle: string;
  let opp: boolean;
  let exc: boolean;
  let stale = false;
  if (index != null && s.d[index]) {
    score = s[CATEGORY_KEY[category]][index] ?? null;
    subtitle = `${fmtDate(s.d[index]!)}`;
    opp = s.o[index] === 1;
    exc = s.x[index] === 1;
  } else {
    const { close, scored } = payload.asOf;
    score = cur ? (classic ? cur.score : cur.categories[category]) : null;
    stale = payload.asOf.stale;
    subtitle = !stale
      ? `As of ${fmtDate(close)}`
      : scored
        ? `Last scored ${fmtDate(scored)} · price through ${fmtDate(close)}`
        : `Price through ${fmtDate(close)}`;
    opp = !!cur?.opportunity;
    exc = !!cur?.exceptional;
  }
  const zone = ratingZoneFor(score);
  return (
    <div
      className="min-w-0"
      style={{ display: "flex", alignItems: "center", columnGap: 12, minHeight: GAUGE_H }}
      data-testid="rating-score-header"
      aria-live="polite"
    >
      <ScoreGauge
        score={score}
        color={zone?.color ?? null}
        label={`${classic ? "Finsepa Rating" : `${RATING_CATEGORY_LABEL[category]} score`} ${score ?? "not available"}`}
      />
      <div className="min-w-0">
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", columnGap: 6, rowGap: 2 }}>
          <span
            className={cn("text-[17px] font-semibold leading-6", !zone && "text-fg-muted")}
            style={zone ? { color: zoneText(zone.color) } : undefined}
            data-testid="rating-score-zone"
          >
            {zone ? zone.label : "Not rated"}
          </span>
          <RatingKeyPopover />
          {stale ? (
            <span
              className="rounded-md bg-[#F59E0B]/15 px-1.5 py-0.5 text-[11px] font-medium leading-4 text-[#B45309] dark:text-[#F5B544]"
              title="Fundamentals snapshot is older than 35 days, so newer closes are not scored."
              data-testid="rating-stale-badge"
            >
              Stale
            </span>
          ) : null}
          {exc ? (
            <span className="rounded-md bg-[#2CD86F]/15 px-1.5 py-0.5 text-[11px] font-medium leading-4 text-[#1F8F4A] dark:text-[#2CD86F]">
              Exceptional
            </span>
          ) : null}
          {opp ? (
            <span className="rounded-md bg-accent/10 px-1.5 py-0.5 text-[11px] font-medium leading-4 text-accent">
              Opportunity
            </span>
          ) : null}
        </div>
        <p className="text-[12px] leading-4 text-fg-muted" data-testid="rating-score-date">
          {subtitle}
        </p>
      </div>
    </div>
  );
}

const SCORE_TABS: RatingChartCategory[] = ["classic", "business", "growth", "health", "valuation", "technicals"];

/** Single row of category score tabs (latest close) that drives the chart category. Arrow keys move selection. */
function CategoryScoreTabs({
  payload,
  value,
  onChange,
}: {
  payload: RatingFullPayload;
  value: RatingChartCategory;
  onChange: (c: RatingChartCategory) => void;
}) {
  const cur = payload.current;
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const select = (i: number) => {
    const next = (i + SCORE_TABS.length) % SCORE_TABS.length;
    onChange(SCORE_TABS[next]!);
    const el = refs.current[next];
    el?.focus();
    el?.scrollIntoView({ block: "nearest", inline: "nearest" });
  };
  const onKeyDown = (e: React.KeyboardEvent, i: number) => {
    const map: Record<string, number> = {
      ArrowRight: i + 1,
      ArrowDown: i + 1,
      ArrowLeft: i - 1,
      ArrowUp: i - 1,
      Home: 0,
      End: SCORE_TABS.length - 1,
    };
    if (e.key in map) {
      e.preventDefault();
      select(map[e.key]!);
    }
  };
  return (
    <div
      role="radiogroup"
      aria-label={`Rating category, scores as of ${fmtDate(payload.asOf.scored ?? payload.asOf.close)}`}
      className="fsr-tabs mt-4 snap-x py-0.5"
      style={{
        display: "grid",
        gridTemplateColumns: "repeat(6, minmax(140px, 1fr))",
        gap: 8,
        width: "100%",
        overflowX: "auto",
        overscrollBehaviorX: "contain",
      }}
      data-testid="rating-score-tabs"
    >
      {SCORE_TABS.map((id, i) => {
        const score = cur ? (id === "classic" ? cur.score : cur.categories[id]) : null;
        const zone = ratingZoneFor(score);
        const selected = value === id;
        return (
          <button
            key={id}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="radio"
            aria-checked={selected}
            tabIndex={selected ? 0 : -1}
            onClick={(e) => {
              onChange(id);
              e.currentTarget.scrollIntoView({ block: "nearest", inline: "nearest" });
            }}
            onKeyDown={(e) => onKeyDown(e, i)}
            className={cn(
              "fsr-tab min-w-0 snap-start rounded-xl border py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent",
              selected
                ? "border-fg/60 bg-surface-muted shadow-card"
                : "border-stroke bg-transparent hover:bg-surface-muted/60",
            )}
            data-testid={`rating-score-tab-${id}`}
          >
            <span
              className="fsr-tab-line leading-5"
              style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}
            >
              <span className={cn("whitespace-nowrap", selected ? "font-semibold text-fg" : "font-medium text-fg-muted")}>
                {id === "classic" ? "Summary" : id === "health" ? "Health" : RATING_CATEGORY_LABEL[id]}
              </span>
              <span className="shrink-0" style={{ display: "inline-flex", alignItems: "center", columnGap: 8 }}>
                <span className="block h-1 overflow-hidden rounded-full bg-fg/10" style={{ width: 36 }} aria-hidden>
                  <span
                    className="block h-full rounded-full"
                    style={{ width: `${score ?? 0}%`, backgroundColor: zone?.color ?? "#A1A1AA" }}
                  />
                </span>
                <span
                  className={cn("font-semibold tabular-nums", !zone && "text-fg-muted")}
                  style={zone ? { color: zoneText(zone.color) } : undefined}
                >
                  {score ?? "—"}
                </span>
              </span>
            </span>
          </button>
        );
      })}
    </div>
  );
}

function matchInsightMetricKey(before: string, after: string): string | null {
  if (/below their 52-week high/i.test(after)) return "drawdown";
  if (/(?:above|below) their 50-day average/i.test(after)) return "vsMa50";
  if (/(?:above|below) their 200-day average/i.test(after)) return "vsMa200";
  if (/s&p 500/i.test(before)) return null;
  if (/net margin/i.test(before)) return "netMargin";
  if (/operating margin/i.test(before)) return "operatingMargin";
  if (/revenue/i.test(before)) return "revenueGrowth";
  if (/\beps\b/i.test(before)) return "epsGrowth";
  if (/fcf yield/i.test(before)) return "fcfYield";
  if (/\broce\b/i.test(before)) return "roce";
  if (/book value/i.test(before)) return "bookValueGrowth";
  if (/equity\s*\/\s*assets/i.test(before)) return "equityToAssets";
  if (/cash\s*\/\s*assets/i.test(before)) return "cashToAssets";
  if (/\bp\/e\b/i.test(before)) return "pe";
  if (/\bp\/b\b/i.test(before)) return "pb";
  if (/\bp\/s\b/i.test(before)) return "ps";
  if (/current ratio/i.test(before)) return "currentRatio";
  return null;
}

export type InsightTextPart = { text: string; colorZone?: RatingDriverMetric["colorZone"]; metricKey?: string };

/** Splits an insight narrative so inline metric values (%, ×, rank %), category scores, and the rating band/score carry their zone color. */
export function splitInsightPercentages(text: string, drivers: readonly RatingDriverCategory[]): InsightTextPart[] {
  const zoneByKey = new Map<string, RatingDriverMetric["colorZone"]>();
  for (const c of drivers) for (const m of c.metrics) zoneByKey.set(m.key, m.colorZone);
  const parts: InsightTextPart[] = [];
  const re =
    /(?:[+-]?\d+(?:\.\d+)?[%×])|(?:(?:Business|Growth|Financial Health|Valuation|Technicals)\s*\(\d+\))|(?:(?:Strong sell|Sell|Hold|Buy|Strong buy|Poor|Weak|Fair|Strong|Excellent)\s*\(\d+\))/g;
  let lastIndex = 0;
  let lastKey: string | null = null;
  for (const match of text.matchAll(re)) {
    const pos = match.index!;
    const tok = match[0];
    if (pos > lastIndex) parts.push({ text: text.slice(lastIndex, pos) });
    const before = text.slice(lastIndex, pos);
    const numParen = tok.match(/^(.+\()(\d+)(\))$/);
    if (numParen) {
      const score = Number(numParen[2]);
      const zone = ratingZoneFor(score)?.id;
      const isRating = /Finsepa Rating at\s+$/i.test(before);
      if (zone && isRating) {
        parts.push({ text: tok, colorZone: zone, metricKey: "rating" });
      } else if (zone) {
        parts.push({ text: numParen[1]! });
        parts.push({ text: numParen[2]!, colorZone: zone, metricKey: "category" });
        parts.push({ text: numParen[3]! });
      } else {
        parts.push({ text: tok });
      }
      lastIndex = pos + tok.length;
      continue;
    }
    const nextPct = text.indexOf("%", pos + tok.length);
    const afterEnd = nextPct < 0 ? pos + tok.length + 40 : Math.min(nextPct, pos + tok.length + 40);
    const after = text.slice(pos + tok.length, afterEnd);
    const isRank = tok.endsWith("%") && /\(\s*(?:top|bottom)\s+$/i.test(before) && /^\s+of covered stocks\)/i.test(after);
    const key: string | null = isRank ? lastKey : matchInsightMetricKey(before, after);
    if (!isRank) lastKey = key;
    const colorZone = key ? zoneByKey.get(key) : undefined;
    parts.push(colorZone ? { text: tok, colorZone, metricKey: key! } : { text: tok });
    lastIndex = pos + tok.length;
  }
  if (lastIndex < text.length) parts.push({ text: text.slice(lastIndex) });
  return parts;
}

function highlightNarrativeNumbers(text: string, colorRating = false): React.ReactNode {
  const clean = text.replace(
    /\b(Business|Growth|Financial Health|Valuation|Technicals|Strong sell|Sell|Hold|Buy|Strong buy|Poor|Weak|Fair|Strong|Excellent)\s*\((\d+)\)/g,
    "$1 $2",
  );
  const parts: React.ReactNode[] = [];
  const re = colorRating
    ? /(?:(?:Strong sell|Sell|Hold|Buy|Strong buy|Poor|Weak|Fair|Strong|Excellent)\s+\d+)|(?:[+-]?\d+(?:\.\d+)?[%×]?)/g
    : /[+-]?\d+(?:\.\d+)?[%×]?/g;
  let last = 0;
  for (const m of clean.matchAll(re)) {
    const pos = m.index!;
    if (pos > last) parts.push(clean.slice(last, pos));
    const tok = m[0];
    const ratingMatch = colorRating ? tok.match(/(\d+)$/) : null;
    if (colorRating && /[A-Za-z]/.test(tok) && ratingMatch) {
      const zone = ratingZoneFor(Number(ratingMatch[1]));
      parts.push(
        <span
          key={pos}
          className="font-semibold tabular-nums"
          style={zone ? { color: zoneText(zone.color) } : undefined}
        >
          {tok}
        </span>,
      );
    } else {
      parts.push(
        <span key={pos} className="font-medium tabular-nums text-fg">
          {tok}
        </span>,
      );
    }
    last = pos + tok.length;
  }
  if (last < clean.length) parts.push(clean.slice(last));
  return parts;
}

function InsightSummary({
  insight,
  asOf,
}: {
  insight: RatingInsight;
  asOf: string;
  drivers: readonly RatingDriverCategory[];
}) {
  const narrative = tooltipNarrative({ ...insight, market: null }, asOf);
  const splitIdx = narrative.indexOf("That leaves the Finsepa Rating at ");
  const body = splitIdx > 0 ? narrative.slice(0, splitIdx).trim() : narrative;
  const closing = splitIdx >= 0 ? narrative.slice(splitIdx).trim() : null;
  return (
    <div className="w-full">
      <p className="mt-2 text-[16px] font-semibold leading-6 text-fg">{insight.headline}</p>
      {body ? (
        <p className="fsr-dash-top mt-3 pt-3 text-[14px] leading-[22px] text-fg-muted">
          {highlightNarrativeNumbers(body)}
        </p>
      ) : null}
      {closing ? (
        <p className="fsr-dash-top mt-3 pt-3 text-[14px] leading-[22px] text-fg-muted">
          {highlightNarrativeNumbers(closing, true)}
        </p>
      ) : null}
    </div>
  );
}

function FactList({ title, tone, items }: { title: string; tone: "up" | "down"; items: string[] }) {
  return (
    <div>
      <p className={CARD_TITLE} style={{ display: "inline-flex", alignItems: "center", columnGap: 8 }}>
        <RatingFilledIcon kind={tone === "down" ? "risks" : "strengths"} />
        <span>{title}</span>
      </p>
      <ul className="mt-1.5 space-y-1.5">
        {items.map((t) => (
          <li key={t} className="flex items-start gap-2 text-[14px] leading-[22px] text-fg-muted">
            <span
              className={cn("size-1.5 shrink-0 rounded-full", tone === "up" ? "bg-up" : "bg-down")}
              style={{ marginTop: 8 }}
              aria-hidden
            />
            <span>{highlightNarrativeNumbers(t)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Rating color key shown on hover/focus of the discreet info icon. */
function RatingKeyPopover() {
  const [open, setOpen] = useState(false);
  return (
    <span
      className="relative inline-flex"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
      onFocus={() => setOpen(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      <button
        type="button"
        aria-label="Rating colors"
        aria-expanded={open}
        className="inline-flex size-6 items-center justify-center rounded-full text-fg-muted transition-colors hover:bg-surface-muted hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        data-testid="rating-key-button"
      >
        <Info className="size-4" aria-hidden />
      </button>
      {open ? (
        <div
          role="tooltip"
          className="pointer-events-none absolute left-0 top-full z-50 mt-2 w-[200px] rounded-xl border border-stroke bg-surface p-3 text-[12px] leading-4 text-fg shadow-card"
          data-testid="rating-key-popover"
        >
          <ul className="space-y-1.5">
            {RATING_ZONES.map((z) => (
              <li key={z.id} className="flex items-center justify-between gap-3">
                <span className="inline-flex items-center gap-2">
                  <span className="h-0.5 w-4 rounded-full" style={{ backgroundColor: z.color }} aria-hidden />
                  {z.label}
                </span>
                <span className="tabular-nums text-fg-muted">{z.id === "poor" ? "<40" : `${z.min}+`}</span>
              </li>
            ))}
            <li className="inline-flex items-center gap-2 text-fg-muted">
              <span className="h-0.5 w-4 rounded-full bg-[#A1A1AA]" aria-hidden />
              Not rated
            </li>
          </ul>
        </div>
      ) : null}
    </span>
  );
}

/** Monochrome filled 16px icons for the Insight, Risks/Strengths, and Category breakdown headings. */
function RatingFilledIcon({ kind }: { kind: "insight" | "risks" | "strengths" | RatingDriverCategory["id"] }) {
  const props = {
    width: 16,
    height: 16,
    viewBox: "0 0 16 16",
    fill: "currentColor",
    "aria-hidden": true as const,
    className: "shrink-0 text-fg-muted",
    style: { flex: "none", display: "block" } as const,
    "data-testid": `rating-icon-${kind}`,
  };
  switch (kind) {
    case "insight":
      return (
        <svg {...props}>
          <path d="M6.75 1.25c.45 3.1 1.65 4.3 4.75 4.75-3.1.45-4.3 1.65-4.75 4.75-.45-3.1-1.65-4.3-4.75-4.75 3.1-.45 4.3-1.65 4.75-4.75Z" />
          <path d="M12.25 9.25c.25 1.65.85 2.25 2.5 2.5-1.65.25-2.25.85-2.5 2.5-.25-1.65-.85-2.25-2.5-2.5 1.65-.25 2.25-.85 2.5-2.5Z" />
        </svg>
      );
    case "risks":
      return (
        <svg {...props}>
          <path
            fillRule="evenodd"
            clipRule="evenodd"
            d="M6.86 2.57a1.32 1.32 0 0 1 2.28 0l5.15 8.92A1.32 1.32 0 0 1 13.15 13.5H2.85a1.32 1.32 0 0 1-1.14-2.01l5.15-8.92ZM8 5.5a.75.75 0 0 0-.75.75v2.75a.75.75 0 0 0 1.5 0V6.25A.75.75 0 0 0 8 5.5Zm0 5.15a.85.85 0 1 0 0 1.7.85.85 0 0 0 0-1.7Z"
          />
        </svg>
      );
    case "strengths":
      return (
        <svg {...props}>
          <path
            fillRule="evenodd"
            clipRule="evenodd"
            d="M8 1.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13Zm3.03 5.03a.75.75 0 0 0-1.06-1.06L7.25 8.19 6.03 6.97a.75.75 0 0 0-1.06 1.06l1.75 1.75a.75.75 0 0 0 1.06 0l3.25-3.25Z"
          />
        </svg>
      );
    case "business":
      return (
        <svg {...props}>
          <path
            fillRule="evenodd"
            clipRule="evenodd"
            d="M3.5 2A1.5 1.5 0 0 0 2 3.5V14h4v-2.5h4V14h4V3.5A1.5 1.5 0 0 0 12.5 2h-9ZM5 4.75h1.75V6.5H5V4.75Zm4.25 0H11V6.5H9.25V4.75ZM5 8h1.75v1.75H5V8Zm4.25 0H11v1.75H9.25V8Z"
          />
        </svg>
      );
    case "growth":
      return (
        <svg {...props}>
          <rect x="2" y="9.5" width="3" height="4.5" rx="0.9" />
          <rect x="6.5" y="6" width="3" height="8" rx="0.9" />
          <rect x="11" y="2.5" width="3" height="11.5" rx="0.9" />
        </svg>
      );
    case "health":
      return (
        <svg {...props}>
          <path d="M8 1.5 2.5 3.7v4.1c0 3.3 2.35 5.95 5.5 6.7 3.15-.75 5.5-3.4 5.5-6.7V3.7L8 1.5Z" />
        </svg>
      );
    case "valuation":
      return (
        <svg {...props}>
          <path
            fillRule="evenodd"
            clipRule="evenodd"
            d="M2 3.5A1.5 1.5 0 0 1 3.5 2h4.18a1.5 1.5 0 0 1 1.06.44l5.07 5.07a1.5 1.5 0 0 1 0 2.12l-4.18 4.18a1.5 1.5 0 0 1-2.12 0L2.44 8.74A1.5 1.5 0 0 1 2 7.68V3.5Zm3.25 2.75a1 1 0 1 0 0-2 1 1 0 0 0 0 2Z"
          />
        </svg>
      );
    case "technicals":
      return (
        <svg {...props}>
          <rect x="4.5" y="2" width="1.2" height="12" rx="0.6" />
          <rect x="3" y="5" width="4.2" height="5.5" rx="0.9" />
          <rect x="10.3" y="2" width="1.2" height="12" rx="0.6" />
          <rect x="8.8" y="3.8" width="4.2" height="6.2" rx="0.9" />
        </svg>
      );
  }
}

/** Valid value without a stored percentile: neutral, outside the rating palette. */
const UNRANKED_VALUE_COLOR = "#3E7BFA";

export function metricValueStyle(colorZone: RatingDriverMetric["colorZone"]): React.CSSProperties | undefined {
  if (!colorZone) return undefined;
  if (colorZone === "unranked") return { color: zoneText(UNRANKED_VALUE_COLOR) };
  const zone = RATING_ZONES.find((z) => z.id === colorZone);
  return zone ? { color: zoneText(zone.color) } : undefined;
}

/** Always-expanded category card: icon, name, colored score (with zone breakdown on hover), every itemized input. */
function CategoryCard({ category }: { category: RatingDriverCategory }) {
  const zone = ratingZoneFor(category.score);
  return (
    <article className={cn(CARD, "fsr-cat")} aria-labelledby={`rating-cat-${category.id}`} data-testid={`rating-driver-${category.id}`}>
      <div className="fsr-cat-head">
        <span className="fsr-cat-name">
          <RatingFilledIcon kind={category.id} />
          <span id={`rating-cat-${category.id}`} className={cn("truncate", CARD_TITLE)}>
            {category.id === "health" ? "Health" : category.label}
          </span>
        </span>
        <span className="fsr-cat-score group relative">
          <span
            tabIndex={0}
            className={cn(
              "cursor-default rounded text-[18px] font-semibold leading-6 tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-accent",
              !zone && "text-fg-muted",
            )}
            style={zone ? { color: zoneText(zone.color) } : undefined}
            aria-label={`${category.label} score ${category.score ?? "not rated"}${zone ? ` (${zone.label})` : ""}`}
            data-testid={`rating-driver-score-${category.id}`}
          >
            {category.score ?? "—"}
          </span>
          <div
            role="tooltip"
            className="pointer-events-none invisible absolute right-0 top-full z-30 mt-2 w-[188px] rounded-xl border border-stroke bg-surface p-2.5 text-[12px] leading-4 text-fg opacity-0 shadow-card transition-opacity duration-150 group-hover:visible group-hover:opacity-100 group-focus-within:visible group-focus-within:opacity-100"
            data-testid={`rating-driver-score-tooltip-${category.id}`}
          >
            <div className="mb-1.5 flex items-center justify-between gap-2 border-b border-stroke pb-1.5">
              <span className="font-semibold" style={zone ? { color: zoneText(zone.color) } : undefined}>
                {zone?.label ?? "Not rated"}
              </span>
              <span className="tabular-nums text-fg-muted">{category.score != null ? `${category.score} / 100` : "—"}</span>
            </div>
            <ul className="space-y-1">
              {RATING_ZONES.map((z) => {
                const active = zone?.id === z.id;
                return (
                  <li
                    key={z.id}
                    className={cn(
                      "flex items-center justify-between gap-2",
                      active ? "font-semibold text-fg" : "text-fg-muted",
                    )}
                  >
                    <span className="inline-flex items-center gap-2">
                      <span className="h-0.5 w-3.5 rounded-full" style={{ backgroundColor: z.color }} aria-hidden />
                      {z.label}
                    </span>
                    <span className="tabular-nums">{z.id === "poor" ? "<40" : `${z.min}+`}</span>
                  </li>
                );
              })}
            </ul>
          </div>
        </span>
      </div>
      {category.metrics.length === 0 ? (
        <p
          className="mt-3 rounded-lg bg-surface-muted/50 px-3 py-2 text-[12px] leading-[18px] text-fg-muted"
          data-testid={`rating-driver-empty-${category.id}`}
        >
          Score comes from the monthly archive. No inputs are available to list for this category.
        </p>
      ) : (
        <ul className="fsr-metrics" data-testid={`rating-driver-metrics-${category.id}`}>
          {category.metrics.map((m) => (
            <li
              key={m.key}
              className="fsr-metric text-[13px] leading-5"
              data-testid={`rating-metric-${m.key}`}
              data-reconstructed={m.reconstructed ? "" : undefined}
            >
              <span className="fsr-metric-name text-fg">{m.label}</span>
              <span
                className={cn("fsr-metric-value font-medium tabular-nums", !m.colorZone && "text-fg-muted")}
                style={metricValueStyle(m.colorZone)}
                data-color-zone={m.colorZone ?? "missing"}
              >
                {m.display}
              </span>
            </li>
          ))}
        </ul>
      )}
    </article>
  );
}

function SampleLinks({ samples, sampleHref }: { samples: string[]; sampleHref: (t: string) => string }) {
  return (
    <div className="flex flex-wrap justify-center gap-2">
      {samples.map((t) => (
        <Link
          key={t}
          href={sampleHref(t)}
          className="inline-flex h-9 items-center rounded-full border border-stroke bg-surface px-4 text-[14px] font-medium text-fg transition-colors hover:bg-surface-muted"
        >
          {t} rating
        </Link>
      ))}
    </div>
  );
}

/** Decorative preview only — fixed shapes, no rating data reaches the locked view. */
function LockedPreview() {
  const segs = [
    { d: "M0,70 C30,62 60,66 90,55", c: "#E2A336" },
    { d: "M90,55 C120,44 150,40 180,30", c: "#30A46C" },
    { d: "M180,30 C210,24 230,36 260,48", c: "#E2A336" },
    { d: "M260,48 C290,60 310,72 340,66", c: "#F76B15" },
    { d: "M340,66 C370,58 390,40 420,28", c: "#30A46C" },
  ];
  return (
    <svg viewBox="0 0 420 100" className="h-24 w-full max-w-md opacity-60 blur-[1.5px]" aria-hidden>
      <rect x="150" y="0" width="70" height="100" fill="rgba(54,74,255,0.1)" />
      {segs.map((s) => (
        <path key={s.d} d={s.d} fill="none" stroke={s.c} strokeWidth="3" strokeLinecap="round" />
      ))}
    </svg>
  );
}

function LockedRating({
  ticker,
  samples,
  sampleHref,
}: {
  ticker: string;
  samples: string[];
  sampleHref: (t: string) => string;
}) {
  return (
    <div className="w-full min-w-0 space-y-5 pt-1" data-testid="finsepa-rating-locked">
      <div className={cn(CARD, "flex flex-col items-center px-6 py-10 text-center")}>
        <LockedPreview />
        <span className="mt-4 inline-flex size-10 items-center justify-center rounded-full bg-surface-muted text-fg">
          <Lock className="size-5" aria-hidden />
        </span>
        <p className="mt-3 text-[18px] font-semibold leading-7 text-fg">See {ticker}&apos;s rating with Pro</p>
        <p className="mt-1 max-w-md text-[14px] leading-[22px] text-fg-muted">
          A daily score across Business, Growth, Financial Health, Valuation and Technicals, with its full price-colored
          history, Opportunity periods and plain-language drivers. Pro also alerts you when ratings change for stocks
          on your watchlist.
        </p>
        <Link
          href={PATH_ACCOUNT_PLANS}
          className="mt-5 inline-flex h-9 items-center gap-2 rounded-full bg-fg px-4 text-[14px] font-medium text-surface transition-opacity hover:opacity-90"
        >
          Get Pro
        </Link>
        <p className="mt-6 text-[13px] leading-5 text-fg-muted">Your Free plan includes these sample ratings only:</p>
        <div className="mt-2">
          <SampleLinks samples={samples} sampleHref={sampleHref} />
        </div>
      </div>
    </div>
  );
}

function NotCovered({
  ticker,
  samples,
  sampleHref,
  request,
  endpoint,
  onRequestResult,
  auto = false,
}: {
  ticker: string;
  samples: string[];
  sampleHref: (t: string) => string;
  request?: RatingNotCoveredPayload["request"];
  endpoint: string;
  onRequestResult?: (status: RatingCoverageRequestResult) => void;
  /** Rating tab is active: send the automatic request once while the page is visible. */
  auto?: boolean;
}) {
  return (
    <Notice
      title={`${ticker} isn't rated yet`}
      body={
        request
          ? "Finsepa Rating covers major US-listed stocks and adds others on request. As a Pro member, a Preview rating is requested automatically for eligible US-listed common stocks."
          : "Finsepa Rating covers major US-listed stocks and adds others over time. Explore a rated stock:"
      }
      action={
        <div className="flex flex-col items-center gap-3">
          {request ? (
            <RequestPreview key={`${endpoint}:${request.status}`} initial={request.status} endpoint={endpoint} onResult={onRequestResult} auto={auto} />
          ) : null}
          {request ? <p className="text-[13px] leading-5 text-fg-muted">Or explore a rated stock:</p> : null}
          <SampleLinks samples={samples} sampleHref={sampleHref} />
        </div>
      }
    />
  );
}

const REQUEST_MESSAGES: Partial<Record<RatingCoverageRequestResult | "unavailable", string>> = {
  queued: "Rating requested. This page will update automatically when it’s ready.",
  already_queued: "Rating requested. This page will update automatically when it’s ready.",
  covered: "This stock is now rated. Reload to see it.",
  daily_limit: "The daily request limit is reached. Try again tomorrow.",
  queue_full: "Too many pending requests. Try again tomorrow.",
  unavailable: "A Preview rating couldn't be generated for this listing (US listing with verified filings required).",
  error: "The request failed. Try again.",
};

function RequestPreview({
  initial,
  endpoint,
  onResult,
  auto = false,
}: {
  initial: "available" | "queued" | "unavailable";
  endpoint: string;
  onResult?: (status: RatingCoverageRequestResult) => void;
  auto?: boolean;
}) {
  const [status, setStatus] = useState<RatingCoverageRequestResult | "available" | "unavailable">(initial);
  const [busy, setBusy] = useState(false);
  const onResultRef = useRef(onResult);
  useEffect(() => {
    onResultRef.current = onResult;
  });

  useEffect(() => {
    if (!auto || status !== "available") return;
    let cancelled = false;
    let joined = false;
    let timer: number | null = null;
    const start = () => {
      timer = null;
      if (cancelled || joined || document.visibilityState !== "visible") return;
      joined = true;
      setBusy(true);
      void runAutoRequest({
        key: endpoint,
        registry: autoRequestRegistry,
        request: () => requestRatingCoverage(endpoint),
        canRetry: () => document.visibilityState === "visible",
      }).then((result) => {
        joined = false;
        if (cancelled) return;
        setBusy(false);
        setStatus(result);
        onResultRef.current?.(result);
      });
    };
    // Deferred one tick so an immediate unmount (navigation, dev double-mount) sends nothing.
    function schedule() {
      if (timer == null && document.visibilityState === "visible") timer = window.setTimeout(start, 0);
    }
    document.addEventListener("visibilitychange", schedule);
    schedule();
    return () => {
      cancelled = true;
      setBusy(false);
      if (timer != null) window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", schedule);
    };
  }, [auto, status, endpoint]);
  if (status !== "available" && status !== "error") {
    return (
      <p className="max-w-md text-[13px] leading-5 text-fg-muted" data-testid="rating-request-status">
        {REQUEST_MESSAGES[status]}
      </p>
    );
  }
  return (
    <div className="flex flex-col items-center gap-2">
      <button
        type="button"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          const result = await requestRatingCoverage(endpoint);
          setStatus(result);
          setBusy(false);
          onResult?.(result);
        }}
        className="inline-flex h-9 items-center gap-2 rounded-full bg-fg px-4 text-[14px] font-medium text-surface hover:opacity-90 disabled:opacity-60"
        data-testid="rating-request-button"
      >
        {busy ? <SpinnerLabel>Requesting…</SpinnerLabel> : "Request a Preview rating"}
      </button>
      {status === "error" ? <p className="text-[13px] leading-5 text-fg-muted">{REQUEST_MESSAGES.error}</p> : null}
    </div>
  );
}

function Notice({ title, body, action }: { title: string; body: string; action?: React.ReactNode }) {
  return (
    <div className="w-full min-w-0 space-y-5 pt-1">
      <div className={cn(CARD, "flex flex-col items-center gap-3 px-6 py-10 text-center")}>
        <p className="text-[16px] font-semibold leading-6 text-fg">{title}</p>
        <p className="max-w-md text-[14px] leading-[22px] text-fg-muted">{body}</p>
        {action}
      </div>
    </div>
  );
}

function RatingTabSkeleton() {
  return (
    <div className="w-full min-w-0 space-y-6 pt-1" aria-busy="true">
      <div className="space-y-1">
        <SkeletonBox className="h-5 w-28 rounded-md" />
        <SkeletonBox className="h-9 w-40 rounded-md" />
        <SkeletonBox className="h-4 w-36 rounded-md" />
      </div>
      <div className="flex h-[280px] items-center justify-center sm:h-[372px]">
        <Spinner className="size-5 text-[#71717A]" />
      </div>
      <SkeletonBox className="h-[52px] w-full rounded-xl" />
      <SkeletonBox className="h-[220px] w-full rounded-2xl" />
    </div>
  );
}
