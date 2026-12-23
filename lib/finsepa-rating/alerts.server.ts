import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { subscriptionGateFromBillingRow } from "@/lib/account/resolve-plan-tier";
import {
  detectRatingAlertEvents,
  prepareRatingAlertDeliveries,
  type RatingAlertEvent,
} from "@/lib/finsepa-rating/alerts";
import { normalizeRatingTicker } from "@/lib/finsepa-rating/record";
import { isArchiveRatingCovered, loadRatingPayload } from "@/lib/finsepa-rating/store.server";

/**
 * Archive coverage only: local Preview ratings never produce alerts.
 *
 * Dry run: reads followed stocks + billing rows, prepares deduped deliveries and returns
 * aggregate counts only. Never inserts notifications or sends push/email.
 */
export async function prepareRatingAlertsDryRun(admin: SupabaseClient): Promise<{
  followedCovered: number;
  events: number;
  deliveries: number;
  byKind: Record<string, number>;
  sampleEvents: Pick<RatingAlertEvent, "ticker" | "kind" | "eventKey" | "title">[];
}> {
  const { data: rows, error } = await admin.from("watchlist").select("user_id,ticker");
  if (error) throw new Error(`watchlist_load_failed: ${error.message}`);
  const followers = (rows ?? [])
    .filter((r) => typeof r.user_id === "string" && typeof r.ticker === "string")
    .map((r) => ({ userId: r.user_id as string, ticker: normalizeRatingTicker(r.ticker as string) }))
    .filter((f) => isArchiveRatingCovered(f.ticker));

  const eventsByTicker = new Map<string, RatingAlertEvent[]>();
  for (const t of new Set(followers.map((f) => f.ticker))) {
    const payload = loadRatingPayload(t, { archiveOnly: true });
    if (payload) eventsByTicker.set(t, detectRatingAlertEvents(t, payload.series));
  }

  const userIds = [...new Set(followers.map((f) => f.userId))];
  const pro = new Set<string>();
  for (let i = 0; i < userIds.length; i += 500) {
    const chunk = userIds.slice(i, i + 500);
    const { data, error: billErr } = await admin
      .from("billing_subscriptions")
      .select("user_id,plan_code,status,platform_trial_ends_at,created_at,updated_at")
      .in("user_id", chunk);
    if (billErr) throw new Error(`billing_load_failed: ${billErr.message}`);
    for (const row of data ?? []) {
      if (typeof row.user_id === "string" && subscriptionGateFromBillingRow(row).isPro) pro.add(row.user_id);
    }
  }

  const deliveries = prepareRatingAlertDeliveries({
    followers,
    isPro: (id) => pro.has(id),
    isCovered: isArchiveRatingCovered,
    eventsByTicker,
  });
  const byKind: Record<string, number> = {};
  for (const d of deliveries) byKind[d.kind] = (byKind[d.kind] ?? 0) + 1;
  const events = [...eventsByTicker.values()].flat();
  return {
    followedCovered: followers.length,
    events: events.length,
    deliveries: deliveries.length,
    byKind,
    sampleEvents: events.slice(0, 10).map(({ ticker, kind, eventKey, title }) => ({ ticker, kind, eventKey, title })),
  };
}
