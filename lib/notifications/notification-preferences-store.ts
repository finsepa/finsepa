import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import {
  buySignalsPinForPatch,
  effectiveBuySignals,
  type RatingAlertPreferences,
} from "@/lib/notifications/rating-alert-model";
import { fetchAllPages } from "@/lib/supabase/fetch-all-pages";

export type NotificationPreferences = {
  earningsResultsEnabled: boolean;
  superinvestorActivityEnabled: boolean;
  slidesEnabled: boolean;
  reportsEnabled: boolean;
  /** Market (free): new 52-week / all-time highs and lows. */
  marketHighLowEnabled: boolean;
  /** Market (free): ±5% / ±10% daily moves. */
  priceAlertsEnabled: boolean;
  /** Rating (Pro): upgrades to Buy or Strong Buy. */
  ratingBuySignalsEnabled: boolean;
  /** Rating (Pro): every other zone change. */
  ratingChangesEnabled: boolean;
  /** Rating (Pro): Exceptional, Opportunity opened / ended. */
  ratingOpportunitiesEnabled: boolean;
  /** Rating (Pro): weaker fundamentals. */
  ratingFundamentalsEnabled: boolean;
};

const DEFAULT_PREFERENCES: NotificationPreferences = {
  earningsResultsEnabled: true,
  superinvestorActivityEnabled: true,
  slidesEnabled: true,
  reportsEnabled: true,
  marketHighLowEnabled: true,
  priceAlertsEnabled: true,
  ratingBuySignalsEnabled: true,
  ratingChangesEnabled: true,
  ratingOpportunitiesEnabled: true,
  ratingFundamentalsEnabled: true,
};

const COLUMN_BY_FIELD = {
  earningsResultsEnabled: "earnings_results_enabled",
  superinvestorActivityEnabled: "superinvestor_activity_enabled",
  slidesEnabled: "slides_enabled",
  reportsEnabled: "reports_enabled",
  marketHighLowEnabled: "market_high_low_enabled",
  priceAlertsEnabled: "price_alerts_enabled",
  ratingBuySignalsEnabled: "rating_buy_signals_enabled",
  ratingChangesEnabled: "rating_changes_enabled",
  ratingOpportunitiesEnabled: "rating_opportunities_enabled",
  ratingFundamentalsEnabled: "rating_fundamentals_enabled",
} as const satisfies Record<keyof NotificationPreferences, string>;

const PREFERENCE_COLUMNS = Object.values(COLUMN_BY_FIELD).join(", ");

type PrefRow = {
  earnings_results_enabled?: boolean | null;
  superinvestor_activity_enabled?: boolean | null;
  slides_enabled?: boolean | null;
  reports_enabled?: boolean | null;
  market_high_low_enabled?: boolean | null;
  price_alerts_enabled?: boolean | null;
  /** Null until set: inherits `rating_changes_enabled` (see {@link effectiveBuySignals}). */
  rating_buy_signals_enabled?: boolean | null;
  rating_changes_enabled?: boolean | null;
  rating_opportunities_enabled?: boolean | null;
  rating_fundamentals_enabled?: boolean | null;
};

function preferencesFromRow(data: PrefRow | null): NotificationPreferences {
  if (!data) return DEFAULT_PREFERENCES;
  return {
    earningsResultsEnabled: data.earnings_results_enabled !== false,
    superinvestorActivityEnabled: data.superinvestor_activity_enabled !== false,
    slidesEnabled: data.slides_enabled !== false,
    reportsEnabled: data.reports_enabled !== false,
    marketHighLowEnabled: data.market_high_low_enabled !== false,
    priceAlertsEnabled: data.price_alerts_enabled !== false,
    ratingBuySignalsEnabled: effectiveBuySignals(data.rating_buy_signals_enabled, data.rating_changes_enabled),
    ratingChangesEnabled: data.rating_changes_enabled !== false,
    ratingOpportunitiesEnabled: data.rating_opportunities_enabled !== false,
    ratingFundamentalsEnabled: data.rating_fundamentals_enabled !== false,
  };
}

export async function getNotificationPreferences(
  supabase: SupabaseClient,
  userId: string,
): Promise<NotificationPreferences> {
  const { data, error } = await supabase
    .from("user_notification_preferences")
    .select(PREFERENCE_COLUMNS)
    .eq("user_id", userId)
    .maybeSingle();

  if (error) throw new Error(error.message);
  return preferencesFromRow(data as PrefRow | null);
}

/**
 * Writes only the patched columns (a new row gets column defaults for the rest), so concurrent
 * toggles of different switches never overwrite each other. Changing Rating changes while Buy &
 * Strong Buy is still unset also stores Buy & Strong Buy's inherited value, so it doesn't follow
 * later Rating changes toggles. Returns the stored preferences.
 */
export async function updateNotificationPreferences(
  supabase: SupabaseClient,
  userId: string,
  patch: Partial<NotificationPreferences>,
): Promise<NotificationPreferences> {
  const row: Record<string, unknown> = { user_id: userId, updated_at: new Date().toISOString() };
  for (const [field, column] of Object.entries(COLUMN_BY_FIELD) as [keyof NotificationPreferences, string][]) {
    if (typeof patch[field] === "boolean") row[column] = patch[field];
  }
  if (typeof patch.ratingChangesEnabled === "boolean" && typeof patch.ratingBuySignalsEnabled !== "boolean") {
    const { data, error: readError } = await supabase
      .from("user_notification_preferences")
      .select("rating_buy_signals_enabled, rating_changes_enabled")
      .eq("user_id", userId)
      .maybeSingle();
    if (readError) throw new Error(readError.message);
    const stored = data as PrefRow | null;
    const pin = buySignalsPinForPatch(
      stored ? { buySignals: stored.rating_buy_signals_enabled, ratingChanges: stored.rating_changes_enabled } : null,
      patch,
    );
    if (pin != null) row.rating_buy_signals_enabled = pin;
  }
  const { error } = await supabase.from("user_notification_preferences").upsert(row, { onConflict: "user_id" });
  if (error) throw new Error(error.message);
  return getNotificationPreferences(supabase, userId);
}

/** Users who opted out of earnings release notifications (cron / service role). */
export async function loadEarningsNotificationsDisabledUserIds(
  admin: SupabaseClient,
): Promise<Set<string>> {
  const { data, error } = await admin
    .from("user_notification_preferences")
    .select("user_id")
    .eq("earnings_results_enabled", false);

  if (error) throw new Error(error.message);
  return new Set((data ?? []).map((row) => row.user_id as string));
}

/** Users who opted out of superinvestor activity alerts (cron / service role). */
export async function loadSuperinvestorActivityDisabledUserIds(
  admin: SupabaseClient,
): Promise<Set<string>> {
  const { data, error } = await admin
    .from("user_notification_preferences")
    .select("user_id")
    .eq("superinvestor_activity_enabled", false);

  if (error) throw new Error(error.message);
  return new Set((data ?? []).map((row) => row.user_id as string));
}

export async function loadSlidesNotificationsDisabledUserIds(
  admin: SupabaseClient,
): Promise<Set<string>> {
  const { data, error } = await admin
    .from("user_notification_preferences")
    .select("user_id")
    .eq("slides_enabled", false);

  if (error) throw new Error(error.message);
  return new Set((data ?? []).map((row) => row.user_id as string));
}

export async function loadReportsNotificationsDisabledUserIds(
  admin: SupabaseClient,
): Promise<Set<string>> {
  const { data, error } = await admin
    .from("user_notification_preferences")
    .select("user_id")
    .eq("reports_enabled", false);

  if (error) throw new Error(error.message);
  return new Set((data ?? []).map((row) => row.user_id as string));
}

/** Users who opted out of Market alerts, per toggle (cron / service role). */
export async function loadMarketAlertsDisabledUserIds(
  admin: SupabaseClient,
): Promise<{ highLow: Set<string>; priceMoves: Set<string> }> {
  const { data, error } = await admin
    .from("user_notification_preferences")
    .select("user_id, market_high_low_enabled, price_alerts_enabled")
    .or("market_high_low_enabled.eq.false,price_alerts_enabled.eq.false");

  if (error) throw new Error(error.message);
  const highLow = new Set<string>();
  const priceMoves = new Set<string>();
  for (const row of data ?? []) {
    if (row.market_high_low_enabled === false) highLow.add(row.user_id as string);
    if (row.price_alerts_enabled === false) priceMoves.add(row.user_id as string);
  }
  return { highLow, priceMoves };
}

/**
 * Rating toggles for users who turned at least one off (cron / service role). Users missing from
 * the map have every Rating toggle on.
 */
export async function loadRatingAlertPreferenceOverrides(
  admin: SupabaseClient,
): Promise<Map<string, RatingAlertPreferences>> {
  const rows = await fetchAllPages<{
    user_id: string;
    rating_buy_signals_enabled: boolean | null;
    rating_changes_enabled: boolean | null;
    rating_opportunities_enabled: boolean | null;
    rating_fundamentals_enabled: boolean | null;
  }>((from, to) =>
    admin
      .from("user_notification_preferences")
      .select("user_id, rating_buy_signals_enabled, rating_changes_enabled, rating_opportunities_enabled, rating_fundamentals_enabled")
      .or(
        "rating_buy_signals_enabled.eq.false,rating_changes_enabled.eq.false,rating_opportunities_enabled.eq.false,rating_fundamentals_enabled.eq.false",
      )
      .order("user_id")
      .range(from, to),
  );
  return new Map(
    rows.map((row) => [
      row.user_id,
      {
        buySignals: effectiveBuySignals(row.rating_buy_signals_enabled, row.rating_changes_enabled),
        changes: row.rating_changes_enabled !== false,
        opportunities: row.rating_opportunities_enabled !== false,
        fundamentals: row.rating_fundamentals_enabled !== false,
      },
    ]),
  );
}
