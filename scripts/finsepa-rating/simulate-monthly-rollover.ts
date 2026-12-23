/**
 * Offline model of the month-end rollover and daily close spend on the real local coverage (no
 * provider calls, no writes). Drives the production planner/budget functions tick by tick.
 *
 *   NODE_OPTIONS="--require ./tmp/stub-server-only.cjs" npx tsx scripts/finsepa-rating/simulate-monthly-rollover.ts \
 *     [--month-end 2026-12-31] [--other-usage 50000] [--usage-shape front|even] [--fail-rate 0.034] [--tick-min 15]
 */
import { BULK_MAX_FALLBACK } from "@/lib/finsepa-rating/bulk-closes";
import {
  PREVIEW_CREDITS_PER_LISTING,
  PREVIEW_QUOTA_HEADROOM,
  isMonthlyTarget,
  planPreviewTargets,
  previewRunBudgets,
  type RatingProviderManifest,
} from "@/lib/finsepa-rating/preview";
import { addDaysYmd, isSessionComplete, isUsEquitySession, newYorkClock, sessionsBetween } from "@/lib/finsepa-rating/sessions";
import {
  listArchiveTickers,
  listRatingTickers,
  listSupplementTickers,
  loadProviderManifest,
  loadRatingRecord,
  loadSupplementManifest,
} from "@/lib/finsepa-rating/store.server";
import { rolloverProgress } from "@/lib/finsepa-rating/rollover-progress";
import { loadRatingUniverse } from "@/lib/finsepa-rating/universe.server";

const arg = (name: string, d: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1]! : d;
};
const MONTH_END = arg("month-end", "2026-12-31");
const OTHER_USAGE_PER_DAY = Number(arg("other-usage", "50000"));
const FAIL_RATE = Number(arg("fail-rate", "0.034"));
const TICK_MS = Number(arg("tick-min", "15")) * 60_000;
const DAILY_LIMIT = Number(arg("daily-limit", "100000"));
const USAGE_SHAPE = arg("usage-shape", "front");
/** Listings already in gap backoff before the month end: "persist" (default) keeps their failure. */
const PRIOR_GAPS = arg("prior-gaps", "persist");
const DAY_MS = 86_400_000;

/** Deterministic per-ticker draw in [0,1) so runs are reproducible. */
function draw(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return ((h >>> 0) % 100000) / 100000;
}

/** First session on which a month-end row is older than 35 days (score turns grey). */
function deadline(lastMonth: string): string {
  let d = addDaysYmd(lastMonth, 36);
  while (!isUsEquitySession(d)) d = addDaysYmd(d, 1);
  return d;
}

function main() {
  const manifest = structuredClone(loadProviderManifest()) as RatingProviderManifest;
  const archive = new Set(listArchiveTickers());
  const archiveLastMonth: Record<string, string> = {};
  for (const t of archive) archiveLastMonth[t] = String(loadRatingRecord(t)!.months.at(-1)![0]);
  const supplementLastMonth = Object.fromEntries(listSupplementTickers().map((t) => [t, loadSupplementManifest()!.checks[t]?.lastMonth ?? "9999-12-31"]));
  const covered = listRatingTickers().length;
  const universe = loadRatingUniverse()?.members ?? [];

  // Month-end session completes (close + publication delay) — the first tick that sees MONTH_END.
  let now = new Date(`${MONTH_END}T12:00:00Z`);
  while (!isSessionComplete(MONTH_END, now)) now = new Date(now.getTime() + TICK_MS);
  const start = now;
  const end = new Date(start.getTime() + 8 * DAY_MS);

  const byDay = new Map<string, { monthly: number; regular: number; runs: number; generated: number; failed: number }>();
  const state = { nyDay: "", regular: 0, monthly: 0 };
  const quota = { utcDay: "", used: 0 };
  const generatedAt = new Map<string, Date>();
  const plan = (at: Date, m: RatingProviderManifest = manifest) =>
    planPreviewTargets({ universe, archive, manifest: m, requests: [], monthEnd: MONTH_END, now: at, supplementLastMonth, archiveLastMonth });
  const backlog0 = plan(now).length;
  // Everything the rollover owes, including listings currently waiting out a gap backoff.
  const owed = plan(now, { ...manifest, gaps: {} });
  const owedReason = new Map(owed.map((t) => [t.ticker, t]));
  const priorGaps = new Map(Object.entries(manifest.gaps).map(([t, g]) => [t, structuredClone(g)]));
  const attemptLog = new Map<string, { at: string; ok: boolean; error?: string }[]>();
  let firstEmptyPlan: { at: Date; inBackoff: number } | null = null;

  for (; now < end; now = new Date(now.getTime() + TICK_MS)) {
    const nyDay = newYorkClock(now).ymd;
    if (state.nyDay !== nyDay) Object.assign(state, { nyDay, regular: 0, monthly: 0 });
    const utcDay = now.toISOString().slice(0, 10);
    // "front": other account usage lands at the UTC quota reset (worst case for this job).
    if (quota.utcDay !== utcDay) Object.assign(quota, { utcDay, used: USAGE_SHAPE === "front" ? OTHER_USAGE_PER_DAY : 0 });
    if (USAGE_SHAPE !== "front") quota.used += OTHER_USAGE_PER_DAY * (TICK_MS / DAY_MS);

    const due = plan(now);
    if (!due.length) {
      firstEmptyPlan ??= { at: now, inBackoff: [...owedReason.keys()].filter((t) => !generatedAt.has(t)).length };
      continue;
    }
    const quotaLeft = DAILY_LIMIT - quota.used - PREVIEW_QUOTA_HEADROOM;
    if (quotaLeft < PREVIEW_CREDITS_PER_LISTING) continue;
    const budgets = previewRunBudgets({ dayCredits: state.regular, monthlyCredits: state.monthly, quotaLeft });
    const spent = { regular: 0, monthly: 0 };
    const day = (byDay.get(nyDay) ?? byDay.set(nyDay, { monthly: 0, regular: 0, runs: 0, generated: 0, failed: 0 }).get(nyDay))!;
    day.runs++;
    let shared = 2; // S&P 500 + FX once per session (cached across runs after the first)
    if ([...byDay.values()].reduce((s, d) => s + d.runs, 0) > 1) shared = 0;
    for (const t of due) {
      const bucket = isMonthlyTarget(t) ? "monthly" : "regular";
      const cost = PREVIEW_CREDITS_PER_LISTING + shared;
      if (spent.monthly + spent.regular + cost > budgets.total) break;
      if (spent[bucket] + cost > budgets[bucket]) continue;
      spent[bucket] += cost;
      shared = 0;
      const at = now.toISOString();
      const gap = manifest.gaps[t.ticker];
      const attempts = (gap?.attempts ?? 0) + 1;
      const log = attemptLog.get(t.ticker) ?? attemptLog.set(t.ticker, []).get(t.ticker)!;
      // Known data gaps keep failing unless --prior-gaps resolve; others draw per attempt (half
      // transient provider-empty answers, half data gaps with the 24 h backoff).
      const prior = priorGaps.get(t.ticker);
      const priorFails = prior && PRIOR_GAPS === "persist";
      if (priorFails || (draw(`${t.ticker}:${attempts}`) < FAIL_RATE && attempts <= 3)) {
        const error = priorFails ? prior.error : draw(`${t.ticker}:kind`) < 0.5 ? "provider_fundamentals_empty" : "insufficient_price_history";
        manifest.gaps[t.ticker] = { error, at, attempts, origin: t.origin };
        log.push({ at, ok: false, error });
        day.failed++;
        continue;
      }
      log.push({ at, ok: true });
      delete manifest.gaps[t.ticker];
      const prev = manifest.entries[t.ticker];
      manifest.entries[t.ticker] = { ...(prev ?? { reportCurrency: "USD", notes: [], origin: t.origin, method: 2 }), generatedAt: at, through: MONTH_END, lastMonth: MONTH_END };
      generatedAt.set(t.ticker, now);
      day.generated++;
    }
    state.regular += spent.regular;
    state.monthly += spent.monthly;
    quota.used += spent.regular + spent.monthly;
    day.monthly += spent.monthly;
    day.regular += spent.regular;
  }

  const remaining = plan(end);
  const progress = rolloverProgress({ owed: owedReason.keys(), priorGaps: new Set(priorGaps.keys()), generatedAt });
  const rolloverDone = progress.completedAt;
  const allDone = progress.completedIncludingPriorGapsAt;
  const hours = (d: Date | null) => (d ? Math.round(((d.getTime() - start.getTime()) / 3_600_000) * 10) / 10 : null);
  const retriedAfterFirstEmpty = firstEmptyPlan
    ? [...attemptLog.values()].filter((log) => log.some((a) => Date.parse(a.at) > firstEmptyPlan!.at.getTime())).length
    : 0;
  const gapReport = (t: string) => {
    const target = owedReason.get(t);
    const lastMonth = target?.lastMonth ?? supplementLastMonth[t];
    const dl = lastMonth ? deadline(lastMonth) : null;
    const gen = generatedAt.get(t);
    return {
      priorGap: priorGaps.get(t) ?? null,
      owedByRollover: target ? { reason: target.reason, origin: target.origin, lastMonth: target.lastMonth ?? null, bucket: isMonthlyTarget(target) ? "monthly" : "regular" } : null,
      attempts: attemptLog.get(t) ?? [],
      resolvedAt: gen?.toISOString() ?? null,
      pendingGap: manifest.gaps[t] ?? null,
      currentRowDeadlineSession: dl,
      servedAfterDeadline: !dl ? "no score (no record yet)" : gen && newYorkClock(gen).ymd < dl ? "fresh Preview" : "grey (stale, not extended)",
    };
  };
  const lastMonths = Object.values(loadProviderManifest()!.entries).map((e) => e.lastMonth);
  const dl = deadline(lastMonths.sort()[0] ?? MONTH_END);
  const late = [...generatedAt.entries()].filter(([, at]) => newYorkClock(at).ymd >= dl).length;
  const sessions = sessionsBetween(MONTH_END, addDaysYmd(MONTH_END, 30)).length;

  console.log(
    JSON.stringify(
      {
        assumptions: {
          monthEnd: MONTH_END,
          otherAccountUsagePerDay: OTHER_USAGE_PER_DAY,
          usageShape: USAGE_SHAPE,
          dailyLimit: DAILY_LIMIT,
          failRate: FAIL_RATE,
          priorGaps: PRIOR_GAPS,
          tickMinutes: TICK_MS / 60_000,
        },
        coverage: {
          covered,
          universe: universe.length,
          previewEntries: Object.keys(loadProviderManifest()!.entries).length,
          archive: archive.size,
          supplement: listSupplementTickers().length,
        },
        rollover: {
          owedAtMonthEnd: owed.length,
          owedByReason: owed.reduce<Record<string, number>>((s, t) => ((s[t.reason] = (s[t.reason] ?? 0) + 1), s), {}),
          plannableAtMonthEnd: backlog0,
          startedAt: start.toISOString(),
          firstEmptyPlanAt: firstEmptyPlan?.at.toISOString() ?? null,
          owedStillPendingAtFirstEmptyPlan: firstEmptyPlan?.inBackoff ?? null,
          listingsRetriedAfterFirstEmptyPlan: retriedAfterFirstEmpty,
          completedAt: rolloverDone?.toISOString() ?? null,
          hoursToComplete: hours(rolloverDone),
          completedIncludingPriorGapsAt: allDone?.toISOString() ?? null,
          unresolvedNew: progress.pendingNew,
          unresolvedPriorGaps: progress.pendingPriorGaps,
          freshnessDeadlineSession: dl,
          generatedOnOrAfterDeadline: late,
          stillPendingAfter8Days: remaining.length,
          pendingInBackoff: Object.keys(manifest.gaps).length,
          byNyDay: Object.fromEntries(byDay),
          modeledCredits: [...byDay.values()].reduce((s, d) => s + d.monthly + d.regular, 0),
        },
        priorGaps: Object.fromEntries([...priorGaps.keys()].sort().map((t) => [t, gapReport(t)])),
        spcx: gapReport("SPCX"),
        dailyCloses: {
          perTickerCreditsPerSession: covered,
          bulkCreditsPerSession: { steadyState: 100, withMaxFallback: 100 + BULK_MAX_FALLBACK, firstRunWithAnchor: 200 },
          perMonthSessions: sessions,
          perMonth: { perTicker: covered * sessions, bulkSteadyState: 100 * sessions },
        },
      },
      null,
      1,
    ),
  );
}

main();
