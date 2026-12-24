/**
 * Push device ownership: one APNs/FCM token (per platform and environment) belongs to one account.
 * Registration claims the token atomically (`claim_device_push_token`); every send path delivers
 * only to devices whose token no other account still holds, so a phone shared across sign-ins
 * never receives another account's alerts. Tokens registered by several accounts before the claim
 * existed stay blocked until a fresh authenticated registration claims them.
 */

export type DeviceOwnershipRow = {
  user_id: string;
  token: string;
  platform: string;
  environment: string;
};

export function deviceOwnershipKey(row: Pick<DeviceOwnershipRow, "token" | "platform" | "environment">): string {
  return `${row.platform}:${row.environment}:${row.token}`;
}

/** Owners per token key, from every row that holds one of the tokens (any account). */
export function ownersByDeviceKey(rows: readonly DeviceOwnershipRow[]): Map<string, Set<string>> {
  const owners = new Map<string, Set<string>>();
  for (const row of rows) {
    const key = deviceOwnershipKey(row);
    const set = owners.get(key) ?? new Set<string>();
    set.add(row.user_id);
    owners.set(key, set);
  }
  return owners;
}

/**
 * Devices safe to push: the device's account is the token's only owner. `allRowsForTokens` must hold
 * every row (all accounts) for the devices' tokens; a device missing from it is not sent (fail closed).
 */
export function exclusivelyOwnedDevices<T extends DeviceOwnershipRow>(
  devices: readonly T[],
  allRowsForTokens: readonly DeviceOwnershipRow[],
): T[] {
  const owners = ownersByDeviceKey(allRowsForTokens);
  const seen = new Set<string>();
  const out: T[] = [];
  for (const device of devices) {
    const key = deviceOwnershipKey(device);
    const set = owners.get(key);
    if (!set || set.size !== 1 || !set.has(device.user_id) || seen.has(key)) continue;
    seen.add(key);
    out.push(device);
  }
  return out;
}
