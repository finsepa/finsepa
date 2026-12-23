"use client";

import Link from "next/link";
import { useEffect, useId, useMemo, useRef, useState } from "react";

import { SegmentedControl } from "@/components/design-system";
import { MOBILE_PANEL_CARD_CLASS } from "@/components/design-system/card-surface-styles";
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
import { ChevronDown, Info, Lock } from "@/lib/icons";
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
.fsr-root{container-type:inline-size}
.fsr-tabs{scrollbar-width:none}
.fsr-tabs::-webkit-scrollbar{display:none}
.fsr-tab{padding-left:10px;padding-right:10px}
.fsr-tab-line{font-size:12px;column-gap:6px}
.fsr-top,.fsr-cats{display:grid;grid-template-columns:minmax(0,1fr);gap:16px;align-items:stretch}
.fsr-top>*,.fsr-cats>*{min-width:0}
.fsr-top>:only-child,.fsr-cats>:last-child:nth-child(odd){grid-column:1/-1}
.fsr-cat{display:flex;flex-direction:column}
.fsr-cat-head{position:relative;display:flex;align-items:center;justify-content:space-between;column-gap:12px}
.fsr-cat-name{display:inline-flex;align-items:center;column-gap:6px;min-width:0}
.fsr-cat-score{display:inline-flex;align-items:baseline;column-gap:8px;flex:none}
.fsr-metrics{margin:12px 0 0;padding:0;list-style:none}
.fsr-metric{display:grid;grid-template-columns:minmax(0,1fr) auto;column-gap:12px;align-items:baseline;padding:8px 0}
.fsr-metric+.fsr-metric{border-top:1px solid var(--fs-stroke,rgba(127,127,127,.2))}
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
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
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
          { title: "Also working for it", tone: "up" as const, items: latestInsight.strengths },
          { title: "Also holding it back", tone: "down" as const, items: latestInsight.risks },
        ].filter((l) => l.items.length)
      : [];
  const changeRange = (r: RatingChartRange) => {
    setRange(r);
    setFocus(null);
  };

  return (
    <div className="fsr-root grid w-full min-w-0 grid-cols-1 gap-6" data-testid="finsepa-rating">
      <style>{RATING_LAYOUT_CSS}</style>
      <section className="min-w-0" aria-label="Rating history chart">
        <div className="mb-3 sm:hidden">
          <ScoreHeader payload={chartPayload} category={category} index={activeIndex} />
        </div>

        <ChartControls
          activeRange="1Y"
          onRangeChange={() => {}}
          titleSlot={
            <div className="hidden sm:block">
              <ScoreHeader payload={chartPayload} category={category} index={activeIndex} />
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
              onActiveIndexChange={setActiveIndex}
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
        <h3 id="rating-drivers-title" className="mb-3 text-[16px] font-semibold leading-6 text-fg">
          Category breakdown
        </h3>
        <div className="fsr-cats">
          {payload.drivers.map((c) => (
            <CategoryCard key={c.id} category={c} lastFiling={payload.asOf.lastFiling} />
          ))}
        </div>
      </section>

      <Methodology payload={payload} />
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
    subtitle = `${fmtDate(s.d[index]!)} close`;
    opp = s.o[index] === 1;
    exc = s.x[index] === 1;
  } else {
    const { close, scored } = payload.asOf;
    score = cur ? (classic ? cur.score : cur.categories[category]) : null;
    stale = payload.asOf.stale;
    subtitle = !stale
      ? `As of ${fmtDate(close)} close`
      : scored
        ? `Last scored ${fmtDate(scored)} close · price through ${fmtDate(close)}`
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
          {!classic ? (
            <span
              className="rounded-md border border-stroke px-1.5 py-0.5 text-[11px] font-medium leading-4 text-fg"
              data-testid="rating-score-category"
            >
              {RATING_CATEGORY_LABEL[category]}
            </span>
          ) : null}
          <span
            className={cn("text-[17px] font-semibold leading-6", !zone && "text-fg-muted")}
            style={zone ? { color: zoneText(zone.color) } : undefined}
            data-testid="rating-score-zone"
          >
            {zone ? zone.label : "Not rated"}
          </span>
          <RatingKeyPopover />
          {isPreviewScore(payload) ? (
            <span
              className="rounded-md border border-dashed border-stroke px-1.5 py-0.5 text-[11px] font-medium leading-4 text-fg-muted"
              title={payload.coverage.note}
              data-testid="rating-preview-badge"
            >
              Preview
            </span>
          ) : null}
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
              "fsr-tab min-w-0 snap-start rounded-xl border pb-2.5 pt-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent",
              selected
                ? "border-fg/60 bg-surface-muted shadow-card"
                : "border-stroke bg-transparent hover:bg-surface-muted/60",
            )}
            data-testid={`rating-score-tab-${id}`}
          >
            <span
              className="fsr-tab-line leading-5"
              style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between" }}
            >
              <span className={cn("whitespace-nowrap", selected ? "font-semibold text-fg" : "font-medium text-fg-muted")}>
                {id === "classic" ? "Summary" : RATING_CATEGORY_LABEL[id]}
              </span>
              <span
                className={cn("shrink-0 font-semibold tabular-nums", !zone && "text-fg-muted")}
                style={zone ? { color: zoneText(zone.color) } : undefined}
              >
                {score ?? "—"}
              </span>
            </span>
            <span className="mt-2 block h-1 overflow-hidden rounded-full bg-fg/10" aria-hidden>
              <span
                className="block h-full rounded-full"
                style={{ width: `${score ?? 0}%`, backgroundColor: zone?.color ?? "#A1A1AA" }}
              />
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
  return null;
}

export type InsightTextPart = { text: string; colorZone?: RatingDriverMetric["colorZone"]; metricKey?: string };

/** Splits an insight narrative so inline metric percentages (and their top/bottom rank %) carry the breakdown's color. */
export function splitInsightPercentages(text: string, drivers: readonly RatingDriverCategory[]): InsightTextPart[] {
  const zoneByKey = new Map<string, RatingDriverMetric["colorZone"]>();
  for (const c of drivers) for (const m of c.metrics) zoneByKey.set(m.key, m.colorZone);
  const parts: InsightTextPart[] = [];
  const re = /[+-]?\d+(?:\.\d+)?%/g;
  let lastIndex = 0;
  let lastKey: string | null = null;
  for (const match of text.matchAll(re)) {
    const pos = match.index!;
    const tok = match[0];
    if (pos > lastIndex) parts.push({ text: text.slice(lastIndex, pos) });
    const before = text.slice(lastIndex, pos);
    const nextPct = text.indexOf("%", pos + tok.length);
    const afterEnd = nextPct < 0 ? pos + tok.length + 40 : Math.min(nextPct, pos + tok.length + 40);
    const after = text.slice(pos + tok.length, afterEnd);
    const isRank = /\(\s*(?:top|bottom)\s+$/i.test(before) && /^\s+of covered stocks\)/i.test(after);
    const key: string | null = isRank ? lastKey : matchInsightMetricKey(before, after);
    if (!isRank) lastKey = key;
    const colorZone = key ? zoneByKey.get(key) : undefined;
    parts.push(colorZone ? { text: tok, colorZone, metricKey: key! } : { text: tok });
    lastIndex = pos + tok.length;
  }
  if (lastIndex < text.length) parts.push({ text: text.slice(lastIndex) });
  return parts;
}

function InsightSummary({
  insight,
  asOf,
  drivers,
}: {
  insight: RatingInsight;
  asOf: string;
  drivers: readonly RatingDriverCategory[];
}) {
  const parts = splitInsightPercentages(tooltipNarrative({ ...insight, market: null }, asOf), drivers);
  return (
    <div className="max-w-[68ch]">
      <p className="mt-2 text-[16px] font-semibold leading-6 text-fg">{insight.headline}</p>
      <p className="mt-1 text-[14px] leading-[22px] text-fg">
        {parts.map((part, i) =>
          part.colorZone ? (
            <span key={i} className="font-medium tabular-nums" style={metricValueStyle(part.colorZone)} data-metric-key={part.metricKey}>
              {part.text}
            </span>
          ) : (
            part.text
          ),
        )}
      </p>
    </div>
  );
}

function FactList({ title, tone, items }: { title: string; tone: "up" | "down"; items: string[] }) {
  return (
    <div>
      <p className="text-[13px] font-semibold leading-5 text-fg">{title}</p>
      <ul className="mt-1.5 space-y-1.5">
        {items.map((t) => (
          <li key={t} className="flex gap-2 text-[13px] leading-5 text-fg">
            <span className={cn("mt-[7px] size-1.5 shrink-0 rounded-full", tone === "up" ? "bg-up" : "bg-down")} aria-hidden />
            <span>{t}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Chart key behind a discreet info button: click/tap toggles, outside click and Esc dismiss. */
function RatingKeyPopover() {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLSpanElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const panelId = useId();

  useEffect(() => {
    if (!open) return;
    panelRef.current?.focus();
    const onDown = (e: PointerEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        buttonRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <span ref={wrapRef} className="relative inline-flex">
      <button
        ref={buttonRef}
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-controls={panelId}
        aria-label="Rating colors and markers"
        className="inline-flex size-6 items-center justify-center rounded-full text-fg-muted transition-colors hover:bg-surface-muted hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        data-testid="rating-key-button"
      >
        <Info className="size-4" aria-hidden />
      </button>
      {open ? (
        <div
          ref={panelRef}
          id={panelId}
          role="dialog"
          aria-label="Rating colors and markers"
          tabIndex={-1}
          onBlur={(e) => {
            if (!wrapRef.current?.contains(e.relatedTarget as Node | null)) setOpen(false);
          }}
          className="absolute left-0 top-full z-30 mt-2 w-[248px] rounded-xl border border-stroke bg-surface p-3 text-[12px] leading-4 text-fg shadow-card outline-none"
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
          <ul className="mt-2.5 space-y-1.5 border-t border-stroke pt-2.5">
            <li className="flex items-start gap-2">
              <span className="mt-0.5 h-3 w-4 shrink-0 rounded-sm bg-[rgba(54,74,255,0.18)]" aria-hidden />
              <span>Opportunity period</span>
            </li>
            <li className="flex items-start gap-2">
              <span className="mt-0.5 size-3 shrink-0 rounded-full border-2 border-[#11703A] bg-[#2CD86F] dark:border-[#CFF7DE]" aria-hidden />
              <span>Exceptional: Opportunity while the S&amp;P 500 is 20%+ below its 252-day high</span>
            </li>
            <li className="flex items-start gap-2">
              <span className="mt-0.5 h-3 w-4 shrink-0 border-l border-dashed border-fg-muted" aria-hidden />
              <span>Current EOD closes after the archive</span>
            </li>
          </ul>
          <p className="mt-2.5 text-[11px] leading-4 text-fg-muted">
            Classic colors need 3 sessions at least 2 points past a boundary.
          </p>
        </div>
      ) : null}
    </span>
  );
}

/** Monochrome filled 16px icons for the Insight heading and Category breakdown rows. */
function RatingFilledIcon({ kind }: { kind: "insight" | RatingDriverCategory["id"] }) {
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
          <path d="M6.5 1.5c.3 2.5 1.5 3.7 4 4-2.5.3-3.7 1.5-4 4-.3-2.5-1.5-3.7-4-4 2.5-.3 3.7-1.5 4-4Z" />
          <path d="M12.2 8.8c.18 1.4.82 2.02 2.2 2.2-1.38.18-2.02.82-2.2 2.2-.18-1.38-.82-2.02-2.2-2.2 1.38-.18 2.02-.82 2.2-2.2Z" />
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

/** Compact Info button + tooltip for category cadence: hover, focus, tap, Escape and outside-click dismiss. */
function CadenceInfoPopover({ id, label, text }: { id: string; label: string; text: string }) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [pinned, setPinned] = useState(false);
  // Set by a closing click or Escape; hover/focus can't reopen until both pointer and focus have left.
  const [dismissed, setDismissed] = useState(false);
  const open = !dismissed && (hovered || focused || pinned);
  const wrapRef = useRef<HTMLSpanElement>(null);
  const tipId = useId();

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) {
        setPinned(false);
        setHovered(false);
        setFocused(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setPinned(false);
        setDismissed(true);
      }
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <span
      ref={wrapRef}
      className="inline-flex shrink-0"
      onPointerEnter={(e) => {
        if (e.pointerType === "mouse") setHovered(true);
      }}
      onPointerLeave={(e) => {
        if (e.pointerType !== "mouse") return;
        setHovered(false);
        if (!focused) setDismissed(false);
      }}
      onBlur={(e) => {
        if (!wrapRef.current?.contains(e.relatedTarget as Node | null)) {
          setFocused(false);
          setPinned(false);
          if (!hovered) setDismissed(false);
        }
      }}
    >
      <button
        type="button"
        onClick={() => {
          if (pinned) {
            setPinned(false);
            setDismissed(true);
          } else {
            setPinned(true);
            setDismissed(false);
          }
        }}
        onFocus={(e) => {
          if (e.currentTarget.matches(":focus-visible")) setFocused(true);
        }}
        aria-label={`${label} update cadence`}
        aria-expanded={open}
        aria-controls={tipId}
        aria-describedby={open ? tipId : undefined}
        className="inline-flex size-5 items-center justify-center rounded-full text-fg-muted transition-colors hover:bg-surface-muted hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        data-testid={`rating-cadence-info-${id}`}
      >
        <Info className="size-3.5" aria-hidden />
      </button>
      {open ? (
        <span
          id={tipId}
          role="tooltip"
          className="absolute left-0 top-full z-30 mt-1.5 max-w-full rounded-lg border border-stroke bg-surface px-2.5 py-1.5 text-[12px] font-normal leading-4 text-fg shadow-card"
          data-testid={`rating-cadence-tooltip-${id}`}
        >
          {text}
        </span>
      ) : null}
    </span>
  );
}

/** Valid value without a stored percentile: neutral, outside the rating palette. */
const UNRANKED_VALUE_COLOR = "#3E7BFA";

export function metricValueStyle(colorZone: RatingDriverMetric["colorZone"]): React.CSSProperties | undefined {
  if (!colorZone) return undefined;
  if (colorZone === "unranked") return { color: zoneText(UNRANKED_VALUE_COLOR) };
  const zone = RATING_ZONES.find((z) => z.id === colorZone);
  return zone ? { color: zoneText(zone.color) } : undefined;
}

/** Always-expanded category card: icon, name + cadence info, colored score + band, every itemized input. */
function CategoryCard({ category, lastFiling }: { category: RatingDriverCategory; lastFiling: string | null }) {
  const zone = ratingZoneFor(category.score);
  const cadenceText =
    category.cadence === "daily" ? "Re-scored daily with the close" : `Monthly · filings through ${fmtDate(lastFiling)}`;
  return (
    <article className={cn(CARD, "fsr-cat")} aria-labelledby={`rating-cat-${category.id}`} data-testid={`rating-driver-${category.id}`}>
      <div className="fsr-cat-head">
        <span className="fsr-cat-name">
          <RatingFilledIcon kind={category.id} />
          <span id={`rating-cat-${category.id}`} className="truncate text-[15px] font-semibold leading-5 text-fg">
            {category.label}
          </span>
          <CadenceInfoPopover id={category.id} label={category.label} text={cadenceText} />
        </span>
        <span className="fsr-cat-score">
          <span
            className={cn("text-[18px] font-semibold leading-6 tabular-nums", !zone && "text-fg-muted")}
            style={zone ? { color: zoneText(zone.color) } : undefined}
            data-testid={`rating-driver-score-${category.id}`}
          >
            {category.score ?? "—"}
          </span>
          <span className="text-[12px] font-medium leading-4" style={zone ? { color: zoneText(zone.color) } : undefined}>
            {zone?.label ?? "Not rated"}
          </span>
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
              title={m.hint}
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

/** Latest score comes from a local Preview row (Preview coverage, or supplementary months after the archive). */
function isPreviewScore(payload: RatingFullPayload): boolean {
  const c = payload.coverage;
  if (c?.kind === "preview") return true;
  return (c?.kind === "supplement" || c?.kind === "archive") && c.previewFrom != null && payload.asOf.fundamentalsMonth >= c.previewFrom;
}

function Methodology({ payload }: { payload: RatingFullPayload }) {
  const [open, setOpen] = useState(false);
  const prov = payload.provenance;
  return (
    <div className={CARD}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center justify-between gap-2 text-left"
        aria-expanded={open}
      >
        <span className="text-[16px] font-semibold leading-6 text-fg">Methodology &amp; data</span>
        <ChevronDown className={cn("size-4 text-fg-muted transition-transform", open && "rotate-180")} aria-hidden />
      </button>
      {open ? (
        <div className="mt-4 grid grid-cols-1 gap-x-8 gap-y-4 text-[13px] leading-5 text-fg md:grid-cols-2">
          {payload.coverage?.kind === "archive" && payload.coverage.previewFrom ? (
            <MethodBlock title="Preview fallback">
              The archived score for this stock is stale. Until a fresh archived snapshot arrives, month-ends from{" "}
              {fmtDate(payload.coverage.previewFrom)} (at most the last three, and only months the archive leaves unrated)
              use local Preview rows generated from EODHD filings with verified dates before each month end and
              split-adjusted closes, scored with the same monthly formulas and daily cadence. Preview Valuation uses
              absolute scales without the archive&apos;s sector comparison. Earlier archived rows are shown as archived; Preview
              months never turn Opportunity on and produce no alerts. The archived rating takes over again as soon as it is fresh.
            </MethodBlock>
          ) : null}
          {payload.coverage?.kind === "supplement" ? (
            <MethodBlock title="Coverage">
              Archived Finsepa Rating scores (all five categories, including sector-relative Valuation), filings and
              adjusted closes from the prototype, for a listing outside its historical S&amp;P 500 sample. That sample
              also supplied the monthly Opportunity filter, so Opportunity and Exceptional are unavailable here unless the
              stock&apos;s price rules them out, and there are no alerts. Percentile colors rank against the 488-stock sample.
              {payload.coverage.previewFrom
                ? ` Month-ends from ${fmtDate(payload.coverage.previewFrom)} are local Preview rows (EODHD filings and prices, Valuation on absolute scales) because the archive ends earlier.`
                : ""}{" "}
              Imported {fmtDate(payload.coverage.importedAt.slice(0, 10))}.
            </MethodBlock>
          ) : null}
          {payload.coverage?.kind === "preview" ? (
            <MethodBlock title="Preview coverage">
              This stock is outside the imported archive. Its monthly rows are generated locally from EODHD statements
              (verified filing or earnings-report dates strictly before each month end) and
              split-adjusted daily closes, with the recovered Business, Growth and Financial Health formulas and the same
              daily cadence. Valuation is scored on absolute P/E, P/B, P/S and FCF-yield scales; the archive compares
              Valuation within sectors, so Preview Valuation and Classic scores can differ from an archived rating.
              Percentile colors use the archive universe. Opportunity and Exceptional are unavailable unless the price rules
              them out, and there are no alerts.
              {payload.coverage.fxConverted && payload.coverage.reportCurrency
                ? ` Statements are reported in ${payload.coverage.reportCurrency}; amounts are converted to USD at the EODHD rate on each month end before comparing with the USD price.`
                : ""}{" "}
              Generated {fmtDate(payload.coverage.generatedAt.slice(0, 10))}.
            </MethodBlock>
          ) : null}
          <MethodBlock title="Classic score">
            The rounded average of Business, Growth, Financial Health, Valuation and Technicals, each weighted 20%.
            Requires at least 12 of 19 metrics and all five categories. Bands: Poor under 40, Weak 40, Fair 55, Strong 70,
            Excellent 85.
          </MethodBlock>
          <MethodBlock title="Daily cadence">
            Rated on every close. Business, Growth and Financial Health come from the monthly snapshot (filings published
            before month end). Valuation (P/E, P/B, P/S, FCF yield) and Technicals (52-week drawdown, RSI, 50/200-day
            averages) are re-scored daily from the close. Technicals reward pullbacks: deeper drawdowns and prices below
            their averages score higher.
          </MethodBlock>
          <MethodBlock title="Confirmed color">
            The chart color changes only after 3 consecutive sessions in a new band, at least 2 points past the boundary
            (green from 72, leaving green at 67 or below). Until then the last score of the old band is kept. If Business
            or Financial Health falls 15+ points, or Growth 20+, in a new monthly snapshot, the downgrade applies at once.
          </MethodBlock>
          <MethodBlock title="Opportunity & Exceptional">
            Opportunity (blue) is the archived monthly Base filter, held for the month it applies to. Exceptional (green
            marker) is an Opportunity month while the S&amp;P 500 was at least 20% below its 252-day high at that month-end;
            it does not depend on the rating color and never uses later market returns. Months without an archived flag
            (outside the sample, Preview rows) need the prototype&apos;s legacy Business and price scores, which are not
            available, so the filter shows as unavailable (&quot;n/a&quot;) rather than off, unless the stock is less than 20%
            below its 252-day high, which rules it out. Unavailable months never start or end a period.
          </MethodBlock>
          <MethodBlock title="Insights">
            Generated by fixed rules from the labelled figures, never by an AI model. Each insight is point-in-time and
            refreshes on a color change, a 5-point move, a new filing, an Opportunity change, or after 30 days.
          </MethodBlock>
          <MethodBlock title="What is itemized">
            Category scores come from the archive; the breakdown shows all 19 archived inputs. Eleven are labelled in the
            source data: net margin, revenue and EPS growth (YoY), P/E, P/B, P/S, FCF yield and the four technicals.
            The other eight carry no label in the archive; their identities were reconstructed from prototype filing
            fields and SEC records: operating margin, ROCE, profitable period, profitable periods (last 8 reports) and
            book value per share growth vs. the previous report, plus equity / assets, current ratio and cash / assets
            for Financial Health. These reconstructed rows show the archived value only, with no rank or scale score,
            and are not used in insights or alerts. The exact formulas combining inputs into the Business, Growth and
            Financial Health scores are not known, so no weights are shown.
          </MethodBlock>
          <MethodBlock title="Value colors">
            Breakdown values use the rating bands (Poor under 40, Weak 40, Fair 55, Strong 70, Excellent 85). Fundamentals
            are colored by the stored universe percentile of their monthly value; Valuation and Technicals by their scale
            score; profitable period (Yes = 100, No = 0) and profitable periods by the value itself. Blue marks a value
            with no stored percentile, grey a missing value. Colors are for reading only and don&apos;t change any score.
          </MethodBlock>
          <MethodBlock title="Data & limits">
            {prov.archive.label}: {prov.archive.note} Imported {fmtDate(prov.archive.importedAt.slice(0, 10))}.
            {prov.current
              ? ` Closes after the archive come from ${prov.current.source}, refreshed ${fmtDate(prov.current.refreshedAt.slice(0, 10))}; fundamentals stay on the ${fmtDate(payload.asOf.fundamentalsMonth)} snapshot until a new one is imported.`
              : ""}{" "}
            Ratings stop (grey) once the snapshot is older than 35 days. No future returns are shown.{" "}
            {payload.coverage?.kind === "preview" ? "Generated" : "Archive"}{" "}
            {fmtDate(prov.archive.from)} – {fmtDate(prov.archive.to)}
            {prov.current
              ? `; current EOD closes ${fmtDate(prov.current.from)} – ${fmtDate(prov.current.to)} (${prov.current.sessions} sessions)`
              : ""}
            . Not investment advice.
          </MethodBlock>
        </div>
      ) : null}
    </div>
  );
}

function MethodBlock({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <p className="font-semibold">{title}</p>
      <p className="mt-1 text-fg-muted">{children}</p>
    </div>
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
          history, Opportunity periods and plain-language drivers.
        </p>
        <Link
          href={PATH_ACCOUNT_PLANS}
          className="mt-5 inline-flex h-9 items-center gap-2 rounded-full bg-fg px-4 text-[14px] font-medium text-surface transition-opacity hover:opacity-90"
        >
          Get Pro
        </Link>
        <p className="mt-6 text-[13px] leading-5 text-fg-muted">Free on your plan — try a full rating:</p>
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
