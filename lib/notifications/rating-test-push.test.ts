/**
 * Operator Rating test push, offline with synthetic accounts, devices and an in-memory inbox:
 * dry run writes nothing, Pro → Free → Pro gating, shared / stale / sandbox / multiple devices fail
 * closed, the send rechecks before its one APNs request, duplicates and concurrent sends push once,
 * and the inbox row / push carry the rating kind, notification id and Rating-tab deep link.
 *   npx tsx --test lib/notifications/rating-test-push.test.ts
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { ratingAlertNotificationHref } from "@/lib/notifications/rating-alert-model";
import {
  RATING_TEST_BODY,
  RATING_TEST_TITLE,
  checkRatingTestSnapshot,
  ratingTestNotificationRow,
  runRatingTestPush,
  type RatingTestDevice,
  type RatingTestPushDeps,
  type RatingTestSnapshot,
} from "@/lib/notifications/rating-test-push";

const PRO = { plan_code: "pro_monthly", status: "active" };
const FREE = { plan_code: "free", status: "active" };
const DATE = "2026-12-23";

const dev = (user_id: string, token: string, environment: "production" | "sandbox" = "production"): RatingTestDevice => ({
  id: `${user_id}:${token}:${environment}`,
  user_id,
  token,
  platform: "ios",
  environment,
  updated_at: "2026-12-24T04:48:00Z",
});

type World = {
  targets: { id: string }[];
  billing: RatingTestSnapshot["billing"];
  devices: RatingTestDevice[];
  /** All accounts' rows (ownership source). */
  all: RatingTestDevice[];
};

function world(over: Partial<World> = {}): World {
  const mine = dev("main", "tok-main");
  const sandbox = Array.from({ length: 3 }, (_, i) => dev("main", `tok-sb-${i}`, "sandbox"));
  return { targets: [{ id: "main" }], billing: PRO, devices: [mine, ...sandbox], all: [mine, ...sandbox], ...over };
}

function harness(w: World, over: Partial<RatingTestPushDeps> = {}) {
  const inbox: Record<string, unknown>[] = [];
  const pushes: { device: RatingTestDevice; payload: Record<string, unknown> }[] = [];
  let snapshots = 0;
  const deps: RatingTestPushDeps = {
    snapshot: async () => {
      snapshots += 1;
      const tokens = new Set(w.devices.filter((d) => d.environment === "production").map((d) => d.token));
      return { targets: w.targets, billing: w.billing, devices: w.devices, ownership: w.all.filter((r) => tokens.has(r.token)) };
    },
    apns: () => ({ configured: true, bundleId: "com.finsepa.app" }),
    latestRatingDate: async () => DATE,
    companyIdentity: () => ({ name: "Alphabet Inc", logoUrl: "https://img.example/googl.png" }),
    insertRow: async (row) => {
      await Promise.resolve();
      if (inbox.some((r) => r.user_id === row.user_id && r.kind === row.kind && r.dedupe_key === row.dedupe_key)) return null;
      const id = `row-${inbox.length + 1}`;
      inbox.push({ id, ...row });
      return { id };
    },
    deleteRow: async (userId, id) => {
      const i = inbox.findIndex((r) => r.id === id && r.user_id === userId);
      if (i >= 0) inbox.splice(i, 1);
    },
    sendOne: async (device, payload) => {
      pushes.push({ device, payload });
      return { ok: true, status: 200, skipped: false };
    },
    today: () => "2026-12-24",
    ...over,
  };
  return { deps, inbox, pushes, snapshots: () => snapshots };
}

test("dry run: ready with counts and route, nothing written or sent", async () => {
  const h = harness(world());
  const r = await runRatingTestPush(h.deps, { send: false });
  assert.equal(r.status, "ready");
  assert.equal(r.mode, "dry_run");
  assert.deepEqual(r.counts, { targetAccounts: 1, iosProduction: 1, iosSandbox: 3, tokenOwners: 1 });
  assert.equal(r.route, `/stock/GOOGL?tab=rating&ratingDate=${DATE}`);
  assert.equal(r.title, RATING_TEST_TITLE);
  assert.equal(r.body, RATING_TEST_BODY);
  assert.equal(h.inbox.length, 0);
  assert.equal(h.pushes.length, 0);
});

test("send: one row and one push with matching kind, ticker, notification id and deep link", async () => {
  const h = harness(world());
  const r = await runRatingTestPush(h.deps, { send: true });
  assert.equal(r.status, "sent");
  assert.deepEqual(r.apns, { status: 200 });
  assert.equal(r.notificationIdMatchesRow, true);
  assert.equal(h.snapshots(), 2, "rechecked right before the send");
  assert.equal(h.inbox.length, 1);
  assert.equal(h.pushes.length, 1);
  const row = h.inbox[0]!;
  const push = h.pushes[0]!;
  assert.equal(push.device.token, "tok-main");
  assert.equal(push.device.environment, "production");
  assert.deepEqual(
    { kind: push.payload.kind, ticker: push.payload.ticker, notificationId: push.payload.notificationId, title: push.payload.title, body: push.payload.body },
    { kind: "finsepa_rating", ticker: "GOOGL", notificationId: row.id, title: "GOOGL · Rating test", body: "Tap to open Alphabet on the Rating tab." },
  );
  assert.equal(row.kind, "finsepa_rating");
  assert.equal(row.dedupe_key, `rating-test:GOOGL:${DATE}`);
  assert.equal(row.href, `/stock/GOOGL?tab=rating&ratingDate=${DATE}`);
  const payload = row.payload as Record<string, unknown>;
  assert.equal(payload.asOf, DATE);
  assert.equal(payload.test, true);
  for (const k of ["score", "zone", "ratingKind", "previousScore"]) assert.equal(k in payload, false, `no ${k}: no recommendation`);
  assert.equal(ratingAlertNotificationHref({ ticker: "GOOGL", href: row.href as string, payload }), row.href, "feed opens the stored Rating route");
});

test("test dedupe key never collides with a real rating alert key", () => {
  const row = ratingTestNotificationRow("main", DATE, { name: "Alphabet" });
  assert.notEqual(row.dedupe_key, `rating:GOOGL:${DATE}`);
});

test("duplicate send pushes once; the second is already_sent", async () => {
  const h = harness(world());
  assert.equal((await runRatingTestPush(h.deps, { send: true })).status, "sent");
  const again = await runRatingTestPush(h.deps, { send: true });
  assert.equal(again.status, "blocked");
  assert.equal(again.blocker, "already_sent");
  assert.equal(h.pushes.length, 1);
  assert.equal(h.inbox.length, 1);
});

test("concurrent sends push once", async () => {
  const h = harness(world());
  const results = await Promise.all([runRatingTestPush(h.deps, { send: true }), runRatingTestPush(h.deps, { send: true })]);
  assert.deepEqual(results.map((r) => r.status).sort(), ["blocked", "sent"]);
  assert.equal(h.pushes.length, 1);
  assert.equal(h.inbox.length, 1);
});

test("Pro → Free → Pro: Free is blocked without writes, Pro again is ready", async () => {
  const w = world();
  const h = harness(w);
  assert.equal((await runRatingTestPush(h.deps, { send: false })).status, "ready");
  w.billing = FREE;
  const free = await runRatingTestPush(h.deps, { send: true });
  assert.equal(free.blocker, "target_not_pro");
  w.billing = { plan_code: "pro_monthly", status: "canceled" };
  assert.equal((await runRatingTestPush(h.deps, { send: true })).blocker, "target_not_pro");
  w.billing = null;
  assert.equal((await runRatingTestPush(h.deps, { send: true })).blocker, "target_not_pro");
  assert.equal(h.inbox.length + h.pushes.length, 0);
  w.billing = { plan_code: "pro_yearly", status: "trialing" };
  assert.equal((await runRatingTestPush(h.deps, { send: false })).status, "ready");
});

test("shared production token (other accounts also registered) is blocked", async () => {
  const w = world();
  w.all = [...w.all, dev("other-1", "tok-main"), dev("other-2", "tok-main")];
  const h = harness(w);
  const r = await runRatingTestPush(h.deps, { send: true });
  assert.equal(r.blocker, "token_not_exclusive");
  assert.equal(r.counts.tokenOwners, 3);
  assert.equal(h.inbox.length + h.pushes.length, 0);
});

test("token held by another account in sandbox only is still not exclusive", () => {
  const w = world();
  const s: RatingTestSnapshot = { targets: w.targets, billing: PRO, devices: w.devices, ownership: [dev("main", "tok-main"), dev("other", "tok-main", "sandbox")] };
  const c = checkRatingTestSnapshot(s);
  assert.equal(c.ok, false);
  assert.equal(!c.ok && c.blocker, "token_not_exclusive");
});

test("after a fresh claim (other rows gone) the same phone is exclusive again", async () => {
  const w = world();
  w.all = [...w.all, dev("other-1", "tok-main")];
  const h = harness(w);
  assert.equal((await runRatingTestPush(h.deps, { send: false })).blocker, "token_not_exclusive");
  w.all = w.all.filter((r) => r.user_id === "main");
  assert.equal((await runRatingTestPush(h.deps, { send: false })).status, "ready");
});

test("stale logout: main's row gone (other account owns phone) → no production device, nothing sent", async () => {
  const w = world();
  w.devices = w.devices.filter((d) => d.environment === "sandbox");
  w.all = [...w.devices, dev("other", "tok-main")];
  const h = harness(w);
  const r = await runRatingTestPush(h.deps, { send: true });
  assert.equal(r.blocker, "no_production_ios_device");
  assert.equal(h.pushes.length, 0);
});

test("sandbox only, multiple production devices, or non-unique target are blocked", async () => {
  const sandboxOnly = world();
  sandboxOnly.devices = sandboxOnly.devices.filter((d) => d.environment === "sandbox");
  assert.equal((await runRatingTestPush(harness(sandboxOnly).deps, { send: true })).blocker, "no_production_ios_device");

  const two = world();
  const second = dev("main", "tok-main-2");
  two.devices = [...two.devices, second];
  two.all = [...two.all, second];
  assert.equal((await runRatingTestPush(harness(two).deps, { send: true })).blocker, "multiple_production_ios_devices");

  assert.equal((await runRatingTestPush(harness(world({ targets: [] })).deps, { send: true })).blocker, "target_account_not_unique");
  assert.equal(
    (await runRatingTestPush(harness(world({ targets: [{ id: "main" }, { id: "dup" }] })).deps, { send: true })).blocker,
    "target_account_not_unique",
  );
});

test("APNs config and topic gates", async () => {
  const off = harness(world(), { apns: () => ({ configured: false, bundleId: null }) });
  assert.equal((await runRatingTestPush(off.deps, { send: true })).blocker, "apns_not_configured");
  const topic = harness(world(), { apns: () => ({ configured: true, bundleId: "com.example.other" }) });
  assert.equal((await runRatingTestPush(topic.deps, { send: true })).blocker, "apns_topic_mismatch");
  assert.equal(off.inbox.length + topic.inbox.length + off.pushes.length + topic.pushes.length, 0);
});

test("rating date must be a real past or current close", async () => {
  for (const bad of [null, "2026-12-25", "12/23/2026", ""]) {
    const h = harness(world(), { latestRatingDate: async () => bad });
    assert.equal((await runRatingTestPush(h.deps, { send: true })).blocker, "rating_date_unavailable");
    assert.equal(h.inbox.length, 0);
  }
});

test("recheck: another account registers the token between insert and send → row removed, nothing sent", async () => {
  const w = world();
  const h = harness(w);
  const insert = h.deps.insertRow;
  h.deps.insertRow = async (row) => {
    const r = await insert(row);
    w.all = [...w.all, dev("other", "tok-main")];
    return r;
  };
  const r = await runRatingTestPush(h.deps, { send: true });
  assert.equal(r.status, "blocked");
  assert.equal(r.blocker, "token_not_exclusive");
  assert.equal(h.inbox.length, 0);
  assert.equal(h.pushes.length, 0);
});

test("recheck: device replaced between insert and send → recheck_changed, nothing sent", async () => {
  const w = world();
  const h = harness(w);
  const insert = h.deps.insertRow;
  h.deps.insertRow = async (row) => {
    const r = await insert(row);
    const fresh = dev("main", "tok-new");
    w.devices = [...w.devices.filter((d) => d.environment === "sandbox"), fresh];
    w.all = [...w.devices];
    return r;
  };
  const r = await runRatingTestPush(h.deps, { send: true });
  assert.equal(r.blocker, "recheck_changed");
  assert.equal(h.inbox.length + h.pushes.length, 0);
});

test("APNs failure is reported once, not retried", async () => {
  let calls = 0;
  const h = harness(world(), {
    sendOne: async () => {
      calls += 1;
      return { ok: false, status: 400, reason: "BadDeviceToken", skipped: false };
    },
  });
  const r = await runRatingTestPush(h.deps, { send: true });
  assert.equal(r.status, "send_failed");
  assert.deepEqual(r.apns, { status: 400, reason: "BadDeviceToken" });
  assert.equal(calls, 1);
});
