/** Finsepa Rating notifications (Pro): shared by the cron fan-out, the feed card and settings. */

/** One `user_notifications` kind for every rating event, so the unique key dedupes per user, ticker and close. */
export const RATING_ALERT_NOTIFICATION_KIND = "finsepa_rating";

/** The three independent toggles in Notification settings → Rating. */
export type RatingAlertPreferences = {
  /** Upgrades to Buy (≥ 70) or Strong Buy (≥ 85). */
  buySignals: boolean;
  /** Every other zone change, including Strong Buy down to Buy. */
  changes: boolean;
  /** Exceptional, Opportunity opened and Opportunity ended. */
  opportunities: boolean;
  /** Weaker fundamentals. */
  fundamentals: boolean;
};

export const RATING_ALERT_PREFERENCES_ALL_ON: RatingAlertPreferences = {
  buySignals: true,
  changes: true,
  opportunities: true,
  fundamentals: true,
};

export function isRatingAlertNotificationKind(kind: string | null | undefined): boolean {
  return kind === RATING_ALERT_NOTIFICATION_KIND;
}

/** Feed / push target: the stock's Rating tab focused on the close that triggered the alert. */
export function ratingAlertHref(ticker: string, asOf?: string | null): string {
  const base = `/stock/${encodeURIComponent(ticker)}?tab=rating`;
  return asOf && /^\d{4}-\d{2}-\d{2}$/.test(asOf) ? `${base}&ratingDate=${asOf}` : base;
}

/**
 * Where a rating feed item opens: its stored href when it's an in-app stock page, otherwise the
 * Rating tab rebuilt from ticker and close (never an external or unrelated path).
 */
export function ratingAlertNotificationHref(item: {
  ticker: string;
  href?: string | null;
  payload?: { asOf?: unknown } | null;
}): string {
  const stored = typeof item.href === "string" ? item.href.trim() : "";
  if (/^\/stock\/[^/?#]+\?/.test(stored)) return stored;
  return ratingAlertHref(item.ticker, typeof item.payload?.asOf === "string" ? item.payload.asOf : null);
}

/**
 * Buy & Strong Buy switch from stored columns: an explicit value wins; unset (null) inherits an
 * explicit Rating changes opt-out made before the switch existed, otherwise on.
 */
export function effectiveBuySignals(stored: boolean | null | undefined, ratingChanges: boolean | null | undefined): boolean {
  return typeof stored === "boolean" ? stored : ratingChanges !== false;
}

/**
 * Value to store for an unset Buy & Strong Buy switch when a patch changes Rating changes, so the
 * inherited value is pinned first and the two switches stay independent afterwards. Null: no pin.
 */
export function buySignalsPinForPatch(
  stored: { buySignals: boolean | null | undefined; ratingChanges: boolean | null | undefined } | null,
  patch: { ratingChangesEnabled?: boolean; ratingBuySignalsEnabled?: boolean },
): boolean | null {
  if (typeof patch.ratingChangesEnabled !== "boolean" || typeof patch.ratingBuySignalsEnabled === "boolean") return null;
  if (typeof stored?.buySignals === "boolean") return null;
  return effectiveBuySignals(null, stored?.ratingChanges);
}
