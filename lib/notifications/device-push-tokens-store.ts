import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { exclusivelyOwnedDevices, type DeviceOwnershipRow } from "@/lib/notifications/device-push-ownership";

export type DevicePushTokenRow = {
  id: string;
  user_id: string;
  token: string;
  platform: "ios" | "android";
  environment: "sandbox" | "production";
  updated_at: string;
};

const TOKEN_CHUNK = 100;

/**
 * Registers the token for the signed-in account (`supabase` carries the user's session) and
 * atomically drops other accounts' rows for the same token, platform and environment.
 */
export async function claimDevicePushToken(
  supabase: SupabaseClient,
  args: {
    token: string;
    platform: "ios" | "android";
    environment: "sandbox" | "production";
  },
): Promise<void> {
  const { error } = await supabase.rpc("claim_device_push_token", {
    p_token: args.token,
    p_platform: args.platform,
    p_environment: args.environment,
  });
  if (error) throw new Error(`device_push_token_claim_failed: ${error.message}`);
}

export async function deleteDevicePushToken(
  supabase: SupabaseClient,
  args: { userId: string; token: string },
): Promise<void> {
  const { error } = await supabase
    .from("device_push_tokens")
    .delete()
    .eq("user_id", args.userId)
    .eq("token", args.token);
  if (error) throw new Error(`device_push_token_delete_failed: ${error.message}`);
}

export async function listDevicePushTokensForUsers(
  admin: SupabaseClient,
  userIds: readonly string[],
): Promise<DevicePushTokenRow[]> {
  if (userIds.length === 0) return [];
  const { data, error } = await admin
    .from("device_push_tokens")
    .select("id,user_id,token,platform,environment,updated_at")
    .in("user_id", [...userIds]);
  if (error) throw new Error(`device_push_token_list_failed: ${error.message}`);
  return (data ?? []) as DevicePushTokenRow[];
}

/** Every account's rows for these tokens (ownership check before a send). */
export async function loadDeviceOwnershipRows(
  admin: SupabaseClient,
  tokens: readonly string[],
): Promise<DeviceOwnershipRow[]> {
  const unique = [...new Set(tokens)];
  const rows: DeviceOwnershipRow[] = [];
  for (let i = 0; i < unique.length; i += TOKEN_CHUNK) {
    const { data, error } = await admin
      .from("device_push_tokens")
      .select("user_id,token,platform,environment")
      .in("token", unique.slice(i, i + TOKEN_CHUNK));
    if (error) throw new Error(`device_push_token_ownership_failed: ${error.message}`);
    rows.push(...((data ?? []) as DeviceOwnershipRow[]));
  }
  return rows;
}

/** Drops devices whose token another account also holds (stale or shared sign-ins). */
export async function filterExclusivelyOwnedDevices<T extends DevicePushTokenRow>(
  admin: SupabaseClient,
  devices: readonly T[],
): Promise<T[]> {
  if (devices.length === 0) return [];
  const rows = await loadDeviceOwnershipRows(admin, devices.map((d) => d.token));
  return exclusivelyOwnedDevices(devices, rows);
}

/** Removes one account's row after APNs reports the token dead; other accounts' rows are untouched. */
export async function deleteDevicePushTokenForOwner(
  admin: SupabaseClient,
  device: Pick<DevicePushTokenRow, "user_id" | "token" | "platform" | "environment">,
): Promise<void> {
  const { error } = await admin
    .from("device_push_tokens")
    .delete()
    .eq("user_id", device.user_id)
    .eq("token", device.token)
    .eq("platform", device.platform)
    .eq("environment", device.environment);
  if (error) throw new Error(`device_push_token_purge_failed: ${error.message}`);
}
