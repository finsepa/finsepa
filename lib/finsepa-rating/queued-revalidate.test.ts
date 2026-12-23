/**
 * Bounded revalidation of queued Preview requests and daily universe refresh timing.
 *   npx tsx --test lib/finsepa-rating/queued-revalidate.test.ts
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { handleRatingRequest, type RatingHandlerDeps } from "./handler";
import { PREVIEW_UNIVERSE_REFRESH_MS, isUniverseRefreshDue } from "./preview";
import {
  QUEUED_REVALIDATE_DELAYS_MS,
  QUEUED_REVALIDATE_MAX_CHECKS,
  createQueuedRevalidator,
  type QueuedRevalidateEnv,
} from "./queued-revalidate";

function fakeEnv(results: ("pending" | "done")[] = []) {
  let now = 0;
  let visible = true;
  let seq = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  let checks = 0;
  const env: QueuedRevalidateEnv = {
    check: async () => results[checks++] ?? "pending",
    isVisible: () => visible,
    setTimer: (fn, ms) => {
      timers.set(++seq, { at: now + ms, fn });
      return seq;
    },
    clearTimer: (id) => void timers.delete(id as number),
    now: () => now,
  };
  const flush = () => new Promise((r) => setImmediate(r));
  return {
    env,
    timers,
    get calls() {
      return checks;
    },
    setVisible: (v: boolean) => (visible = v),
    async advance(ms: number) {
      const until = now + ms;
      for (;;) {
        const next = [...timers.entries()].sort((a, b) => a[1].at - b[1].at)[0];
        if (!next || next[1].at > until) break;
        timers.delete(next[0]);
        now = next[1].at;
        next[1].fn();
        await flush();
      }
      now = until;
    },
    flush,
  };
}

test("universe membership refreshes daily; explicit modes override", () => {
  const now = new Date("2026-12-22T17:00:00Z");
  assert.equal(PREVIEW_UNIVERSE_REFRESH_MS, 24 * 60 * 60 * 1000);
  assert.equal(isUniverseRefreshDue(null, now), true);
  assert.equal(isUniverseRefreshDue({ fetchedAt: "2026-12-22T00:00:00Z" }, now), false);
  assert.equal(isUniverseRefreshDue({ fetchedAt: "2026-12-21T17:00:00Z" }, now), true);
  assert.equal(isUniverseRefreshDue({ fetchedAt: "2026-12-15T00:00:00Z" }, now, "never"), false);
  assert.equal(isUniverseRefreshDue({ fetchedAt: "2026-12-22T16:00:00Z" }, now, "force"), true);
  assert.equal(isUniverseRefreshDue({ fetchedAt: "garbage" }, now), true);
});

test("revalidation backs off and stops on success", async () => {
  const f = fakeEnv(["pending", "pending", "done"]);
  const r = createQueuedRevalidator(f.env);
  r.start();
  await f.advance(QUEUED_REVALIDATE_DELAYS_MS[0] - 1);
  assert.equal(f.calls, 0, "no check on mount (the page load already fetched)");
  await f.advance(1);
  assert.equal(f.calls, 1);
  await f.advance(QUEUED_REVALIDATE_DELAYS_MS[1]);
  assert.equal(f.calls, 2);
  await f.advance(QUEUED_REVALIDATE_DELAYS_MS[2]);
  assert.equal(f.calls, 3);
  assert.equal(r.active, false);
  assert.equal(f.timers.size, 0);
  await f.advance(60 * 60_000);
  assert.equal(f.calls, 3);
});

test("revalidation is capped", async () => {
  const f = fakeEnv();
  const r = createQueuedRevalidator(f.env);
  r.start();
  await f.advance(24 * 60 * 60_000);
  assert.equal(f.calls, QUEUED_REVALIDATE_MAX_CHECKS);
  r.wake();
  await f.flush();
  assert.equal(f.calls, QUEUED_REVALIDATE_MAX_CHECKS);
  assert.equal(f.timers.size, 0);
});

test("hidden page pauses; visibility/focus resumes with a minimum gap; stop on unmount", async () => {
  const f = fakeEnv();
  const r = createQueuedRevalidator(f.env);
  r.start();
  f.setVisible(false);
  await f.advance(10 * 60_000);
  assert.equal(f.calls, 0, "no checks while hidden");
  f.setVisible(true);
  r.wake();
  await f.flush();
  assert.equal(f.calls, 1, "check on becoming visible");
  r.wake();
  await f.flush();
  assert.equal(f.calls, 1, "focus right after a check is deferred");
  r.stop();
  await f.advance(60 * 60_000);
  r.wake();
  await f.flush();
  assert.equal(f.calls, 1);
  assert.equal(f.timers.size, 0);
});

test("a queued request turns into a full payload once the scheduler covers it (local reads only)", async () => {
  let covered = false;
  const calls: string[] = [];
  const deps: RatingHandlerDeps = {
    resolveViewer: async () => ({ userId: "u" }),
    resolveIsPro: async () => true,
    isCovered: () => covered,
    loadPayload: async (t) => {
      calls.push(`load:${t}`);
      return { access: "full", ticker: t } as never;
    },
    previewRequests: { status: () => (covered ? null : "queued"), enqueue: () => "queued" },
  };
  const before = await (await handleRatingRequest("AFRM", deps)).json();
  assert.deepEqual([before.access, before.request], ["not_covered", { status: "queued" }]);
  covered = true;
  const after = await handleRatingRequest("AFRM", deps);
  assert.equal(after.status, 200);
  assert.equal(after.headers.get("cache-control"), "private, no-store, max-age=0");
  assert.deepEqual(calls, ["load:AFRM"]);
});
