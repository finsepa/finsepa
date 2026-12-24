import "server-only";

import crypto from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { SubscriptionGateRow } from "@/lib/account/resolve-plan-tier";
import { ratingStorageMode } from "@/lib/finsepa-rating/object-store.server";
import { loadRatingPayloadFromStorage } from "@/lib/finsepa-rating/storage-jobs.server";
import { loadRatingPayload } from "@/lib/finsepa-rating/store.server";
import type { RatingFullPayload } from "@/lib/finsepa-rating/types";
import { logoUrlFromFundamentalsRoot } from "@/lib/market/stock-logo-url";
import { apnsConfigStatus, sendApnsToSingleDevice } from "@/lib/notifications/apns-push";
import { listDevicePushTokensForUsers, loadDeviceOwnershipRows } from "@/lib/notifications/device-push-tokens-store";
import {
  RATING_TEST_TARGET_EMAIL_SHA256,
  RATING_TEST_TICKER,
  type RatingTestDevice,
  type RatingTestPushDeps,
  type RatingTestSnapshot,
} from "@/lib/notifications/rating-test-push";
import { absolutePushLogoUrl } from "@/lib/notifications/user-notifications-store";

const BILLING_GATE_SELECT = "plan_code,status,platform_trial_ends_at,created_at,updated_at";
const USERS_PER_PAGE = 1000;
const MAX_USER_PAGES = 100;

function emailHash(email: string | undefined): string | null {
  const normalized = email?.trim().toLowerCase();
  return normalized ? crypto.createHash("sha256").update(normalized).digest("hex") : null;
}

async function findTargets(admin: SupabaseClient): Promise<{ id: string }[]> {
  const out: { id: string }[] = [];
  for (let page = 1; page <= MAX_USER_PAGES; page += 1) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: USERS_PER_PAGE });
    if (error) throw new Error("target_lookup_failed");
    for (const u of data.users) if (emailHash(u.email) === RATING_TEST_TARGET_EMAIL_SHA256) out.push({ id: u.id });
    if (data.users.length < USERS_PER_PAGE) return out;
  }
  throw new Error("target_lookup_incomplete");
}

/** Exactly one billing row, else Free (fail closed). */
async function loadBilling(admin: SupabaseClient, userId: string): Promise<SubscriptionGateRow | null> {
  const { data, error } = await admin.from("billing_subscriptions").select(BILLING_GATE_SELECT).eq("user_id", userId).limit(2);
  if (error) throw new Error("billing_lookup_failed");
  return data?.length === 1 ? (data[0] as SubscriptionGateRow) : null;
}

async function snapshot(admin: SupabaseClient): Promise<RatingTestSnapshot> {
  const targets = await findTargets(admin);
  if (targets.length !== 1) return { targets, billing: null, devices: [], ownership: [] };
  const userId = targets[0].id;
  const [billing, devices] = await Promise.all([loadBilling(admin, userId), listDevicePushTokensForUsers(admin, [userId])]);
  const production = devices.filter((d) => d.platform === "ios" && d.environment === "production");
  const ownership = await loadDeviceOwnershipRows(admin, production.map((d) => d.token));
  return { targets, billing, devices: devices as RatingTestDevice[], ownership };
}

function usEasternToday(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());
}

export function ratingTestPushDeps(admin: SupabaseClient): RatingTestPushDeps {
  let rating: RatingFullPayload | null = null;
  return {
    snapshot: () => snapshot(admin),
    apns: apnsConfigStatus,
    latestRatingDate: async () => {
      rating =
        ratingStorageMode() === "supabase"
          ? await loadRatingPayloadFromStorage(RATING_TEST_TICKER, { history: false })
          : loadRatingPayload(RATING_TEST_TICKER);
      return rating?.access === "full" && rating.ticker === RATING_TEST_TICKER ? rating.asOf.close : null;
    },
    companyIdentity: () => ({
      name: rating?.name || "Alphabet",
      logoUrl: absolutePushLogoUrl(logoUrlFromFundamentalsRoot(null, RATING_TEST_TICKER)),
    }),
    insertRow: async (row) => {
      const { data, error } = await admin
        .from("user_notifications")
        .upsert([row], { onConflict: "user_id,kind,dedupe_key", ignoreDuplicates: true })
        .select("id");
      if (error) throw new Error("test_row_insert_failed");
      const id = (data ?? [])[0]?.id;
      return typeof id === "string" ? { id } : null;
    },
    deleteRow: async (userId, id) => {
      const { error } = await admin.from("user_notifications").delete().eq("id", id).eq("user_id", userId);
      if (error) throw new Error("test_row_delete_failed");
    },
    sendOne: (device, payload) => sendApnsToSingleDevice(device, payload),
    today: usEasternToday,
  };
}
