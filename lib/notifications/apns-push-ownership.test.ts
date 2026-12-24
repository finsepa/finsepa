/**
 * APNs fan-out ownership guard, offline: a throwaway ES256 key, an in-memory HTTP/2 transport and an
 * in-memory device table. Shared or stale tokens are never sent, an ownership read failure sends
 * nothing, a dead token is purged only for its owner, and the single-device send makes exactly one
 * request with the rating kind, ticker and notification id.
 *   npx tsx --test lib/notifications/apns-push-ownership.test.ts
 */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import http2 from "node:http2";
import Module from "node:module";
import { before, beforeEach, mock, test } from "node:test";

import type { SupabaseClient } from "@supabase/supabase-js";

type Row = Record<string, unknown>;

let apns: typeof import("@/lib/notifications/apns-push");
const requests: { host: string; path: string; body: Record<string, unknown> }[] = [];
let nextStatus = 200;
let nextReason: string | undefined;

function fakeConnect(host: string) {
  const client = new EventEmitter() as EventEmitter & { request: (h: Row) => unknown; close: () => void };
  client.close = () => {};
  client.request = (headers: Row) => {
    const req = new EventEmitter() as EventEmitter & { setEncoding: () => void; end: (b: string) => void };
    req.setEncoding = () => {};
    req.end = (body: string) => {
      requests.push({ host, path: String(headers[":path"]), body: JSON.parse(body) });
      setImmediate(() => {
        req.emit("response", { ":status": nextStatus });
        if (nextReason) req.emit("data", JSON.stringify({ reason: nextReason }));
        req.emit("end");
      });
    };
    return req;
  };
  return client;
}

function fakeAdmin(rows: Row[], opts: { failSelect?: boolean } = {}) {
  class Query implements PromiseLike<{ data: Row[] | null; error: { message: string } | null }> {
    private filters: ((r: Row) => boolean)[] = [];
    private del = false;
    select() {
      return this;
    }
    delete() {
      this.del = true;
      return this;
    }
    in(col: string, values: unknown[]) {
      this.filters.push((r) => values.includes(r[col]));
      return this;
    }
    eq(col: string, value: unknown) {
      this.filters.push((r) => r[col] === value);
      return this;
    }
    then<A, B>(ok?: ((v: { data: Row[] | null; error: { message: string } | null }) => A | PromiseLike<A>) | null, fail?: ((e: unknown) => B | PromiseLike<B>) | null) {
      return Promise.resolve(this.run()).then(ok, fail);
    }
    private run() {
      const match = (r: Row) => this.filters.every((f) => f(r));
      if (this.del) {
        for (let i = rows.length - 1; i >= 0; i--) if (match(rows[i]!)) rows.splice(i, 1);
        return { data: null, error: null };
      }
      if (opts.failSelect) return { data: null, error: { message: "boom" } };
      return { data: rows.filter(match), error: null };
    }
  }
  return { from: () => new Query() } as unknown as SupabaseClient;
}

const device = (user_id: string, token: string, environment: "production" | "sandbox" = "production") => ({
  id: `${user_id}:${token}:${environment}`,
  user_id,
  token,
  platform: "ios" as const,
  environment,
  updated_at: "2026-12-24T00:00:00Z",
});

const PAYLOAD = { title: "T", body: "B", ticker: "GOOGL", kind: "finsepa_rating", notificationId: "row-1" };

before(async () => {
  const load = (Module as unknown as { _load: (r: string, ...a: unknown[]) => unknown })._load;
  (Module as unknown as { _load: (r: string, ...a: unknown[]) => unknown })._load = (r, ...a) => (r === "server-only" ? {} : load(r, ...a));
  const { privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  process.env.APNS_KEY_ID = "TESTKEY000";
  process.env.APNS_TEAM_ID = "TESTTEAM00";
  process.env.APNS_BUNDLE_ID = "com.finsepa.app";
  process.env.APNS_PRIVATE_KEY = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  mock.method(http2, "connect", fakeConnect);
  apns = await import("@/lib/notifications/apns-push");
});

beforeEach(() => {
  requests.length = 0;
  nextStatus = 200;
  nextReason = undefined;
});

test("config status reports presence and topic only", () => {
  assert.deepEqual(apns.apnsConfigStatus(), { configured: true, bundleId: "com.finsepa.app" });
});

test("exclusive token is sent; a token shared with another account is blocked", async () => {
  const mine = device("main", "tok-mine");
  const shared = device("main", "tok-shared");
  const rows: Row[] = [mine, shared, device("other", "tok-shared")];
  const result = await apns.sendEarningsApnsToDevices(fakeAdmin(rows), [mine, shared], PAYLOAD);
  assert.deepEqual(result, { sent: 1, failed: 0, skipped: false, blocked: 1 });
  assert.equal(requests.length, 1);
  assert.equal(requests[0]!.path, "/3/device/tok-mine");
  assert.equal(requests[0]!.host, "https://api.push.apple.com");
});

test("stale account still listed on a reclaimed phone gets nothing", async () => {
  // Other account claimed the token; the stale row was removed by the claim, so only "other" owns it.
  const rows: Row[] = [device("other", "tok")];
  const result = await apns.sendEarningsApnsToDevices(fakeAdmin(rows), [device("main", "tok")], PAYLOAD);
  assert.equal(result.sent, 0);
  assert.equal(result.blocked, 1);
  assert.equal(requests.length, 0);
});

test("ownership read failure sends nothing (fail closed)", async () => {
  const d = device("main", "tok");
  const result = await apns.sendEarningsApnsToDevices(fakeAdmin([d], { failSelect: true }), [d], PAYLOAD);
  assert.deepEqual(result, { sent: 0, failed: 0, skipped: true, blocked: 1 });
  assert.equal(requests.length, 0);
});

test("dead token is purged only for its owner's row", async () => {
  nextStatus = 410;
  nextReason = "Unregistered";
  const d = device("main", "tok");
  const otherSandbox = device("other", "tok", "sandbox");
  const unrelated = device("other", "tok-2");
  const rows: Row[] = [d, otherSandbox, unrelated];
  const result = await apns.sendEarningsApnsToDevices(fakeAdmin(rows), [d], PAYLOAD);
  assert.equal(result.failed, 1);
  assert.deepEqual(rows.map((r) => r.id).sort(), [otherSandbox.id, unrelated.id].sort());
});

test("single-device send: one request, rating kind, ticker and notification id, no retry or purge", async () => {
  nextStatus = 400;
  nextReason = "BadDeviceToken";
  const d = device("main", "tok");
  const result = await apns.sendApnsToSingleDevice(d, PAYLOAD);
  assert.deepEqual(result, { ok: false, status: 400, reason: "BadDeviceToken", skipped: false });
  assert.equal(requests.length, 1);
  assert.equal(requests[0]!.body.kind, "finsepa_rating");
  assert.equal(requests[0]!.body.ticker, "GOOGL");
  assert.equal(requests[0]!.body.notificationId, "row-1");
  assert.deepEqual(requests[0]!.body.aps, { alert: { title: "T", body: "B" }, sound: "default", "mutable-content": 1 });
});
