/**
 * Push device ownership rules (synthetic rows, no network).
 *   npx tsx --test lib/notifications/device-push-ownership.test.ts
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { exclusivelyOwnedDevices, ownersByDeviceKey } from "@/lib/notifications/device-push-ownership";

const dev = (user_id: string, token: string, environment = "production", platform = "ios") => ({
  id: `${user_id}:${token}:${environment}`,
  user_id,
  token,
  platform,
  environment,
});

test("a token held only by its account is sendable", () => {
  const a = dev("main", "tok-a");
  assert.deepEqual(exclusivelyOwnedDevices([a], [a]), [a]);
});

test("a token another account also holds is blocked for every holder", () => {
  const main = dev("main", "tok-shared");
  const other = dev("other", "tok-shared");
  const rows = [main, other, dev("third", "tok-shared")];
  assert.deepEqual(exclusivelyOwnedDevices([main], rows), []);
  assert.deepEqual(exclusivelyOwnedDevices([other], rows), []);
  assert.equal(ownersByDeviceKey(rows).get("ios:production:tok-shared")?.size, 3);
});

test("ownership is per platform and environment", () => {
  const prod = dev("main", "tok", "production");
  const otherSandbox = dev("other", "tok", "sandbox");
  assert.deepEqual(exclusivelyOwnedDevices([prod], [prod, otherSandbox]), [prod]);
});

test("a device missing from the ownership rows is not sent (fail closed)", () => {
  assert.deepEqual(exclusivelyOwnedDevices([dev("main", "tok")], []), []);
  assert.deepEqual(exclusivelyOwnedDevices([dev("main", "tok")], [dev("other", "tok")]), []);
});

test("one push per token even if the device list repeats it", () => {
  const a = dev("main", "tok");
  assert.equal(exclusivelyOwnedDevices([a, { ...a }], [a]).length, 1);
});

test("unrelated devices are unaffected by a shared token elsewhere", () => {
  const mine = dev("main", "tok-1");
  const shared = dev("main", "tok-2");
  const rows = [mine, shared, dev("other", "tok-2")];
  assert.deepEqual(exclusivelyOwnedDevices([mine, shared], rows), [mine]);
});
