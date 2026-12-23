/**
 * Local Preview coverage: ratings generated from EODHD statements and daily closes for listings
 * outside the imported archive. Same monthly formulas and daily cadence, but Valuation uses the
 * absolute cadence scales (the archive's sector comparison is unknown) and there are no
 * Opportunity/Exceptional flags or alerts. Never presented as archive parity.
 */

import type { RatingManifest } from "@/lib/finsepa-rating/record";
import type { RatingCoverage } from "@/lib/finsepa-rating/types";

/** `stale_fallback`: archive member whose archived score is stale (served only while stale). */
export type RatingProviderOrigin = "index" | "extra" | "request" | "stale_fallback";

/** Bumped when generation rules change (regression guard compares like with like). */
export const PREVIEW_METHOD_VERSION = 2;

export type RatingProviderEntry = {
  generatedAt: string;
  /** Last session in the generated record (later closes come from the daily refresh overlay). */
  through: string;
  lastMonth: string;
  reportCurrency: string | null;
  notes: string[];
  origin: RatingProviderOrigin;
  /** Verified quarterly + annual reports used (regression guard). */
  reports?: number;
  method?: number;
};

export type RatingProviderGap = { error: string; at: string; attempts: number; origin: RatingProviderOrigin };

export type RatingProviderManifest = {
  version: 1;
  updatedAt: string;
  entries: Record<string, RatingProviderEntry>;
  gaps: Record<string, RatingProviderGap>;
};

export const PREVIEW_SOURCE_LABEL = "Finsepa local Preview (EODHD statements and daily closes)";

export const PREVIEW_NOTE =
  "Generated locally from EODHD filings and daily prices with the archive's monthly formulas and daily cadence. " +
  "Valuation uses absolute scales (no sector comparison). No Opportunity flags or alerts. Not archive parity.";

export function emptyProviderManifest(now: string): RatingProviderManifest {
  return { version: 1, updatedAt: now, entries: {}, gaps: {} };
}

export function previewSource(entry: RatingProviderEntry): Pick<RatingManifest, "importedAt" | "source"> {
  return {
    importedAt: entry.generatedAt,
    source: { label: PREVIEW_SOURCE_LABEL, archives: [], note: PREVIEW_NOTE },
  };
}

export function previewCoverage(entry: RatingProviderEntry): RatingCoverage {
  return {
    kind: "preview",
    generatedAt: entry.generatedAt,
    reportCurrency: entry.reportCurrency,
    fxConverted: entry.reportCurrency != null && entry.reportCurrency !== "USD",
    note: PREVIEW_NOTE,
  };
}

/** Daily credit caps for local Preview generation (fundamentals 10 + prices 1 + splits 1 per listing). */
export const PREVIEW_CREDITS_PER_LISTING = 12;
export const PREVIEW_RUN_CREDIT_CAP = 450;
export const PREVIEW_DAILY_CREDIT_CAP = 1500;
/** Generation pauses when the plan's remaining daily API calls fall below this (paid extra credits untouched). */
export const PREVIEW_QUOTA_HEADROOM = 10_000;
export const PREVIEW_REQUESTS_PER_DAY = 20;
export const PREVIEW_REQUEST_QUEUE_MAX = 50;
/** Index membership is re-fetched daily (30 credits); a failed index keeps its previous members until the next day. */
export const PREVIEW_UNIVERSE_REFRESH_MS = 24 * 60 * 60 * 1000;
const GAP_BACKOFF_BASE_MS = 24 * 60 * 60 * 1000;

export function isUniverseRefreshDue(
  universe: { fetchedAt: string } | null,
  now: Date,
  mode: "auto" | "force" | "never" = "auto",
): boolean {
  if (mode !== "auto") return mode === "force";
  if (!universe) return true;
  const at = Date.parse(universe.fetchedAt);
  return !Number.isFinite(at) || now.getTime() - at >= PREVIEW_UNIVERSE_REFRESH_MS;
}
const GAP_BACKOFF_MAX_MS = 7 * GAP_BACKOFF_BASE_MS;

export type RatingRequestQueue = {
  version: 1;
  /** New York date the daily accept counter belongs to. */
  day: string;
  acceptedToday: number;
  items: { ticker: string; at: string }[];
};

export const emptyRequestQueue = (day: string): RatingRequestQueue => ({ version: 1, day, acceptedToday: 0, items: [] });

export type EnqueueResult = "queued" | "already_queued" | "daily_limit" | "queue_full";

/** Bounded, deduplicated on-demand queue (no provider call; the scheduler validates the listing). */
export function enqueueRatingRequest(
  queue: RatingRequestQueue,
  ticker: string,
  now: Date,
  day: string,
): { queue: RatingRequestQueue; result: EnqueueResult } {
  const q: RatingRequestQueue = queue.day === day ? { ...queue, items: queue.items.slice() } : { ...queue, day, acceptedToday: 0, items: queue.items.slice() };
  if (q.items.some((i) => i.ticker === ticker)) return { queue: q, result: "already_queued" };
  if (q.acceptedToday >= PREVIEW_REQUESTS_PER_DAY) return { queue: q, result: "daily_limit" };
  if (q.items.length >= PREVIEW_REQUEST_QUEUE_MAX) return { queue: q, result: "queue_full" };
  q.items.push({ ticker, at: now.toISOString() });
  q.acceptedToday += 1;
  return { queue: q, result: "queued" };
}

/**
 * Month-end regeneration (all Preview records + archive rollover) has its own allowance so the
 * whole covered set fits inside the 35-day freshness window; new listings and requests keep the
 * smaller caps above. Both stop at {@link PREVIEW_QUOTA_HEADROOM}.
 */
export const PREVIEW_MONTHLY_RUN_CREDIT_CAP = 1_500;
export const PREVIEW_MONTHLY_DAILY_CREDIT_CAP = 20_000;
/**
 * An empty/timeout answer while regenerating a listing that already has a good record is most
 * likely transient, so it retries in hours (still bounded and exponential) to stay inside the
 * freshness window. New listings keep the daily backoff.
 */
const GAP_TRANSIENT_BASE_MS = 2 * 60 * 60 * 1000;
const TRANSIENT_GAP = /^provider_[a-z]+_empty$/;

export function gapBackoffMs(attempts: number, error?: string, hasRecord = false): number {
  const base = hasRecord && error && TRANSIENT_GAP.test(error) ? GAP_TRANSIENT_BASE_MS : GAP_BACKOFF_BASE_MS;
  return Math.min(GAP_BACKOFF_MAX_MS, base * 2 ** Math.max(0, attempts - 1));
}

export function inGapBackoff(gap: RatingProviderGap | undefined, now: Date, hasRecord = false): boolean {
  return !!gap && now.getTime() - Date.parse(gap.at) < gapBackoffMs(gap.attempts, gap.error, hasRecord);
}

export type PreviewTarget = {
  ticker: string;
  origin: RatingProviderOrigin;
  /**
   * `rollover`: archive listing whose frozen archive has no row for `monthEnd` yet (fallback prepared ahead).
   * `supplement_rollover`: supplementary archived listing with no Preview record yet, past its last archived month.
   */
  reason: "missing" | "new_month" | "forced" | "rollover" | "supplement_rollover";
  /** Last month-end row the listing currently serves (deadline = 35 days after it). */
  lastMonth?: string;
};

/** Month-end work is paid from the monthly allowance; everything else from the regular caps. */
export function isMonthlyTarget(t: PreviewTarget): boolean {
  return t.reason === "new_month" || t.reason === "rollover" || t.reason === "supplement_rollover" || t.origin === "stale_fallback";
}

export function previewRunBudgets(args: {
  dayCredits: number;
  monthlyCredits: number;
  quotaLeft: number;
  maxCredits?: number;
}): { regular: number; monthly: number; total: number } {
  const quota = Math.max(0, args.quotaLeft);
  const regular = Math.max(0, Math.min(args.maxCredits ?? PREVIEW_RUN_CREDIT_CAP, PREVIEW_DAILY_CREDIT_CAP - args.dayCredits, quota));
  const monthly = Math.max(0, Math.min(args.maxCredits ?? PREVIEW_MONTHLY_RUN_CREDIT_CAP, PREVIEW_MONTHLY_DAILY_CREDIT_CAP - args.monthlyCredits, quota));
  return { regular, monthly, total: Math.min(quota, args.maxCredits ?? regular + monthly) };
}

const ORIGIN_RANK: Record<RatingProviderOrigin, number> = { index: 0, request: 1, stale_fallback: 2, extra: 3 };

/**
 * Listings to (re)generate, in priority order: uncovered index/extra members, queued requests,
 * then Preview records whose last month-end row is older than `monthEnd`. Archive tickers are
 * never targeted, supplementary archived listings only for months after their archive; failed
 * listings wait out their backoff.
 */
export function planPreviewTargets(args: {
  universe: { ticker: string; indexes: string[] }[];
  archive: ReadonlySet<string>;
  manifest: RatingProviderManifest;
  requests: readonly { ticker: string }[];
  monthEnd: string;
  now: Date;
  /** Supplementary archived listings → last archived month-end; Preview only fills later months. */
  supplementLastMonth?: Readonly<Record<string, string>>;
  /** Archive members whose archived score is stale at the latest close (fallback Preview allowed). */
  staleArchive?: ReadonlySet<string>;
  /**
   * Archive listing → its last archived month-end. Listings whose archive ends before `monthEnd`
   * get their fallback Preview prepared ahead of the 35-day deadline (read-time precedence still
   * serves the archive until it is stale).
   */
  archiveLastMonth?: Readonly<Record<string, string>>;
}): PreviewTarget[] {
  const out: PreviewTarget[] = [];
  const seen = new Set<string>();
  const rollover = (t: string) => {
    const last = args.archiveLastMonth?.[t];
    return last !== undefined && last < args.monthEnd;
  };
  const push = (ticker: string, origin: RatingProviderOrigin, reason: PreviewTarget["reason"], lastMonth?: string) => {
    if (seen.has(ticker)) return;
    if (args.archive.has(ticker) && !args.staleArchive?.has(ticker) && !rollover(ticker)) return;
    const archivedThrough = args.supplementLastMonth?.[ticker];
    if (archivedThrough && args.monthEnd <= archivedThrough) return;
    if (inGapBackoff(args.manifest.gaps[ticker], args.now, Boolean(args.manifest.entries[ticker]))) return;
    seen.add(ticker);
    out.push({ ticker, origin, reason, ...(lastMonth ? { lastMonth } : {}) });
  };
  for (const m of args.universe) {
    if (args.manifest.entries[m.ticker]) continue;
    if (args.supplementLastMonth?.[m.ticker]) continue;
    if (args.archive.has(m.ticker) && !args.staleArchive?.has(m.ticker)) continue;
    const origin = args.archive.has(m.ticker) ? "stale_fallback" : m.indexes.includes("EXTRA") && m.indexes.length === 1 ? "extra" : "index";
    push(m.ticker, origin, "missing");
  }
  for (const r of args.requests) if (!args.manifest.entries[r.ticker]) push(r.ticker, "request", "missing");
  for (const t of [...(args.staleArchive ?? [])].sort()) if (!args.manifest.entries[t]) push(t, "stale_fallback", "missing");

  // Month-end work, earliest freshness deadline first, then index members, requests, fallbacks, extras.
  const monthly: PreviewTarget[] = [];
  for (const [ticker, e] of Object.entries(args.manifest.entries)) {
    if (e.lastMonth < args.monthEnd) monthly.push({ ticker, origin: e.origin, reason: "new_month", lastMonth: e.lastMonth });
  }
  for (const [ticker, last] of Object.entries(args.archiveLastMonth ?? {})) {
    if (!args.manifest.entries[ticker] && last < args.monthEnd) monthly.push({ ticker, origin: "stale_fallback", reason: "rollover", lastMonth: last });
  }
  const members = new Map(args.universe.map((m) => [m.ticker, m]));
  for (const [ticker, last] of Object.entries(args.supplementLastMonth ?? {})) {
    if (args.manifest.entries[ticker] || args.archive.has(ticker) || last >= args.monthEnd) continue;
    const m = members.get(ticker);
    const origin = m ? (m.indexes.includes("EXTRA") && m.indexes.length === 1 ? "extra" : "index") : (args.manifest.gaps[ticker]?.origin ?? "index");
    monthly.push({ ticker, origin, reason: "supplement_rollover", lastMonth: last });
  }
  monthly.sort(
    (a, b) => (a.lastMonth ?? "").localeCompare(b.lastMonth ?? "") || ORIGIN_RANK[a.origin] - ORIGIN_RANK[b.origin] || a.ticker.localeCompare(b.ticker),
  );
  for (const t of monthly) push(t.ticker, t.origin, t.reason, t.lastMonth);
  return out;
}

/**
 * Provider-failure guard: a regenerated record must not lose coverage the previous one had
 * (shorter price history, earlier last close or month, or — under the same rules — fewer month
 * rows or verified reports). Returns the reason to keep the previous record, or null.
 */
export function providerRegression(
  prev: { record: { dates: string[]; months: unknown[][] }; entry: RatingProviderEntry } | null,
  next: { record: { dates: string[]; months: unknown[][] }; reports: number },
): string | null {
  if (!prev) return null;
  const p = prev.record;
  const n = next.record;
  if ((n.dates.at(-1) ?? "") < (p.dates.at(-1) ?? "")) return "last_close_regressed";
  if (n.dates.length < p.dates.length * 0.95) return "price_history_shrank";
  if (String(n.months.at(-1)?.[0] ?? "") < String(p.months.at(-1)?.[0] ?? "")) return "last_month_regressed";
  if (prev.entry.method === PREVIEW_METHOD_VERSION) {
    if (n.months.length < p.months.length * 0.9) return "month_rows_shrank";
    if (prev.entry.reports && next.reports < prev.entry.reports * 0.9) return "reports_shrank";
  }
  return null;
}
