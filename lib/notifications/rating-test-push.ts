/**
 * Operator Rating test push: one GOOGL test alert to the fixed main Pro account's single exclusively
 * owned production iOS device. Dry run by default; a send needs an explicit confirmation, rechecks
 * every gate right before the one APNs request, never retries and never fans out. One test per
 * rating date (unique inbox dedupe key), isolated from real alert keys (`rating:<T>:<date>`).
 */

import { resolvePlanTier, type SubscriptionGateRow } from "@/lib/account/resolve-plan-tier";
import type { DeviceOwnershipRow } from "@/lib/notifications/device-push-ownership";
import { RATING_ALERT_NOTIFICATION_KIND, ratingAlertHref } from "@/lib/notifications/rating-alert-model";

/** SHA-256 of the normalized (trimmed, lowercased) email of the only account this may target. */
export const RATING_TEST_TARGET_EMAIL_SHA256 = "fc3bbaf0e01483ff6efb57ebee453e31625c965d48eccd1750c1f27ad43ca0e0";
export const RATING_TEST_TICKER = "GOOGL";
export const RATING_TEST_TITLE = "GOOGL · Rating test";
export const RATING_TEST_BODY = "Tap to open Alphabet on the Rating tab.";
export const RATING_TEST_CONFIRM = "send-one-googl-rating-test";
export const RATING_TEST_APNS_TOPIC = "com.finsepa.app";

export type RatingTestDevice = DeviceOwnershipRow & {
  id: string;
  platform: "ios" | "android";
  environment: "sandbox" | "production";
  updated_at: string;
};

export type RatingTestBlocker =
  | "target_account_not_unique"
  | "target_not_pro"
  | "no_production_ios_device"
  | "multiple_production_ios_devices"
  | "token_not_exclusive"
  | "apns_not_configured"
  | "apns_topic_mismatch"
  | "rating_date_unavailable"
  | "recheck_changed"
  | "already_sent";

export type RatingTestSnapshot = {
  /** Accounts whose normalized email hashes to the target. */
  targets: { id: string }[];
  billing: SubscriptionGateRow | null;
  devices: RatingTestDevice[];
  /** Every account's rows holding the candidate production token. */
  ownership: DeviceOwnershipRow[];
};

export type RatingTestPushDeps = {
  snapshot: () => Promise<RatingTestSnapshot>;
  apns: () => { configured: boolean; bundleId: string | null };
  /** Latest real close of the served GOOGL rating (`YYYY-MM-DD`), or null. */
  latestRatingDate: () => Promise<string | null>;
  companyIdentity: () => { name: string; logoUrl?: string };
  /** Inserts the test row; null when the dedupe key already exists. */
  insertRow: (row: RatingTestNotificationRow) => Promise<{ id: string } | null>;
  deleteRow: (userId: string, id: string) => Promise<void>;
  sendOne: (
    device: RatingTestDevice,
    payload: { title: string; body: string; ticker: string; kind: string; notificationId: string; logoUrl?: string },
  ) => Promise<{ ok: boolean; status: number; reason?: string; skipped: boolean }>;
  today: () => string;
};

export type RatingTestNotificationRow = {
  user_id: string;
  kind: typeof RATING_ALERT_NOTIFICATION_KIND;
  ticker: string;
  title: string;
  body: string;
  href: string;
  payload: Record<string, unknown>;
  dedupe_key: string;
};

export type RatingTestPushResult = {
  mode: "dry_run" | "send";
  status: "ready" | "blocked" | "sent" | "send_failed";
  blocker?: RatingTestBlocker;
  counts: { targetAccounts: number; iosProduction: number; iosSandbox: number; tokenOwners: number };
  route?: string;
  title: string;
  body: string;
  ratingDate?: string;
  apns?: { status: number; reason?: string };
  notificationIdMatchesRow?: boolean;
};

export function ratingTestDedupeKey(ratingDate: string): string {
  return `rating-test:${RATING_TEST_TICKER}:${ratingDate}`;
}

export function ratingTestNotificationRow(
  userId: string,
  ratingDate: string,
  identity: { name: string; logoUrl?: string },
): RatingTestNotificationRow {
  return {
    user_id: userId,
    kind: RATING_ALERT_NOTIFICATION_KIND,
    ticker: RATING_TEST_TICKER,
    title: RATING_TEST_TITLE,
    body: RATING_TEST_BODY,
    href: ratingAlertHref(RATING_TEST_TICKER, ratingDate),
    // No score, zone or rating kind: a test carries no recommendation.
    payload: {
      symbol: RATING_TEST_TICKER,
      companyName: identity.name,
      logoUrl: identity.logoUrl,
      headline: "Rating test",
      asOf: ratingDate,
      source: "test",
      test: true,
    },
    dedupe_key: ratingTestDedupeKey(ratingDate),
  };
}

type Checked =
  | { ok: true; userId: string; device: RatingTestDevice; counts: RatingTestPushResult["counts"] }
  | { ok: false; blocker: RatingTestBlocker; counts: RatingTestPushResult["counts"] };

/** Every gate on one snapshot; the device must be the target's only production iOS token and no other account may hold it. */
export function checkRatingTestSnapshot(s: RatingTestSnapshot): Checked {
  const target = s.targets.length === 1 ? s.targets[0] : null;
  const own = target ? s.devices.filter((d) => d.user_id === target.id && d.platform === "ios") : [];
  const production = own.filter((d) => d.environment === "production");
  const candidate = production.length === 1 ? production[0] : null;
  const holders = candidate ? s.ownership.filter((r) => r.token === candidate.token) : [];
  const counts = {
    targetAccounts: s.targets.length,
    iosProduction: production.length,
    iosSandbox: own.length - production.length,
    tokenOwners: new Set(holders.map((r) => r.user_id)).size,
  };
  if (!target) return { ok: false, blocker: "target_account_not_unique", counts };
  if (resolvePlanTier(s.billing) !== "pro") return { ok: false, blocker: "target_not_pro", counts };
  if (production.length === 0) return { ok: false, blocker: "no_production_ios_device", counts };
  if (!candidate) return { ok: false, blocker: "multiple_production_ios_devices", counts };
  const exclusive = holders.length > 0 && holders.every((r) => r.user_id === target.id) &&
    holders.some((r) => r.platform === "ios" && r.environment === "production");
  if (!exclusive) return { ok: false, blocker: "token_not_exclusive", counts };
  return { ok: true, userId: target.id, device: candidate, counts };
}

function validDate(raw: string | null, today: string): string | null {
  return raw && /^\d{4}-\d{2}-\d{2}$/.test(raw) && raw <= today ? raw : null;
}

export async function runRatingTestPush(
  deps: RatingTestPushDeps,
  opts: { send: boolean },
): Promise<RatingTestPushResult> {
  const mode = opts.send ? "send" : "dry_run";
  const base = { mode, title: RATING_TEST_TITLE, body: RATING_TEST_BODY } as const;

  const first = checkRatingTestSnapshot(await deps.snapshot());
  if (!first.ok) return { ...base, status: "blocked", blocker: first.blocker, counts: first.counts };

  const apns = deps.apns();
  if (!apns.configured) return { ...base, status: "blocked", blocker: "apns_not_configured", counts: first.counts };
  if (apns.bundleId !== RATING_TEST_APNS_TOPIC) {
    return { ...base, status: "blocked", blocker: "apns_topic_mismatch", counts: first.counts };
  }

  const ratingDate = validDate(await deps.latestRatingDate(), deps.today());
  if (!ratingDate) return { ...base, status: "blocked", blocker: "rating_date_unavailable", counts: first.counts };

  const row = ratingTestNotificationRow(first.userId, ratingDate, deps.companyIdentity());
  const ready = { ...base, counts: first.counts, route: row.href, ratingDate };
  if (!opts.send) return { ...ready, status: "ready" };

  const inserted = await deps.insertRow(row);
  if (!inserted) return { ...ready, status: "blocked", blocker: "already_sent" };

  const again = checkRatingTestSnapshot(await deps.snapshot());
  const unchanged =
    again.ok && again.userId === first.userId && again.device.id === first.device.id && again.device.token === first.device.token;
  if (!again.ok || !unchanged) {
    await deps.deleteRow(first.userId, inserted.id);
    return { ...ready, counts: again.counts, status: "blocked", blocker: again.ok ? "recheck_changed" : again.blocker };
  }

  const payload = {
    title: row.title,
    body: row.body,
    ticker: RATING_TEST_TICKER,
    kind: RATING_ALERT_NOTIFICATION_KIND,
    notificationId: inserted.id,
    logoUrl: typeof row.payload.logoUrl === "string" ? row.payload.logoUrl : undefined,
  };
  const result = await deps.sendOne(again.device, payload);
  return {
    ...ready,
    counts: again.counts,
    status: result.ok ? "sent" : "send_failed",
    apns: { status: result.status, ...(result.reason ? { reason: result.reason } : {}) },
    notificationIdMatchesRow: payload.notificationId === inserted.id,
  };
}
