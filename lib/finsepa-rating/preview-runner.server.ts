import "server-only";

import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

import {
  PREVIEW_CREDITS_PER_LISTING,
  PREVIEW_METHOD_VERSION,
  PREVIEW_DAILY_CREDIT_CAP,
  PREVIEW_MONTHLY_DAILY_CREDIT_CAP,
  PREVIEW_QUOTA_HEADROOM,
  isMonthlyTarget,
  isUniverseRefreshDue,
  previewRunBudgets,
  emptyProviderManifest,
  emptyRequestQueue,
  enqueueRatingRequest,
  planPreviewTargets,
  providerRegression,
  type EnqueueResult,
  type PreviewTarget,
  type RatingProviderManifest,
  type RatingRequestQueue,
} from "@/lib/finsepa-rating/preview";
import { previewExchangeOverride } from "@/lib/finsepa-rating/bulk";
import { generateProviderRecord } from "@/lib/finsepa-rating/provider-generate";
import { fetchProviderInputs, newSharedSeries, type SharedSeries } from "@/lib/finsepa-rating/provider-fetch.server";
import { eodhdQuota, type ProviderCallCounter } from "@/lib/finsepa-rating/provider.server";
import { normalizeRatingTicker } from "@/lib/finsepa-rating/record";
import { ratingStorageMode } from "@/lib/finsepa-rating/object-store.server";
import { acquireFileLock } from "@/lib/finsepa-rating/refresh-runner.server";
import { latestCompletedSession, latestMonthEndSession, newYorkClock } from "@/lib/finsepa-rating/sessions";
import {
  listArchiveTickers,
  listStaleArchiveTickers,
  listSupplementTickers,
  loadProviderManifest,
  loadSupplementManifest,
  loadRatingManifest,
  loadRatingRecord,
  loadRatingTail,
  providerDir,
  ratingDataDir,
  writeProviderManifest,
  writeProviderRecord,
} from "@/lib/finsepa-rating/store.server";
import { loadRatingUniverse, refreshRatingUniverse } from "@/lib/finsepa-rating/universe.server";

export const lockFile = () => path.join(providerDir(), ".generate.lock");
const stateFile = () => path.join(providerDir(), "state.json");
const queueFile = () => path.join(providerDir(), "requests.json");
const xsectionFile = () => path.join(providerDir(), "xsection.json");
const logFile = () => path.join(providerDir(), "generate-log.jsonl");

/** First month-end with archive cross-section percentiles used for Preview drivers. */
const XSECTION_FROM = "2017-01-01";

type PreviewRunState = {
  version: 1;
  /** `credits` includes `monthlyCredits` (month-end regeneration and archive rollover). */
  day: { date: string; credits: number; calls: number; monthlyCredits?: number };
  lastRun: { at: string; trigger: string; summary: PreviewRunSummary } | null;
};

export type PreviewRunSummary = {
  target: { session: string; monthEnd: string };
  planned: number;
  attempted: number;
  generated: number;
  failed: number;
  deferred: number;
  calls: number;
  credits: number;
  universe: { refreshed: boolean; members: number | null; kept: string[] };
  stoppedBy: "done" | "run_cap" | "daily_cap" | "quota" | "time" | null;
  errors: Record<string, number>;
  /** Credits of this run paid from the monthly allowance (subset of `credits`). */
  monthlyCredits?: number;
  /** Shared S&P 500 / FX series reused from the per-session cache. */
  sharedCached?: boolean;
};

export type PreviewRunOutcome =
  | { status: "locked" }
  | { status: "skipped"; reason: "quota_unknown" | "quota_low" | "daily_cap" | "no_universe" }
  | { status: "up_to_date"; target: { session: string; monthEnd: string } }
  | { status: "ran"; summary: PreviewRunSummary; results: { ticker: string; origin: string; status: "generated" | "failed"; note: string }[] };

function readJson<T>(file: string): T | null {
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    return null;
  }
}

function writeJson(file: string, value: unknown): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, JSON.stringify(value));
  renameSync(tmp, file);
}

function loadState(day: string): PreviewRunState {
  const s = readJson<PreviewRunState>(stateFile());
  const base: PreviewRunState = s?.version === 1 ? s : { version: 1, day: { date: day, credits: 0, calls: 0 }, lastRun: null };
  if (base.day.date !== day) base.day = { date: day, credits: 0, calls: 0 };
  return base;
}

export function loadRequestQueue(day: string): RatingRequestQueue {
  const q = readJson<RatingRequestQueue>(queueFile());
  return q?.version === 1 ? q : emptyRequestQueue(day);
}

/** Pro on-demand request for an uncovered listing; validated later by the scheduler (no provider call here). */
export function requestPreviewRating(rawTicker: string, now = new Date()): EnqueueResult {
  const ticker = normalizeRatingTicker(rawTicker);
  const day = newYorkClock(now).ymd;
  const { queue, result } = enqueueRatingRequest(loadRequestQueue(day), ticker, now, day);
  if (result === "queued") writeJson(queueFile(), queue);
  return result;
}

export function previewRequestStatus(rawTicker: string, now = new Date()): "queued" | "unavailable" | null {
  const ticker = normalizeRatingTicker(rawTicker);
  if (loadRequestQueue(newYorkClock(now).ymd).items.some((i) => i.ticker === ticker)) return "queued";
  const gap = loadProviderManifest()?.gaps[ticker];
  return gap && gap.origin === "request" ? "unavailable" : null;
}

let staleCache: { key: string; tickers: string[] } | null = null;

/** Stale archive members, recomputed at most once per New York day and archive import. */
function staleArchiveTickers(day: string): string[] {
  const key = `${day}:${loadRatingManifest()?.importedAt}:${loadRatingManifest()?.monthlyIngests?.length ?? 0}`;
  if (staleCache?.key !== key) staleCache = { key, tickers: listStaleArchiveTickers() };
  return staleCache.tickers;
}

/** Archive listing → last archived month-end (rollover planning), cached per archive import. */
let archiveMonthsCache: { key: string; months: Record<string, string> } | null = null;
function archiveLastMonths(): Record<string, string> {
  const m = loadRatingManifest();
  const key = `${m?.importedAt}:${m?.monthlyIngests?.length ?? 0}:${m?.tickers.length ?? 0}`;
  if (archiveMonthsCache?.key !== key) {
    const months: Record<string, string> = {};
    for (const t of listArchiveTickers()) {
      const last = loadRatingTail(t)?.lastMonth;
      if (last != null) months[t] = last;
    }
    archiveMonthsCache = { key, months };
  }
  return archiveMonthsCache.months;
}

const sharedFile = () => path.join(providerDir(), "shared-series.json");

/** S&P 500 / FX closes shared by every listing; reused across runs for the same session. */
function loadSharedSeries(session: string): { shared: SharedSeries; cached: boolean } {
  const s = readJson<{ session: string; spx: SharedSeries["spx"]; fx: [string, { date: string; close: number }[]][] }>(sharedFile());
  if (s?.session === session && s.spx?.length) return { shared: { spx: s.spx, fx: new Map(s.fx) }, cached: true };
  return { shared: newSharedSeries(), cached: false };
}

function saveSharedSeries(session: string, shared: SharedSeries): void {
  if (!shared.spx?.length) return;
  writeJson(sharedFile(), { session, spx: shared.spx, fx: [...shared.fx.entries()].filter(([, v]) => v?.length) });
}

function readProviderRecord(ticker: string): { dates: string[]; months: unknown[][] } | null {
  return readJson(path.join(providerDir(), "tickers", `${ticker}.json`));
}

/** Archive cross-section (sorted values of metric cols 12..22 per month-end), rebuilt when the archive changes. */
/** Bulk-validated OTCQX/OTCQB tickers (`bulk/otc-published.json`); empty when absent or invalid. */
export function loadBulkOtcWhitelist(): Set<string> {
  const list = readJson<unknown>(path.join(ratingDataDir(), "bulk", "otc-published.json"));
  return new Set(Array.isArray(list) ? list.filter((t): t is string => typeof t === "string").map(normalizeRatingTicker) : []);
}

export function loadCrossSection(): Record<string, number[][]> {
  const manifest = loadRatingManifest();
  if (!manifest) return {};
  const key = `${manifest.importedAt}:${manifest.monthlyIngests?.length ?? 0}:${manifest.tickers.length}`;
  const cached = readJson<{ key: string; months: Record<string, number[][]> }>(xsectionFile());
  if (cached?.key === key) return cached.months;
  // The storage mirror holds only the records a job pulled; never rebuild percentiles from a subset.
  if (ratingStorageMode() === "supabase") throw new Error("rating_xsection_unavailable");
  const months: Record<string, number[][]> = {};
  for (const t of listArchiveTickers()) {
    const record = loadRatingRecord(t);
    for (const row of record?.months ?? []) {
      const m = String(row[0]);
      if (m < XSECTION_FROM) continue;
      const cols = (months[m] ??= Array.from({ length: 11 }, () => []));
      for (let k = 0; k < 11; k++) {
        const v = row[12 + k];
        if (typeof v === "number" && Number.isFinite(v)) cols[k]!.push(v);
      }
    }
  }
  for (const cols of Object.values(months)) for (const c of cols) c.sort((a, b) => a - b);
  writeJson(xsectionFile(), { key, months });
  return months;
}

/**
 * Idempotent Preview generation for index members outside the archive (plus extras and Pro
 * requests): missing listings first, then records behind the latest completed month-end.
 * Bounded by per-run and per-day credit caps and the plan's remaining daily quota.
 */
export async function runPreviewGeneration(args: {
  trigger: string;
  now?: Date;
  maxCredits?: number;
  tickers?: string[];
  /** With `tickers`: regenerate those existing records even if up to date (same caps and guards). */
  force?: boolean;
  refreshUniverse?: "auto" | "force" | "never";
  /** Stop starting new listings after this time (epoch ms); remaining work stays planned. */
  deadlineAt?: number;
  /** Called before each listing is generated (storage mode pulls its previous record). */
  beforeTarget?: (ticker: string) => Promise<void>;
}): Promise<PreviewRunOutcome> {
  const now = args.now ?? new Date();
  const release = acquireFileLock(lockFile(), now);
  if (!release) return { status: "locked" };
  try {
    const day = newYorkClock(now).ymd;
    const session = latestCompletedSession(now);
    const monthEnd = latestMonthEndSession(session);
    const target = { session, monthEnd };
    const archive = new Set(listArchiveTickers());
    const supplementLastMonth = Object.fromEntries(
      listSupplementTickers().map((t) => [t, loadSupplementManifest()!.checks[t]?.lastMonth ?? "9999-12-31"]),
    );
    const queue = loadRequestQueue(day);
    const planFor = (members: { ticker: string; indexes: string[] }[], manifest: RatingProviderManifest) => {
      const memberSet = new Set(members.map((m) => m.ticker));
      const staleArchive = new Set(staleArchiveTickers(day).filter((t) => memberSet.has(t)));
      const plan = planPreviewTargets({
        universe: members,
        archive,
        manifest,
        requests: queue.items,
        monthEnd,
        now,
        supplementLastMonth,
        staleArchive,
        archiveLastMonth: archiveLastMonths(),
      });
      if (!args.tickers?.length) return plan;
      const only = new Set(args.tickers.map(normalizeRatingTicker));
      const out = plan.filter((p) => only.has(p.ticker));
      if (args.force) {
        for (const t of only) {
          const e = manifest.entries[t];
          if (!e || out.some((p) => p.ticker === t)) continue;
          if (archive.has(t) && !staleArchive.has(t)) continue;
          if (supplementLastMonth[t] && monthEnd <= supplementLastMonth[t]!) continue;
          out.push({ ticker: t, origin: e.origin, reason: "forced" });
        }
      }
      return out;
    };

    let universe = loadRatingUniverse();
    const universeDue = isUniverseRefreshDue(universe, now, args.refreshUniverse ?? "auto");
    const manifest: RatingProviderManifest = structuredClone(loadProviderManifest() ?? emptyProviderManifest(now.toISOString()));
    // No provider call (not even the quota check) when nothing is pending.
    if (!universeDue && !planFor(universe?.members ?? [], manifest).length) return { status: "up_to_date", target };

    const state = loadState(day);
    const monthlySpent = state.day.monthlyCredits ?? 0;
    const regularSpent = state.day.credits - monthlySpent;
    const capsLeft = previewRunBudgets({ dayCredits: regularSpent, monthlyCredits: monthlySpent, quotaLeft: Infinity, maxCredits: args.maxCredits });
    if (capsLeft.regular < PREVIEW_CREDITS_PER_LISTING && capsLeft.monthly < PREVIEW_CREDITS_PER_LISTING) return { status: "skipped", reason: "daily_cap" };
    const quota = await eodhdQuota();
    if (!quota || !quota.limit) return { status: "skipped", reason: "quota_unknown" };
    const quotaLeft = quota.limit - quota.used - PREVIEW_QUOTA_HEADROOM;
    if (quotaLeft < PREVIEW_CREDITS_PER_LISTING) return { status: "skipped", reason: "quota_low" };
    const budgets = previewRunBudgets({ dayCredits: regularSpent, monthlyCredits: monthlySpent, quotaLeft, maxCredits: args.maxCredits });
    const budget = budgets.regular;

    const counter: ProviderCallCounter = { calls: 0, credits: 0 };
    const universeInfo: PreviewRunSummary["universe"] = { refreshed: false, members: universe?.members.length ?? null, kept: [] };
    if (universeDue && budget >= 30 + PREVIEW_CREDITS_PER_LISTING) {
      const r = await refreshRatingUniverse(counter, now);
      universe = r.universe;
      Object.assign(universeInfo, { refreshed: true, members: universe.members.length, kept: r.kept });
    }
    if (!universe) return { status: "skipped", reason: "no_universe" };
    const plan: PreviewTarget[] = planFor(universe.members, manifest);
    if (!plan.length && !universeInfo.refreshed) return { status: "up_to_date", target };

    const xsection = loadCrossSection();
    const otcWhitelist = loadBulkOtcWhitelist();
    const { shared, cached: sharedCached } = loadSharedSeries(session);
    const results: { ticker: string; origin: string; status: "generated" | "failed"; note: string }[] = [];
    const errors: Record<string, number> = {};
    const handledRequests = new Set<string>();
    let stoppedBy: PreviewRunSummary["stoppedBy"] = "done";
    const spent = { regular: counter.credits, monthly: 0 };
    const capReason = (bucket: "regular" | "monthly"): NonNullable<PreviewRunSummary["stoppedBy"]> => {
      const b = budgets[bucket];
      if (b === Math.max(0, quotaLeft)) return "quota";
      const dayLeft = bucket === "regular" ? PREVIEW_DAILY_CREDIT_CAP - regularSpent : PREVIEW_MONTHLY_DAILY_CREDIT_CAP - monthlySpent;
      return b === dayLeft ? "daily_cap" : "run_cap";
    };
    // Shared S&P 500 / FX series cost up to 2 credits on top of the first listing.
    for (const t of plan) {
      if (args.deadlineAt && Date.now() >= args.deadlineAt) {
        if (stoppedBy === "done") stoppedBy = "time";
        break;
      }
      const bucket = isMonthlyTarget(t) ? "monthly" : "regular";
      if (counter.credits + PREVIEW_CREDITS_PER_LISTING + 2 > budgets.total) {
        stoppedBy = budgets.total === Math.max(0, quotaLeft) ? "quota" : "run_cap";
        break;
      }
      if (spent[bucket] + PREVIEW_CREDITS_PER_LISTING + 2 > budgets[bucket]) {
        if (stoppedBy === "done") stoppedBy = capReason(bucket);
        continue;
      }
      if (args.beforeTarget) await args.beforeTarget(t.ticker);
      const before = counter.credits;
      const exchanges = previewExchangeOverride(t.ticker, Boolean(manifest.entries[t.ticker]), otcWhitelist);
      const fetched = await fetchProviderInputs(t.ticker, session, day, shared, counter, exchanges ? { exchanges } : {});
      spent[bucket] += counter.credits - before;
      const generated = "error" in fetched ? fetched : generateProviderRecord({ ...fetched.inputs, xsection });
      const at = new Date().toISOString();
      if ("error" in generated) {
        const prev = manifest.gaps[t.ticker];
        manifest.gaps[t.ticker] = { error: generated.error, at, attempts: (prev?.attempts ?? 0) + 1, origin: manifest.entries[t.ticker]?.origin ?? t.origin };
        const k = generated.error.replace(/_[A-Z]{3}$/, "");
        errors[k] = (errors[k] ?? 0) + 1;
        results.push({ ticker: t.ticker, origin: t.origin, status: "failed", note: generated.error });
      } else {
        const { record, notes } = generated;
        const fund = "inputs" in fetched ? fetched.inputs.fundamentals : null;
        const reports = (fund?.quarterly.length ?? 0) + (fund?.annual.length ?? 0);
        const prevEntry = manifest.entries[t.ticker];
        const prevRecord = prevEntry ? readProviderRecord(t.ticker) : null;
        const regression = providerRegression(prevRecord && prevEntry ? { record: prevRecord, entry: prevEntry } : null, { record, reports });
        if (regression) {
          // Keep the previous good record; a degraded provider response never replaces it.
          const prev = manifest.gaps[t.ticker];
          manifest.gaps[t.ticker] = { error: `regression_guard_${regression}`, at, attempts: (prev?.attempts ?? 0) + 1, origin: prevEntry!.origin };
          errors[`regression_guard_${regression}`] = (errors[`regression_guard_${regression}`] ?? 0) + 1;
          results.push({ ticker: t.ticker, origin: t.origin, status: "failed", note: `regression_guard_${regression}` });
        } else {
          writeProviderRecord(record);
          manifest.entries[t.ticker] = {
            generatedAt: at,
            through: record.dates.at(-1)!,
            lastMonth: String(record.months.at(-1)![0]),
            reportCurrency: fund?.reportCurrency ?? null,
            notes,
            origin: prevEntry?.origin ?? t.origin,
            reports,
            method: PREVIEW_METHOD_VERSION,
          };
          delete manifest.gaps[t.ticker];
          results.push({ ticker: t.ticker, origin: t.origin, status: "generated", note: notes.join(",") });
        }
      }
      if (t.origin === "request") handledRequests.add(t.ticker);
      manifest.updatedAt = at;
      writeProviderManifest(manifest);
    }

    if (handledRequests.size) {
      const latest = loadRequestQueue(day);
      writeJson(queueFile(), { ...latest, items: latest.items.filter((i) => !handledRequests.has(i.ticker)) });
    }
    const summary: PreviewRunSummary = {
      target,
      planned: plan.length,
      attempted: results.length,
      generated: results.filter((r) => r.status === "generated").length,
      failed: results.filter((r) => r.status === "failed").length,
      deferred: plan.length - results.length,
      calls: counter.calls,
      credits: counter.credits,
      universe: universeInfo,
      stoppedBy: results.length === plan.length ? "done" : stoppedBy,
      errors,
      monthlyCredits: spent.monthly,
      sharedCached,
    };
    if (!sharedCached) saveSharedSeries(session, shared);
    state.day.credits += counter.credits;
    state.day.monthlyCredits = monthlySpent + spent.monthly;
    state.day.calls += counter.calls;
    state.lastRun = { at: now.toISOString(), trigger: args.trigger, summary };
    writeJson(stateFile(), state);
    appendFileSync(logFile(), `${JSON.stringify({ at: now.toISOString(), trigger: args.trigger, ...summary })}\n`);
    return { status: "ran", summary, results };
  } finally {
    release();
  }
}
