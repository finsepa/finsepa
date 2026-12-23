/** Pure request/response rules for `/api/notifications/preferences` (plan gate + partial patches). */

import type { NotificationPreferences } from "@/lib/notifications/notification-preferences-store";

/** Activity alerts (Pro). Market alerts are free and never gated. */
export const ACTIVITY_PREFERENCE_FIELDS = [
  "earningsResultsEnabled",
  "superinvestorActivityEnabled",
  "slidesEnabled",
  "reportsEnabled",
] as const satisfies readonly (keyof NotificationPreferences)[];

/** Rating alerts (Pro). Free users always read `false` and cannot change them. */
export const RATING_PREFERENCE_FIELDS = [
  "ratingBuySignalsEnabled",
  "ratingChangesEnabled",
  "ratingOpportunitiesEnabled",
  "ratingFundamentalsEnabled",
] as const satisfies readonly (keyof NotificationPreferences)[];

export const FREE_PREFERENCE_FIELDS = [
  "marketHighLowEnabled",
  "priceAlertsEnabled",
] as const satisfies readonly (keyof NotificationPreferences)[];

export const ALL_PREFERENCE_FIELDS = [
  ...ACTIVITY_PREFERENCE_FIELDS,
  ...RATING_PREFERENCE_FIELDS,
  ...FREE_PREFERENCE_FIELDS,
] as const;

export type PreferencesGate = { canUseActivityAlerts: boolean; canUseRatingAlerts: boolean };

/** Known boolean fields only; anything else in the body is ignored. */
export function parsePreferencesPatch(body: unknown): Partial<NotificationPreferences> {
  const patch: Partial<NotificationPreferences> = {};
  if (!body || typeof body !== "object") return patch;
  const raw = body as Record<string, unknown>;
  for (const field of ALL_PREFERENCE_FIELDS) {
    if (typeof raw[field] === "boolean") patch[field] = raw[field];
  }
  return patch;
}

/** Why a patch is refused for this plan, or null when allowed. A refused patch writes nothing. */
export function preferencesPatchDenial(
  patch: Partial<NotificationPreferences>,
  gate: PreferencesGate,
): { error: string; code: string } | null {
  if (!gate.canUseActivityAlerts && ACTIVITY_PREFERENCE_FIELDS.some((field) => field in patch)) {
    return {
      error: "Activity alerts are available on Pro. Upgrade to change notification preferences.",
      code: "ACTIVITY_ALERTS_PRO_REQUIRED",
    };
  }
  if (!gate.canUseRatingAlerts && RATING_PREFERENCE_FIELDS.some((field) => field in patch)) {
    return {
      error: "Rating alerts are available on Pro. Upgrade to change notification preferences.",
      code: "RATING_ALERTS_PRO_REQUIRED",
    };
  }
  return null;
}

/** Stored values, with Pro toggles reported off for Free (they may stay on in the DB after a downgrade). */
export function preferencesResponse(preferences: NotificationPreferences, gate: PreferencesGate) {
  const activity = gate.canUseActivityAlerts;
  const rating = gate.canUseRatingAlerts;
  return {
    earningsResultsEnabled: activity && preferences.earningsResultsEnabled,
    superinvestorActivityEnabled: activity && preferences.superinvestorActivityEnabled,
    slidesEnabled: activity && preferences.slidesEnabled,
    reportsEnabled: activity && preferences.reportsEnabled,
    marketHighLowEnabled: preferences.marketHighLowEnabled,
    priceAlertsEnabled: preferences.priceAlertsEnabled,
    ratingBuySignalsEnabled: rating && preferences.ratingBuySignalsEnabled,
    ratingChangesEnabled: rating && preferences.ratingChangesEnabled,
    ratingOpportunitiesEnabled: rating && preferences.ratingOpportunitiesEnabled,
    ratingFundamentalsEnabled: rating && preferences.ratingFundamentalsEnabled,
    canUseActivityAlerts: activity,
    canUseRatingAlerts: rating,
  };
}
