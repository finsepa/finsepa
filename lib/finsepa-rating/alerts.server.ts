import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { filterUserIdsWithActivityAlerts } from "@/lib/account/activity-alerts-entitlement";
import {
  evaluateRatingAlertTicker,
  prepareRatingAlertDeliveries,
  ratingAlertNotificationRow,
  type RatingAlertEvent,
  type RatingAlertSource,
} from "@/lib/finsepa-rating/alerts";
import { ratingStorageMode } from "@/lib/finsepa-rating/object-store.server";
import { normalizeRatingTicker } from "@/lib/finsepa-rating/record";
import { latestCompletedSession, previousUsEquitySession } from "@/lib/finsepa-rating/sessions";
import { pullRatingAlertManifests, pullRatingAlertObjects } from "@/lib/finsepa-rating/storage-jobs.server";
import {
  isRatingCovered,
  loadRatingIndex,
  loadRatingPayload,
  loadRatingTail,
  ratingCoverageKind,
} from "@/lib/finsepa-rating/store.server";
import { logoUrlFromFundamentalsRoot } from "@/lib/market/stock-logo-url";
import { loadRatingAlertPreferenceOverrides } from "@/lib/notifications/notification-preferences-store";
import { RATING_ALERT_PREFERENCES_ALL_ON, type RatingAlertPreferences } from "@/lib/notifications/rating-alert-model";
import { insertUserNotificationsAndPush } from "@/lib/notifications/user-notifications-store";
import { fetchAllPages } from "@/lib/supabase/fetch-all-pages";

export type RatingAlertsRunResult = {
  dryRun: boolean;
  /** Latest completed session: the only close alerts are sent for. */
  session: string;
  follows: number;
  /** Follows of covered listings (archive, supplementary or Preview). */
  followedCovered: number;
  proFollowers: number;
  /** Pro follows with at least one Rating toggle that can fire for the listing's coverage. */
  eligibleFollows: number;
  /** Eligible tickers whose stored close is the latest session (only these are read). */
  atLatestClose: number;
  /** …of which the served score is fresh enough to alert on. */
  fresh: number;
  freshBySource: Partial<Record<RatingAlertSource, number>>;
  tickersWithEvents: number;
  deliveries: number;
  byKind: Record<string, number>;
  bySource: Partial<Record<RatingAlertSource, number>>;
  /** Rows actually inserted (0 on dry runs; re-runs skip rows already stored). */
  notificationsCreated: number;
  sampleEvents: Pick<RatingAlertEvent, "ticker" | "kind" | "eventKey" | "title" | "source">[];
};

const USER_CHUNK = 200;
const INSERT_CHUNK = 200;

/** Every watchlist row (all collections), paged on the primary key past the 1000-row cap. */
async function loadWatchlistFollows(admin: SupabaseClient): Promise<{ userId: string; ticker: string }[]> {
  const rows = await fetchAllPages<{ user_id: unknown; ticker: unknown }>((from, to) =>
    admin.from("watchlist").select("id,user_id,ticker").order("id").range(from, to),
  ).catch((e: Error) => {
    throw new Error(`watchlist_load_failed: ${e.message}`);
  });
  return rows
    .filter((r): r is { user_id: string; ticker: string } => typeof r.user_id === "string" && typeof r.ticker === "string")
    .map((r) => ({ userId: r.user_id, ticker: normalizeRatingTicker(r.ticker) }));
}

/**
 * Last stored close per ticker. Storage mode reads the freshly pulled index (what the close refresh
 * updates), never a warm instance's older mirrored overlay; a missing index fails the run closed.
 */
function lastCloseReader(storage: boolean): (ticker: string) => string | null {
  if (storage) {
    const index = loadRatingIndex();
    if (!index) throw new Error("rating_index_missing");
    return (t) => {
      const row = index.tickers[t];
      return row ? (row[4] && row[4] > row[0] ? row[4] : row[0]) : null;
    };
  }
  return (t) => {
    const tail = loadRatingTail(t);
    if (!tail) return null;
    return tail.overlayLast && tail.overlayLast > tail.last ? tail.overlayLast : tail.last;
  };
}

async function loadProUserIds(admin: SupabaseClient, userIds: readonly string[]): Promise<Set<string>> {
  const pro = new Set<string>();
  for (let i = 0; i < userIds.length; i += USER_CHUNK) {
    for (const id of await filterUserIdsWithActivityAlerts(admin, userIds.slice(i, i + USER_CHUNK))) pro.add(id);
  }
  return pro;
}

/** Whether any of the user's toggles can fire for a listing: Preview / supplementary listings never carry Opportunity events. */
function canFire(prefs: RatingAlertPreferences, kind: ReturnType<typeof ratingCoverageKind>): boolean {
  if (prefs.buySignals || prefs.changes || prefs.fundamentals) return true;
  return kind === "archive" && prefs.opportunities;
}

/**
 * Daily Finsepa Rating alerts for watchlist stocks, Pro only. Genuine archive scores alert on every
 * kind; the payload the Rating API serves for Preview, supplementary and stale-archive-fallback
 * listings alerts on zone changes and weaker fundamentals only, with fresh scores on the latest
 * completed session and the session before it, never across the archive → Preview hand-over. Only
 * the latest completed session is considered (no backlog). Followers are narrowed to Pro users
 * with a toggle that can fire before any rating object is read. Disabled categories are dropped per
 * user before the priority pick; one row per user, ticker and close (`user_notifications` unique
 * key), and only newly inserted rows are pushed. `dryRun` prepares and counts without writing or sending.
 */
export async function runRatingAlerts(
  admin: SupabaseClient,
  opts: { dryRun: boolean; now?: Date },
): Promise<RatingAlertsRunResult> {
  const session = latestCompletedSession(opts.now ?? new Date());
  const previousSession = previousUsEquitySession(session);
  const storage = ratingStorageMode() === "supabase";
  if (storage) await pullRatingAlertManifests();

  const follows = await loadWatchlistFollows(admin);
  const covered = follows.filter((f) => isRatingCovered(f.ticker));
  const pro = await loadProUserIds(admin, [...new Set(covered.map((f) => f.userId))]);
  const overrides: Map<string, RatingAlertPreferences> = pro.size ? await loadRatingAlertPreferenceOverrides(admin) : new Map();
  const prefsFor = (id: string) => overrides.get(id) ?? RATING_ALERT_PREFERENCES_ALL_ON;
  const eligible = covered.filter((f) => pro.has(f.userId) && canFire(prefsFor(f.userId), ratingCoverageKind(f.ticker)));
  const tickers = [...new Set(eligible.map((f) => f.ticker))];

  const lastClose = lastCloseReader(storage);
  const atLatest = tickers.filter((t) => lastClose(t) === session);
  if (storage && atLatest.length) await pullRatingAlertObjects(atLatest);

  const freshBySource: Partial<Record<RatingAlertSource, number>> = {};
  const eventsByTicker = new Map<string, RatingAlertEvent[]>();
  const nameByTicker = new Map<string, string>();
  for (const t of atLatest) {
    const result = evaluateRatingAlertTicker({
      ticker: t,
      archiveOnly: ratingCoverageKind(t) === "archive" ? loadRatingPayload(t, { archiveOnly: true }) : null,
      served: () => loadRatingPayload(t),
      latestSession: session,
      previousSession,
    });
    if (!result) continue;
    freshBySource[result.source] = (freshBySource[result.source] ?? 0) + 1;
    if (!result.events.length) continue;
    eventsByTicker.set(t, result.events);
    nameByTicker.set(t, result.name);
  }

  const deliveries = prepareRatingAlertDeliveries({
    followers: eligible.filter((f) => eventsByTicker.has(f.ticker)),
    isPro: (id) => pro.has(id),
    isCovered: isRatingCovered,
    eventsByTicker,
    preferencesFor: prefsFor,
  });

  let notificationsCreated = 0;
  if (!opts.dryRun && deliveries.length) {
    const rows = deliveries.map((d) =>
      ratingAlertNotificationRow(d, {
        name: nameByTicker.get(d.ticker) ?? d.ticker,
        logoUrl: logoUrlFromFundamentalsRoot(null, d.ticker) || undefined,
      }),
    );
    for (let i = 0; i < rows.length; i += INSERT_CHUNK) {
      notificationsCreated += await insertUserNotificationsAndPush(admin, rows.slice(i, i + INSERT_CHUNK));
    }
  }

  const byKind: Record<string, number> = {};
  const bySource: Partial<Record<RatingAlertSource, number>> = {};
  for (const d of deliveries) {
    byKind[d.kind] = (byKind[d.kind] ?? 0) + 1;
    const src = d.source ?? "archive";
    bySource[src] = (bySource[src] ?? 0) + 1;
  }
  const events = [...eventsByTicker.values()].flat();
  return {
    dryRun: opts.dryRun,
    session,
    follows: follows.length,
    followedCovered: covered.length,
    proFollowers: pro.size,
    eligibleFollows: eligible.length,
    atLatestClose: atLatest.length,
    fresh: Object.values(freshBySource).reduce((a, n) => a + n, 0),
    freshBySource,
    tickersWithEvents: eventsByTicker.size,
    deliveries: deliveries.length,
    byKind,
    bySource,
    notificationsCreated,
    sampleEvents: events
      .slice(0, 10)
      .map(({ ticker, kind, eventKey, title, source }) => ({ ticker, kind, eventKey, title, source })),
  };
}
