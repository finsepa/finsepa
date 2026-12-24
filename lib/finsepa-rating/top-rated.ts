/**
 * Top rated stocks (Explore): a compact summary of the latest confirmed, displayed Classic score per
 * covered stock, built offline from the persisted ratings (`index/top-rated.json`), and the pure
 * selection the API serves from it. Nothing here scores, fetches or generates ratings.
 */

import { sessionsBetween } from "@/lib/finsepa-rating/sessions";
import type { RatingFullPayload } from "@/lib/finsepa-rating/types";
import { RATING_GREEN_MIN, ratingZoneFor, type RatingZoneId } from "@/lib/finsepa-rating/zones";

export const TOP_RATED_SUMMARY_REL = "index/top-rated.json";
export const TOP_RATED_LIMIT = 20;
export const TOP_RATED_STRONG_BUY_MIN = 85;
export const TOP_RATED_BUY_MIN = RATING_GREEN_MIN;
/** A summarized close stays current while the stored close is at most this many sessions newer. */
export const TOP_RATED_MAX_SESSION_LAG = 1;

/** [company name, confirmed score, scored close, latest stored close] at build time. */
export type TopRatedSummaryRow = [name: string, score: number, scored: string, close: string];

export type TopRatedSummary = {
  version: 1;
  builtAt: string;
  /** Rows below this score are not stored (they can never be selected). */
  minScore: number;
  rows: Record<string, TopRatedSummaryRow>;
  /** Latest completed session a scheduled build targeted (absent on manual local builds). */
  session?: string;
  /** Newest score date among the stored rows (scheduled builds). */
  asOf?: string | null;
};

export type TopRatedItem = {
  rank: number;
  ticker: string;
  name: string;
  score: number;
  zone: RatingZoneId;
  /** Close the score is confirmed for. */
  asOf: string;
};

const YMD = /^\d{4}-\d{2}-\d{2}$/;

/** Summary row for a served payload, or null when it is unrated, stale, not at its latest close or below Buy. */
export function summarizeRatingPayload(payload: RatingFullPayload | null): TopRatedSummaryRow | null {
  const score = payload?.current?.score;
  if (!payload || score == null || !Number.isInteger(score) || score < TOP_RATED_BUY_MIN || score > 100) return null;
  if (payload.asOf.stale || !payload.asOf.scored || payload.asOf.scored !== payload.asOf.close) return null;
  return [payload.name, score, payload.asOf.scored, payload.asOf.close];
}

export function isTopRatedSummary(value: unknown): value is TopRatedSummary {
  const v = value as TopRatedSummary | null;
  return !!v && v.version === 1 && typeof v.builtAt === "string" && !!v.rows && typeof v.rows === "object";
}

function validRow(row: unknown): row is TopRatedSummaryRow {
  if (!Array.isArray(row) || row.length !== 4) return false;
  const [name, score, scored, close] = row as unknown[];
  return (
    typeof name === "string" &&
    typeof score === "number" &&
    Number.isInteger(score) &&
    score >= 0 &&
    score <= 100 &&
    typeof scored === "string" &&
    YMD.test(scored) &&
    scored === close
  );
}

export type TopRatedSelectOptions = {
  limit?: number;
  /** Still covered by the archive, supplement or Preview manifests. */
  isCovered?: (ticker: string) => boolean;
  /** Latest stored close (record or daily overlay) from the compact index; null = unknown. */
  latestClose?: (ticker: string) => string | null;
  /** Plan gate (Free: sample tickers only). Applied before ranking. */
  allow?: (ticker: string) => boolean;
};

/** Obsolete: the stored close moved more than {@link TOP_RATED_MAX_SESSION_LAG} sessions past the summarized one. */
export function isSummaryRowObsolete(row: TopRatedSummaryRow, latestClose: string | null): boolean {
  if (!latestClose || latestClose <= row[3]) return false;
  return sessionsBetween(row[3], latestClose).length > TOP_RATED_MAX_SESSION_LAG;
}

/**
 * Strong Buy (≥85) first, then Buy (≥70) fills up to `limit`; score descending, then ticker.
 * Skips invalid, uncovered, obsolete and disallowed rows.
 */
export function selectTopRated(summary: TopRatedSummary | null, opts: TopRatedSelectOptions = {}): TopRatedItem[] {
  if (!summary) return [];
  const limit = opts.limit ?? TOP_RATED_LIMIT;
  const eligible: { ticker: string; row: TopRatedSummaryRow }[] = [];
  for (const [ticker, row] of Object.entries(summary.rows)) {
    if (!validRow(row) || row[1] < TOP_RATED_BUY_MIN) continue;
    if (opts.allow && !opts.allow(ticker)) continue;
    if (opts.isCovered && !opts.isCovered(ticker)) continue;
    if (opts.latestClose && isSummaryRowObsolete(row, opts.latestClose(ticker))) continue;
    eligible.push({ ticker, row });
  }
  const byRank = (a: (typeof eligible)[number], b: (typeof eligible)[number]) =>
    b.row[1] - a.row[1] || (a.ticker < b.ticker ? -1 : a.ticker > b.ticker ? 1 : 0);
  const strong = eligible.filter((e) => e.row[1] >= TOP_RATED_STRONG_BUY_MIN).sort(byRank);
  const buy = eligible.filter((e) => e.row[1] < TOP_RATED_STRONG_BUY_MIN).sort(byRank);
  return [...strong, ...buy].slice(0, Math.max(0, limit)).map(({ ticker, row }, i) => ({
    rank: i + 1,
    ticker,
    name: row[0],
    score: row[1],
    zone: ratingZoneFor(row[1])!.id,
    asOf: row[2],
  }));
}

// ── Scheduled rebuild (production writer) ─────────────────────────────────────────────────────

/** Partial scheduled build, resumed across runs until every covered ticker is scanned. */
export const TOP_RATED_BUILD_REL = "index/top-rated-build.json";

export type TopRatedBuildProgress = {
  version: 1;
  session: string;
  startedAt: string;
  /** Tickers are scanned in ascending order; everything up to and including this one is done. */
  cursor: string | null;
  scanned: number;
  /** Covered tickers whose payload could not be read (objects missing / unreadable). */
  missing: number;
  rows: TopRatedSummary["rows"];
  /** Set when the finished scan was refused; the session is retried after {@link TOP_RATED_REFUSED_RETRY_MS}. */
  refused?: { reason: TopRatedGuardReason; at: string };
};

export const TOP_RATED_REFUSED_RETRY_MS = 6 * 60 * 60_000;

/** A refused scan for this session that is still inside its retry back-off. */
export function topRatedRefusalActive(progress: TopRatedBuildProgress | null, session: string, now: Date): boolean {
  if (!progress?.refused || progress.session !== session) return false;
  return now.getTime() - Date.parse(progress.refused.at) < TOP_RATED_REFUSED_RETRY_MS;
}

export function isTopRatedBuildProgress(value: unknown): value is TopRatedBuildProgress {
  const v = value as TopRatedBuildProgress | null;
  return (
    !!v &&
    v.version === 1 &&
    typeof v.session === "string" &&
    YMD.test(v.session) &&
    typeof v.scanned === "number" &&
    typeof v.missing === "number" &&
    !!v.rows &&
    typeof v.rows === "object"
  );
}

/** Closes still missing for the target session that a build tolerates (delisted / exempted laggards). */
export function topRatedLaggardAllowance(total: number): number {
  return Math.max(25, Math.ceil(total * 0.02));
}

export type TopRatedBuildDecision = "up_to_date" | "waiting_for_closes" | "build";

export type TopRatedGuardReason = "no_coverage" | "incomplete_coverage" | "missing_payloads" | "empty" | "stale_scores";

/**
 * Before a build: the coverage manifests must be present and list (nearly) every indexed ticker, so
 * a missing or truncated manifest can never shrink the summary.
 */
export function topRatedCoverageGuard(args: { manifestsPresent: boolean; covered: number; indexed: number }): TopRatedGuardReason | null {
  if (!args.manifestsPresent || args.covered === 0 || args.indexed === 0) return "no_coverage";
  if (args.covered < Math.ceil(args.indexed * 0.9)) return "incomplete_coverage";
  return null;
}

/**
 * Before publishing a finished build: refuse unreadable payloads beyond the laggard allowance, an
 * empty result, or scores whose newest date is more than {@link TOP_RATED_MAX_SESSION_LAG} sessions
 * behind the target session. A refused build never replaces the published summary.
 */
export function topRatedPublishGuard(summary: TopRatedSummary, args: { total: number; missing: number; target: string }): TopRatedGuardReason | null {
  if (args.total === 0) return "no_coverage";
  if (args.missing > topRatedLaggardAllowance(args.total)) return "missing_payloads";
  const dates = Object.values(summary.rows).map((r) => r[2]);
  if (!dates.length) return "empty";
  const newest = dates.reduce((m, d) => (d > m ? d : m));
  if (newest > args.target || sessionsBetween(newest, args.target).length > TOP_RATED_MAX_SESSION_LAG) return "stale_scores";
  return null;
}

/**
 * One build per completed session, started once the close refresh has caught up. A summary already
 * two or more sessions behind is rebuilt regardless, so rows never age out while closes lag.
 */
export function topRatedBuildDecision(args: {
  summarySession: string | null | undefined;
  target: string;
  behind: number;
  total: number;
}): TopRatedBuildDecision {
  const { summarySession, target } = args;
  if (summarySession && summarySession >= target) return "up_to_date";
  if (args.behind <= topRatedLaggardAllowance(args.total)) return "build";
  if (!summarySession || sessionsBetween(summarySession, target).length >= 2) return "build";
  return "waiting_for_closes";
}

export type TopRatedBuildStepDeps = {
  /** Covered tickers (any order; scanned ascending). */
  tickers: readonly string[];
  progress: TopRatedBuildProgress | null;
  session: string;
  now: Date;
  /** No new batch starts at or after this time (ms since epoch). */
  deadlineAt: number;
  clock?: () => number;
  batchSize?: number;
  /** Makes the batch's payload objects readable (storage pull); `release` frees them afterwards. */
  prepare?: (batch: readonly string[]) => Promise<void>;
  release?: (batch: readonly string[]) => void;
  payload: (ticker: string) => RatingFullPayload | null;
};

export type TopRatedBuildStep = {
  progress: TopRatedBuildProgress;
  /** Set once every ticker is scanned. */
  summary: TopRatedSummary | null;
  processed: number;
  total: number;
};

/** Advances (or starts) the session's build by whole batches until done or the deadline passes. */
export async function runTopRatedBuildStep(deps: TopRatedBuildStepDeps): Promise<TopRatedBuildStep> {
  const clock = deps.clock ?? Date.now;
  const batchSize = Math.max(1, deps.batchSize ?? 40);
  const sorted = [...new Set(deps.tickers)].sort();
  const progress: TopRatedBuildProgress =
    deps.progress && deps.progress.session === deps.session && !deps.progress.refused
      ? { ...deps.progress, rows: { ...deps.progress.rows } }
      : { version: 1, session: deps.session, startedAt: deps.now.toISOString(), cursor: null, scanned: 0, missing: 0, rows: {} };
  const cursor = progress.cursor;
  const pending = cursor == null ? sorted : sorted.filter((t) => t > cursor);
  let processed = 0;
  for (let i = 0; i < pending.length && clock() < deps.deadlineAt; i += batchSize) {
    const batch = pending.slice(i, i + batchSize);
    await deps.prepare?.(batch);
    try {
      for (const t of batch) {
        const p = deps.payload(t);
        if (!p) progress.missing++;
        const row = summarizeRatingPayload(p);
        if (row) progress.rows[t] = row;
        else delete progress.rows[t];
      }
    } finally {
      deps.release?.(batch);
    }
    progress.cursor = batch[batch.length - 1]!;
    progress.scanned += batch.length;
    processed += batch.length;
  }
  const done = processed >= pending.length;
  const asOf = Object.values(progress.rows).reduce<string | null>((m, r) => (m == null || r[2] > m ? r[2] : m), null);
  const summary: TopRatedSummary | null = done
    ? { version: 1, builtAt: deps.now.toISOString(), minScore: TOP_RATED_BUY_MIN, rows: progress.rows, session: deps.session, asOf }
    : null;
  return { progress, summary, processed, total: sorted.length };
}
