/**
 * Pure builders: archived record (+ provider overlay) → daily series, Opportunity periods,
 * Exceptional markers, category drivers and rules-based point-in-time insights.
 */

import { SHIPPED_VARIANT, dailyRatings, type CadenceDay } from "@/lib/finsepa-rating/cadence";
import {
  MARKET_DRAWDOWN_INDEX,
  RATING_CATEGORIES,
  RATING_METRICS,
  RATING_RECONSTRUCTED_METRICS,
  formatMetricValue,
  formatReconstructedValue,
  scaleMetric,
  type RatingCategoryId,
  type RatingMetricDef,
} from "@/lib/finsepa-rating/metrics";
import { evaluateOpportunityBase, verifiedRowBaseInputs, type OpportunityStatus } from "@/lib/finsepa-rating/opportunity-base";
import {
  displayCompanyName,
  isExceptionalMonth,
  type RatingCurrentOverlay,
  type RatingManifest,
  type RatingTickerRecord,
} from "@/lib/finsepa-rating/record";
import type {
  RatingCoverage,
  RatingDriverCategory,
  RatingDriverMetric,
  RatingFullPayload,
  RatingInsight,
  RatingInsightReason,
  RatingMetricTone,
  RatingSeries,
} from "@/lib/finsepa-rating/types";
import { ratingZoneFor, ratingZoneIndex, RATING_ZONES } from "@/lib/finsepa-rating/zones";

/** First session of the archived observation window. */
export const RATING_DISPLAY_FROM = "2018-01-02";

const INSIGHT_SCORE_DELTA = 5;
const INSIGHT_MAX_AGE_DAYS = 30;
const DAY_MS = 86_400_000;

export type RatingComputed = {
  dates: string[];
  closes: number[];
  days: (CadenceDay | null)[];
  archiveLength: number;
  /** True only when the monthly filter is known to be on. */
  opportunity: boolean[];
  exceptional: boolean[];
  /** Tri-state per close; "unavailable" when the month has no archived flag and verified inputs can't decide. */
  opportunityStatus: OpportunityStatus[];
  exceptionalStatus: OpportunityStatus[];
};

/** Appends provider closes strictly after the archive's last close. */
export function mergeOverlay(
  record: RatingTickerRecord,
  overlay: RatingCurrentOverlay | null | undefined,
): { dates: string[]; closes: number[]; archiveLength: number } {
  const dates = record.dates.slice();
  const closes = record.closes.slice();
  const archiveLength = dates.length;
  if (overlay) {
    const last = dates[dates.length - 1]!;
    overlay.dates.forEach((d, i) => {
      const c = overlay.closes[i];
      if (d > last && typeof c === "number" && Number.isFinite(c) && c > 0 && d > dates[dates.length - 1]!) {
        dates.push(d);
        closes.push(c);
      }
    });
  }
  return { dates, closes, archiveLength };
}

export function computeRating(record: RatingTickerRecord, overlay?: RatingCurrentOverlay | null): RatingComputed {
  const { dates, closes, archiveLength } = mergeOverlay(record, overlay);
  const days = dailyRatings(dates, closes, record.months);
  const status = monthlyOpportunityStatus(record);
  const opportunityStatus = days.map((day): OpportunityStatus => (day ? (status.get(day.month)?.opportunity ?? "unavailable") : "unavailable"));
  // Exceptional is a monthly flag (Base && market drawdown <= -20%), independent of the rating color.
  const exceptionalStatus = days.map((day): OpportunityStatus => (day ? (status.get(day.month)?.exceptional ?? "unavailable") : "unavailable"));
  return {
    dates,
    closes,
    days,
    archiveLength,
    opportunity: opportunityStatus.map((s) => s === "on"),
    exceptional: exceptionalStatus.map((s) => s === "on"),
    opportunityStatus,
    exceptionalStatus,
  };
}

/**
 * Archived `Base` flags where the sample has them (regression-verified); otherwise the typed filter
 * on verified row inputs plus, for Preview records, the legacy Business / FCF margin / revenue
 * growth and session count. EPS-based inputs stay unknown, so it can only rule Opportunity out
 * (never in), and Exceptional is off with it.
 */
export function monthlyOpportunityStatus(
  record: Pick<RatingTickerRecord, "base" | "months"> & Partial<Pick<RatingTickerRecord, "legacy" | "dates">>,
): Map<string, { opportunity: OpportunityStatus; exceptional: OpportunityStatus }> {
  const out = new Map<string, { opportunity: OpportunityStatus; exceptional: OpportunityStatus }>();
  const legacy = new Map((record.legacy ?? []).map((r) => [r[0], r]));
  const sessionIdx = record.legacy?.length && record.dates ? new Map(record.dates.map((d, i) => [d, i + 1])) : null;
  for (const row of record.months) {
    const m = String(row[0]);
    const l = legacy.get(m);
    const inputs = verifiedRowBaseInputs(row);
    if (l) Object.assign(inputs, { business: l[1], fc: l[2], rev: l[3], sessions: sessionIdx?.get(m) ?? null });
    const { status } = evaluateOpportunityBase(inputs);
    out.set(m, { opportunity: status, exceptional: status === "off" ? "off" : "unavailable" });
  }
  for (const [m, flag, sp] of record.base) {
    out.set(m, { opportunity: flag ? "on" : "off", exceptional: isExceptionalMonth(flag, sp) ? "on" : "off" });
  }
  return out;
}

function n(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

/** Market context is mentioned in the insight once the S&P 500 is at least this far (%) below its high. */
const MARKET_NOTE_THRESHOLD = -10;

/** S&P 500 drawdown from its 252-day high (%) at the base month-end; point-in-time, never forward-looking. */
function marketDrawdown(day: CadenceDay): number | null {
  return n(day.v[MARKET_DRAWDOWN_INDEX]);
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function fmtRangeEnd(def: RatingMetricDef, v: number): string {
  if (def.unit === "pct") return `${v}%`;
  if (def.unit === "x") return `${v}×`;
  return String(v);
}

type MetricFact = Omit<RatingDriverMetric, "colorZone"> & {
  category: RatingCategoryId;
  value: number | null;
  strength: number;
  /** Universe rank phrase ("top 13% of covered stocks") for percentile metrics. */
  rank: string | null;
  /** Short plain-language strength/risk sentence. */
  sentence: string;
  /** Scale endpoints, for the expandable details only. */
  scaleNote: string | null;
};

const abs1 = (v: number) => `${Math.abs(v).toFixed(1)}%`;

/** "grew 28.8%" / "fell 3.1%"; year-over-year swings past ±100% are described, not quoted as a percentage drop. */
function growthVerb(v: number, display: string, weak = false): string {
  if (v <= -100) return "fell sharply";
  if (v < 0) return `fell ${abs1(v)}`;
  return weak ? `grew just ${display}` : `grew ${display}`;
}

function rangeSentence(def: RatingMetricDef, value: number, display: string, score: number): string {
  const positive = score >= 50;
  switch (def.key) {
    case "fcfYield":
      return positive
        ? `FCF yield of ${display} is ${score >= 75 ? "attractive" : "solid"}.`
        : `FCF yield of ${display} is ${score <= 25 ? "thin" : "modest"}.`;
    case "drawdown":
      if (value >= 0) return "Shares are at their 52-week high.";
      return positive
        ? `Shares are ${abs1(value)} below their 52-week high, a meaningful pullback.`
        : `Shares are only ${abs1(value)} below their 52-week high.`;
    case "rsi14":
      if (positive) return value <= 35 ? `RSI (14) of ${display} is near oversold levels.` : `RSI (14) of ${display} shows no stretched move.`;
      return value >= 65 ? `RSI (14) of ${display} is near overbought levels.` : `RSI (14) of ${display} is elevated.`;
    case "vsMa50":
    case "vsMa200": {
      const avg = def.key === "vsMa50" ? "50-day" : "200-day";
      return value < 0 ? `Shares are ${abs1(value)} below their ${avg} average.` : `Shares are ${abs1(value)} above their ${avg} average.`;
    }
    default:
      return positive
        ? `${def.label} of ${display} looks ${score >= 75 ? "inexpensive" : "reasonable"}.`
        : `${def.label} of ${display} looks ${score <= 25 ? "expensive" : "rich"}.`;
  }
}

function metricFact(def: RatingMetricDef, value: number | null, pct: number | null): MetricFact {
  const display = formatMetricValue(def, value);
  let tone: RatingMetricTone = "neutral";
  let detail = "Not reported";
  let strength = 50;
  let rank: string | null = null;
  let sentence = `${def.label} of ${display}.`;
  let scaleNote: string | null = null;
  let hint = def.hint;
  if (value != null) {
    if (def.range) {
      const sc = Math.round(scaleMetric(value, def.range) ?? 50);
      strength = sc;
      tone = sc >= 65 ? "positive" : sc <= 35 ? "negative" : "neutral";
      const best = fmtRangeEnd(def, def.range[1]);
      const worst = fmtRangeEnd(def, def.range[0]);
      detail = `Scores ${sc}/100`;
      scaleNote = `${def.label} ${display} scores ${sc}/100 on its scale (${best} → 100, ${worst} → 0).`;
      hint = `${def.hint} Scale: ${best} → 100, ${worst} → 0.`;
      sentence = rangeSentence(def, value, display, sc);
    } else if (pct != null) {
      strength = pct;
      tone = pct >= 70 ? "positive" : pct <= 30 ? "negative" : "neutral";
      rank = pct >= 50 ? `top ${Math.max(1, 100 - pct)}% of covered stocks` : `bottom ${Math.max(1, pct)}% of covered stocks`;
      detail = `${rank[0]!.toUpperCase()}${rank.slice(1)}`;
      sentence = `${def.label} of ${display}, ${rank}.`;
    } else {
      detail = "No universe comparison";
    }
  }
  return { key: def.key, label: def.label, display, tone, detail, hint, category: def.category, value, strength, rank, sentence, scaleNote };
}

function factsFor(day: CadenceDay, pctRow: (number | null)[] | undefined): MetricFact[] {
  return RATING_METRICS.map((def) => {
    const pct = def.index >= 12 && def.index <= 22 ? (pctRow?.[def.index - 12] ?? null) : null;
    return metricFact(def, n(day.v[def.index]), pct);
  });
}

export function categoryScores(day: CadenceDay): Record<RatingCategoryId, number> {
  const out = {} as Record<RatingCategoryId, number>;
  for (const c of RATING_CATEGORIES) out[c.id] = n(day.v[c.index]) ?? 0;
  return out;
}

/** Raw values whose 0..100 scale is itself the color basis (100/0 flag, share of profitable reports). */
const VALUE_COLORED_KEYS: ReadonlySet<string> = new Set(["profitable", "profitablePeriods"]);

const storedPct = (pctRow: (number | null)[] | undefined, index: number) =>
  index >= 12 && index <= 22 ? (pctRow?.[index - 12] ?? null) : null;

/** Display-only color band for a breakdown row; never feeds scores, insights or alerts. */
export function driverColorZone(
  def: { key: string; index: number; range?: readonly [number, number] },
  value: number | null,
  pct: number | null,
): RatingDriverMetric["colorZone"] {
  if (value == null || !Number.isFinite(value)) return null;
  let basis: number | null;
  if (def.range) basis = Math.round(scaleMetric(value, def.range) ?? NaN);
  else if (VALUE_COLORED_KEYS.has(def.key)) basis = value >= 0 && value <= 100 ? value : null;
  else basis = pct;
  return ratingZoneFor(basis)?.id ?? "unranked";
}

const PCT_COLOR_HINT = " Color: universe percentile of the stored monthly value.";
const RANGE_COLOR_HINT = " Color: its scale score.";
const VALUE_COLOR_HINT = " Color: the value on a 0–100 scale.";

/** Display-only rows for reconstructed columns: archived value, no rank, scale score or tone. */
function reconstructedRows(
  day: CadenceDay,
  pctRow: (number | null)[] | undefined,
): { index: number; category: RatingCategoryId; metric: RatingDriverMetric }[] {
  return RATING_RECONSTRUCTED_METRICS.map((def) => {
    const value = n(day.v[def.index]);
    return {
      index: def.index,
      category: def.category,
      metric: {
        key: def.key,
        label: def.label,
        display: formatReconstructedValue(def, value),
        tone: "neutral",
        detail: "",
        hint: def.hint + (VALUE_COLORED_KEYS.has(def.key) ? VALUE_COLOR_HINT : PCT_COLOR_HINT),
        reconstructed: true,
        colorZone: driverColorZone(def, value, storedPct(pctRow, def.index)),
      },
    };
  });
}

export function buildDrivers(day: CadenceDay, pctRow: (number | null)[] | undefined): RatingDriverCategory[] {
  const facts = factsFor(day, pctRow);
  const scores = categoryScores(day);
  const labelled = RATING_METRICS.map((def, i) => {
    const f = facts[i]!;
    const metric: RatingDriverMetric = {
      key: f.key,
      label: f.label,
      display: f.display,
      tone: f.tone,
      detail: f.detail,
      hint: f.hint + (def.range ? RANGE_COLOR_HINT : PCT_COLOR_HINT),
      colorZone: driverColorZone(def, f.value, storedPct(pctRow, def.index)),
    };
    return { index: def.index, category: def.category, metric };
  });
  const rows = [...labelled, ...reconstructedRows(day, pctRow)].sort((a, b) => a.index - b.index);
  return RATING_CATEGORIES.map((c) => ({
    id: c.id,
    label: c.label,
    score: scores[c.id],
    zone: ratingZoneFor(scores[c.id])!.id,
    cadence: c.id === "valuation" || c.id === "technicals" ? ("daily" as const) : ("monthly" as const),
    metrics: rows.filter((r) => r.category === c.id).map((r) => r.metric),
  }));
}

function listJoin(items: string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

function pickFacts(facts: MetricFact[], tone: RatingMetricTone, dir: 1 | -1, exclude: ReadonlySet<string>): MetricFact[] {
  const perCategory = new Map<RatingCategoryId, number>();
  return facts
    .filter((f) => f.tone === tone && f.value != null && !exclude.has(f.key))
    .sort((a, b) => dir * (b.strength - a.strength))
    .filter((f) => {
      const c = perCategory.get(f.category) ?? 0;
      if (c >= 2) return false;
      perCategory.set(f.category, c + 1);
      return true;
    })
    .slice(0, 3);
}

const FUNDAMENTAL_LEAD_KEYS = new Set(["netMargin", "revenueGrowth", "epsGrowth"]);
const MULTIPLE_KEYS = new Set(["pe", "pb", "ps"]);

/** Opening clause built from a real margin or growth figure. */
function leadClause(f: MetricFact): string {
  const v = f.value!;
  const rank = f.rank ? ` (${f.rank})` : "";
  switch (f.key) {
    case "revenueGrowth":
      return `Revenue ${growthVerb(v, f.display)} year over year${rank}`;
    case "epsGrowth":
      return `EPS ${growthVerb(v, f.display)} year over year${rank}`;
    default:
      return `Net margin is ${f.display}${rank}`;
  }
}

function leadShort(f: MetricFact): string {
  const pos = f.tone === "positive";
  const neg = f.tone === "negative";
  switch (f.key) {
    case "revenueGrowth":
      return pos ? "Fast revenue growth" : neg ? "Weak revenue growth" : "Moderate revenue growth";
    case "epsGrowth":
      return pos ? "Strong EPS growth" : neg ? "Weak EPS growth" : "Moderate EPS growth";
    default:
      return pos ? "High net margin" : (f.value ?? 0) < 0 ? "Negative net margin" : neg ? "Thin net margin" : "Average net margin";
  }
}

/** The concrete drag, phrased to follow "but" / "and". */
function dragClause(drags: MetricFact[]): string {
  const [first] = drags;
  if (MULTIPLE_KEYS.has(first!.key)) {
    const multiples = drags.filter((d) => MULTIPLE_KEYS.has(d.key)).map((d) => `a ${d.label} of ${d.display}`);
    return `the stock trades at ${listJoin(multiples)}`;
  }
  const v = first!.value!;
  switch (first!.key) {
    case "fcfYield":
      return `FCF yield is only ${first!.display}`;
    case "drawdown":
      return v >= 0 ? "shares sit at their 52-week high" : `shares sit only ${abs1(v)} below their 52-week high`;
    case "rsi14":
      return `RSI (14) of ${first!.display} points to a stretched move`;
    case "vsMa50":
      return `shares are ${abs1(v)} above their 50-day average`;
    case "vsMa200":
      return `shares are ${abs1(v)} above their 200-day average`;
    case "revenueGrowth":
      return `revenue ${growthVerb(v, first!.display, true)} year over year${first!.rank ? ` (${first!.rank})` : ""}`;
    case "epsGrowth":
      return `EPS ${growthVerb(v, first!.display, true)} year over year${first!.rank ? ` (${first!.rank})` : ""}`;
    default:
      return `${v < 0 ? `net margin is negative at ${first!.display}` : `net margin is just ${first!.display}`}${first!.rank ? ` (${first!.rank})` : ""}`;
  }
}

function dragShort(f: MetricFact): string {
  if (MULTIPLE_KEYS.has(f.key)) return "rich valuation";
  if (f.key === "fcfYield") return "thin FCF yield";
  if (f.category === "technicals") return "extended share price";
  const short = leadShort(f);
  return `${short[0]!.toLowerCase()}${short.slice(1)}`;
}

function fmtDate(ymd: string): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

export function buildInsight(args: {
  day: CadenceDay;
  pctRow: (number | null)[] | undefined;
  opportunity: boolean;
  exceptional: boolean;
  reason: RatingInsightReason;
  reasonText: string;
  /** First close of the version being re-rendered on a later day (current insight). */
  versionFrom?: string;
}): RatingInsight {
  const { day, opportunity, exceptional } = args;
  const score = day.confirmed[SHIPPED_VARIANT]!;
  const zone = ratingZoneFor(score)!;
  const rawZone = ratingZoneFor(day.raw)!;
  const scores = categoryScores(day);
  const facts = factsFor(day, args.pctRow);
  const filed = typeof day.v[4] === "string" ? (day.v[4] as string) : null;
  const closeText = `the ${fmtDate(day.asOf)} close`;

  // Lead: the strongest real margin/growth figure; drag: the weakest metric anywhere (two multiples if both weigh).
  const fundamentals = facts.filter((f) => FUNDAMENTAL_LEAD_KEYS.has(f.key) && f.value != null).sort((a, b) => b.strength - a.strength);
  const lead = fundamentals[0] ?? null;
  const catScore = (f: MetricFact) => scores[f.category];
  const negatives = facts.filter((f) => f.tone === "negative" && f.value != null && f.key !== lead?.key).sort((a, b) => (Math.abs(a.strength - b.strength) > 5 ? a.strength - b.strength : catScore(a) - catScore(b) || a.strength - b.strength));
  const drags = negatives.length
    ? MULTIPLE_KEYS.has(negatives[0]!.key)
      ? negatives.filter((f) => MULTIPLE_KEYS.has(f.key)).slice(0, 2)
      : [negatives[0]!]
    : [];
  const dragCategory = drags[0] ? RATING_CATEGORIES.find((c) => c.id === drags[0]!.category)! : null;

  const parts: string[] = [];
  if (lead && drags.length) {
    const joiner = lead.tone === "negative" ? ", and " : ", but ";
    parts.push(`${leadClause(lead)}${joiner}${dragClause(drags)}, which weighs on ${dragCategory!.label} (${scores[dragCategory!.id]}).`);
  } else if (lead) {
    parts.push(`${leadClause(lead)}, and no single metric stands out as a drag.`);
  } else if (drags.length) {
    const d = dragClause(drags);
    parts.push(`${d[0]!.toUpperCase()}${d.slice(1)}, which weighs on ${dragCategory!.label} (${scores[dragCategory!.id]}).`);
  }
  const support = facts.find(
    (f) => f.tone === "positive" && f.rank && f.key !== lead?.key && f.category !== lead?.category,
  ) ?? facts.find((f) => f.tone === "positive" && f.rank && f.key !== lead?.key);
  if (support) parts.push(`${support.label} of ${support.display} adds support.`);
  parts.push(`That leaves the Finsepa Rating at ${zone.label} (${score}) at ${closeText}.`);
  if (rawZone.id !== zone.id) parts.push(`The latest daily reading is ${day.raw} (${rawZone.label}), not yet confirmed.`);
  if (day.shock) parts.push("The new monthly snapshot showed a sharp decline in Business, Growth or Financial Health.");
  const market = marketDrawdown(day);
  const marketText =
    market != null ? `the S&P 500 was ${Math.abs(market).toFixed(1)}% below its 252-day high at the ${fmtDate(day.month)} snapshot` : null;
  let marketSentence: string | null = null;
  if (exceptional) {
    marketSentence = marketText
      ? `Exceptional: the monthly Opportunity filter flagged this stock while ${marketText}.`
      : "Exceptional: the monthly Opportunity filter flagged this stock while the S&P 500 was at least 20% below its 252-day high.";
    parts.push(marketSentence);
  } else {
    if (opportunity) parts.push("The monthly Opportunity filter is active for this stock.");
    if (marketText && market! <= MARKET_NOTE_THRESHOLD) {
      marketSentence = `${marketText[0]!.toUpperCase()}${marketText.slice(1)}.`;
      parts.push(marketSentence);
    }
  }

  const cited = new Set([lead?.key, ...drags.map((d) => d.key), support?.key].filter((k): k is string => !!k));
  const strengths = pickFacts(facts, "positive", 1, cited);
  const risks = pickFacts(facts, "negative", -1, cited);
  const pointInTime = `Uses filings published through ${filed ? fmtDate(filed) : "the month-end snapshot"}, the ${fmtDate(day.month)} monthly snapshot and ${closeText}.`;
  const scaleNotes = [...drags, ...strengths, ...risks].map((f) => f.scaleNote).filter((s): s is string => !!s);
  const details = [
    `Category scores at ${closeText}: ${RATING_CATEGORIES.map((c) => `${c.label} ${scores[c.id]}`).join(", ")}. Classic is their rounded average (${day.raw}).`,
    ...scaleNotes,
    ...(rawZone.id !== zone.id
      ? [`A new color needs 3 sessions at least 2 points past the ${zone.label} boundary; until then ${zone.label} (${score}) is kept.`]
      : []),
    pointInTime,
    `This version: ${args.reasonText} (${fmtDate(args.versionFrom ?? day.asOf)}). Insights refresh on a color change, a 5-point move, a new filing, an Opportunity change, or after 30 days.`,
  ];
  return {
    from: day.asOf,
    reason: args.reason,
    reasonText: args.reasonText,
    score,
    zone: zone.id,
    headline: lead ? (drags.length ? `${leadShort(lead)}, ${dragShort(drags[0]!)}` : leadShort(lead)) : `${zone.label} rating`,
    why: parts.join(" "),
    market: marketSentence,
    strengths: strengths.map((f) => f.sentence),
    risks: risks.map((f) => f.sentence),
    details,
    dates: { close: day.asOf, snapshot: day.month, filedThrough: filed },
    pointInTime,
    ...(args.versionFrom ? { versionFrom: args.versionFrom } : {}),
  };
}

/**
 * Tooltip body for a hovered chart date: strips the cached score/date summary sentence
 * when the hovered date is later than `insight.from`, so the tooltip never repeats a
 * conflicting score alongside the hovered date's badge.
 */
export function tooltipNarrative(insight: Pick<RatingInsight, "from" | "why" | "market">, hoveredDate: string): string {
  let text = insight.market ? insight.why.replace(insight.market, "").trim() : insight.why;
  if (hoveredDate !== insight.from) {
    text = text
      .replace(/\s*That leaves the Finsepa Rating at [^.]+\./, "")
      .replace(/\s*The latest daily reading is [^.]+\./, "")
      .trim();
  }
  return text;
}

/**
 * Point-in-time insight versions. A new version starts on: confirmed zone change, a 5-point move
 * since the last version, a new filing, an Opportunity change, or 30 days without a refresh.
 */
const changed = (a: OpportunityStatus, b: OpportunityStatus) => a !== "unavailable" && b !== "unavailable" && a !== b;

export function buildInsights(record: RatingTickerRecord, computed: RatingComputed, fromIndex: number): RatingInsight[] {
  const out: RatingInsight[] = [];
  let last: { score: number; zone: number; filed: unknown; opp: OpportunityStatus; exc: OpportunityStatus; at: number } | null = null;
  for (let i = fromIndex; i < computed.days.length; i++) {
    const day = computed.days[i];
    if (!day) {
      last = null;
      continue;
    }
    const score = day.confirmed[SHIPPED_VARIANT]!;
    const zone = ratingZoneIndex(score);
    // Unknown months keep the last known state: no Opportunity change is inferred from missing inputs.
    const known = (s: OpportunityStatus, prev: OpportunityStatus | undefined) => (s === "unavailable" ? (prev ?? s) : s);
    const opp = known(computed.opportunityStatus[i]!, last?.opp);
    const exc = known(computed.exceptionalStatus[i]!, last?.exc);
    const at = Date.parse(day.asOf);
    let reason: RatingInsightReason | null = null;
    let reasonText = "";
    if (!last) {
      reason = "first";
      reasonText = "Rating available";
    } else if (zone !== last.zone) {
      reason = "zone_change";
      reasonText = `Color changed from ${RATING_ZONES[last.zone]!.label} to ${ratingZoneFor(score)!.label}`;
    } else if (Math.abs(score - last.score) >= INSIGHT_SCORE_DELTA) {
      reason = "score_delta";
      reasonText = `Score moved ${last.score} → ${score}`;
    } else if (day.v[4] !== last.filed) {
      reason = "new_filing";
      reasonText = `New filing published ${fmtDate(String(day.v[4]))}`;
    } else if (changed(opp, last.opp) || changed(exc, last.exc)) {
      reason = "opportunity_change";
      reasonText = changed(exc, last.exc)
        ? exc === "on"
          ? "Exceptional started"
          : "Exceptional ended"
        : opp === "on"
          ? "Opportunity started"
          : "Opportunity ended";
    } else if (at - last.at >= INSIGHT_MAX_AGE_DAYS * DAY_MS) {
      reason = "periodic";
      reasonText = "30-day refresh";
    }
    if (!reason) continue;
    out.push(
      buildInsight({
        day,
        pctRow: record.pct[day.month],
        opportunity: computed.opportunity[i]!,
        exceptional: computed.exceptional[i]!,
        reason,
        reasonText,
      }),
    );
    last = { score, zone, filed: day.v[4], opp, exc, at };
  }
  return out;
}

function statusFlag(s: OpportunityStatus): 0 | 1 | null {
  return s === "on" ? 1 : s === "off" ? 0 : null;
}

function runs(flags: boolean[], dates: string[], from: number): [string, string][] {
  const out: [string, string][] = [];
  let start = -1;
  for (let i = from; i <= flags.length; i++) {
    const on = i < flags.length && flags[i];
    if (on && start < 0) start = i;
    if (!on && start >= 0) {
      out.push([dates[start]!, dates[i - 1]!]);
      start = -1;
    }
  }
  return out;
}

export function buildRatingPayload(
  record: RatingTickerRecord,
  manifest: Pick<RatingManifest, "importedAt" | "source">,
  overlay?: RatingCurrentOverlay | null,
  coverage: RatingCoverage = { kind: "archive" },
): RatingFullPayload {
  const computed = computeRating(record, overlay);
  const { dates, closes, days, archiveLength } = computed;
  let from = dates.findIndex((d) => d >= RATING_DISPLAY_FROM);
  if (from < 0) from = 0;

  const series: RatingSeries = { d: [], c: [], s: [], r: [], b: [], g: [], h: [], p: [], t: [], o: [], x: [], f: [] };
  for (let i = from; i < dates.length; i++) {
    const day = days[i];
    series.d.push(dates[i]!);
    series.c.push(round2(closes[i]!));
    series.s.push(day ? day.confirmed[SHIPPED_VARIANT]! : null);
    series.r.push(day ? day.raw : null);
    series.b.push(day ? n(day.v[7]) : null);
    series.g.push(day ? n(day.v[8]) : null);
    series.h.push(day ? n(day.v[9]) : null);
    series.p.push(day ? n(day.v[10]) : null);
    series.t.push(day ? n(day.v[11]) : null);
    series.o.push(statusFlag(computed.opportunityStatus[i]!));
    series.x.push(statusFlag(computed.exceptionalStatus[i]!));
    series.f.push(day?.shock ? 1 : 0);
  }

  const lastIndex = dates.length - 1;
  let latestIdx = lastIndex;
  while (latestIdx >= 0 && !days[latestIdx]) latestIdx--;
  const latest = latestIdx >= 0 ? days[latestIdx]! : null;
  const stale = latestIdx !== lastIndex;
  const insights = buildInsights(record, computed, from);
  const version = insights.at(-1) ?? null;

  const exceptionalMarkers = runs(computed.exceptional, dates, from).map(([start]) => start);
  const hasCurrent = lastIndex >= archiveLength;

  return {
    access: "full",
    ticker: record.ticker,
    name: displayCompanyName(record.name),
    sector: record.sector,
    coverage,
    provenance: {
      archive: {
        label: manifest.source.label,
        from: dates[from]!,
        to: dates[archiveLength - 1]!,
        importedAt: manifest.importedAt,
        note: manifest.source.note,
      },
      current: hasCurrent
        ? {
            source: "EODHD end-of-day adjusted closes",
            from: dates[archiveLength]!,
            to: dates[lastIndex]!,
            refreshedAt: overlay!.refreshedAt,
            sessions: lastIndex - archiveLength + 1,
          }
        : null,
    },
    asOf: {
      close: dates[lastIndex]!,
      closeSource: hasCurrent ? "provider" : "archive",
      fundamentalsMonth: latest?.month ?? String(record.months.at(-1)?.[0] ?? ""),
      lastFiling: latest && typeof latest.v[4] === "string" ? latest.v[4] : null,
      stale,
      scored: latestIdx >= 0 ? dates[latestIdx]! : null,
    },
    current: latest
      ? {
          score: latest.confirmed[SHIPPED_VARIANT]!,
          raw: latest.raw,
          zone: ratingZoneFor(latest.confirmed[SHIPPED_VARIANT]!)!.id,
          categories: categoryScores(latest),
          opportunity: computed.opportunity[latestIdx]!,
          exceptional: computed.exceptional[latestIdx]!,
          opportunityStatus: computed.opportunityStatus[latestIdx]!,
          exceptionalStatus: computed.exceptionalStatus[latestIdx]!,
          metricsAvailable: typeof latest.v[3] === "number" ? latest.v[3] : 0,
          marketDrawdown: marketDrawdown(latest),
          pendingZone:
            ratingZoneIndex(latest.raw) !== ratingZoneIndex(latest.confirmed[SHIPPED_VARIANT]!)
              ? ratingZoneFor(latest.raw)!.id
              : null,
        }
      : null,
    series,
    currentFromIndex: hasCurrent ? archiveLength - from : null,
    opportunityPeriods: runs(computed.opportunity, dates, from),
    exceptionalMarkers,
    drivers: latest ? buildDrivers(latest, record.pct[latest.month]) : [],
    insights,
    currentInsight:
      latest && version
        ? buildInsight({
            day: latest,
            pctRow: record.pct[latest.month],
            opportunity: computed.opportunity[latestIdx]!,
            exceptional: computed.exceptional[latestIdx]!,
            reason: version.reason,
            reasonText: version.reasonText,
            versionFrom: version.from,
          })
        : null,
    insightMode: "rules",
  };
}
