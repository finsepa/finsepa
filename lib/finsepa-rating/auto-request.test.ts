/**
 * Automatic on-demand Preview request: once per listing, bounded retry, no repeat for limits,
 * joining a pending request on reactivation, no retry while hidden, and the handler gate (Pro only, no provider call).
 *   npx tsx --test lib/finsepa-rating/auto-request.test.ts
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { AUTO_REQUEST_RETRY_MS, createAutoRequestRegistry, runAutoRequest } from "./auto-request";
import { handleRatingCoverageRequest, handleRatingRequest, type RatingHandlerDeps } from "./handler";
import type { RatingCoverageRequestResult } from "./rating-client";
import { createRequestWake } from "./request-wake";

test("request wake: deferred after the response, one run at a time, batched follow-up, failures absorbed", async () => {
  const queue: (() => void)[] = [];
  const runs: string[][] = [];
  const done: string[] = [];
  let release!: () => void;
  const w = createRequestWake({
    defer: (fn) => void queue.push(fn),
    run: (tickers) => {
      runs.push(tickers);
      if (runs.length === 1) return new Promise((r) => (release = () => r({ status: "ran" })));
      if (runs.length === 2) return Promise.reject(new Error("provider down"));
      return Promise.resolve({ status: "up_to_date" });
    },
    onDone: (t, s) => done.push(`${t.join(",")}:${s}`),
  });
  w.wake("SPOT");
  assert.deepEqual(runs, [], "nothing runs inside the request handler");
  queue.shift()!();
  assert.deepEqual(runs, [["SPOT"]]);
  w.wake("DKNG");
  w.wake("CHWY");
  assert.equal(queue.length, 0, "no second run while one is in flight");
  release();
  await new Promise((r) => setImmediate(r));
  queue.shift()!();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(runs, [["SPOT"], ["CHWY", "DKNG"]]);
  assert.deepEqual(done, ["SPOT:ran", "CHWY,DKNG:error"]);
  assert.equal(w.idle, true);
});

function mock(results: RatingCoverageRequestResult[]) {
  const calls: number[] = [];
  const sleeps: number[] = [];
  return {
    calls,
    sleeps,
    request: async () => {
      calls.push(calls.length);
      return results[calls.length - 1] ?? "error";
    },
    sleep: async (ms: number) => void sleeps.push(ms),
  };
}

const visible = () => true;

test("one automatic request per listing; remounts and navigation back join it instead of repeating", async () => {
  const registry = createAutoRequestRegistry();
  const m = mock(["queued", "queued"]);
  assert.equal(await runAutoRequest({ key: "/api/stocks/SPOT/rating", registry, request: m.request, canRetry: visible, sleep: m.sleep }), "queued");
  assert.equal(await runAutoRequest({ key: "/api/stocks/SPOT/rating", registry, request: m.request, canRetry: visible, sleep: m.sleep }), "queued");
  assert.equal(m.calls.length, 1);
  assert.equal(await runAutoRequest({ key: "/api/stocks/DKNG/rating", registry, request: m.request, canRetry: visible, sleep: m.sleep }), "queued");
  assert.equal(m.calls.length, 2, "another listing is its own request");
});

test("switching away while the POST is pending: reactivation joins the same request, no duplicate POST", async () => {
  const registry = createAutoRequestRegistry();
  let resolve!: (r: RatingCoverageRequestResult) => void;
  let posts = 0;
  const request = () => {
    posts++;
    return new Promise<RatingCoverageRequestResult>((r) => (resolve = r));
  };
  // First mount starts the POST, then the tab is deactivated and its result ignored.
  let firstCancelled = false;
  const applied: string[] = [];
  void runAutoRequest({ key: "SPOT", registry, request, canRetry: visible }).then((r) => {
    if (!firstCancelled) applied.push(`first:${r}`);
  });
  firstCancelled = true;
  // Reactivated while still pending: joins.
  const resumed = runAutoRequest({ key: "SPOT", registry, request, canRetry: visible }).then((r) => applied.push(`resumed:${r}`));
  resolve("queued");
  await resumed;
  assert.equal(posts, 1);
  assert.deepEqual(applied, ["resumed:queued"], "only the active view applies the result");
  // Reactivated after it settled: answered immediately, still one POST.
  assert.equal(await runAutoRequest({ key: "SPOT", registry, request, canRetry: visible }), "queued");
  assert.equal(posts, 1);
});

test("ticker change: a pending result for the old endpoint never lands on the new one", async () => {
  const registry = createAutoRequestRegistry();
  let resolveOld!: (r: RatingCoverageRequestResult) => void;
  const shown: Record<string, string> = {};
  let current = "/api/stocks/SPOT/rating";
  const mount = (endpoint: string, request: () => Promise<RatingCoverageRequestResult>) =>
    runAutoRequest({ key: endpoint, registry, request, canRetry: visible }).then((r) => {
      if (current === endpoint) shown[endpoint] = r;
    });
  const old = mount(current, () => new Promise((r) => (resolveOld = r)));
  current = "/api/stocks/DKNG/rating";
  await mount(current, async () => "daily_limit");
  resolveOld("queued");
  await old;
  assert.deepEqual(shown, { "/api/stocks/DKNG/rating": "daily_limit" });
});

test("transient error retries once after a delay, then releases so a later visit may try again", async () => {
  const registry = createAutoRequestRegistry();
  const ok = mock(["error", "queued"]);
  assert.equal(await runAutoRequest({ key: "A", registry, request: ok.request, canRetry: visible, sleep: ok.sleep }), "queued");
  assert.deepEqual(ok.sleeps, [AUTO_REQUEST_RETRY_MS]);
  assert.equal(registry.has("A"), true);

  const bad = mock(["error", "error", "queued"]);
  assert.equal(await runAutoRequest({ key: "B", registry, request: bad.request, canRetry: visible, sleep: bad.sleep }), "error");
  assert.equal(bad.calls.length, 2, "bounded to two attempts");
  assert.equal(registry.has("B"), false);
  const thrown = await runAutoRequest({ key: "C", registry, request: () => Promise.reject(new Error("net")), canRetry: () => false });
  assert.equal(thrown, "error");
});

test("limits are final: no retry, no repeat", async () => {
  const registry = createAutoRequestRegistry();
  for (const limit of ["daily_limit", "queue_full"] as const) {
    const m = mock([limit, "queued"]);
    assert.equal(await runAutoRequest({ key: limit, registry, request: m.request, canRetry: visible, sleep: m.sleep }), limit);
    assert.equal(await runAutoRequest({ key: limit, registry, request: m.request, canRetry: visible, sleep: m.sleep }), limit);
    assert.equal(m.calls.length, 1);
  }
});

test("no retry while hidden: hidden at the error or during the wait stops, and a later visible visit may try again", async () => {
  const registry = createAutoRequestRegistry();
  const hidden = mock(["error", "queued"]);
  assert.equal(await runAutoRequest({ key: "H", registry, request: hidden.request, canRetry: () => false, sleep: hidden.sleep }), "error");
  assert.equal(hidden.calls.length, 1);
  assert.deepEqual(hidden.sleeps, []);
  assert.equal(registry.has("H"), false);

  let isVisible = true;
  const r = mock(["error", "queued"]);
  const out = await runAutoRequest({
    key: "Y",
    registry,
    request: r.request,
    canRetry: () => isVisible,
    sleep: async () => {
      isVisible = false;
    },
  });
  assert.equal(out, "error");
  assert.equal(r.calls.length, 1);
  assert.equal(await runAutoRequest({ key: "Y", registry, request: r.request, canRetry: () => true }), "queued");
  assert.equal(r.calls.length, 2);
});

function deps(pro: boolean) {
  const enqueued: string[] = [];
  const d: RatingHandlerDeps = {
    resolveViewer: async () => ({ userId: "u" }),
    resolveIsPro: async () => pro,
    isCovered: () => false,
    loadPayload: async () => null,
    previewRequests: {
      status: (t) => (enqueued.includes(t) ? "queued" : null),
      enqueue: (t) => {
        if (enqueued.includes(t)) return "already_queued";
        enqueued.push(t);
        return "queued";
      },
    },
  };
  return { d, enqueued };
}

test("mock auto-generation flow: Pro open offers a request, auto POST queues once, reopen shows queued; free never", async () => {
  const pro = deps(true);
  const first = await (await handleRatingRequest("SPOT", pro.d)).json();
  assert.deepEqual(first.request, { status: "available" }, "auto request only fires when the server offers it");
  const registry = createAutoRequestRegistry();
  const post = async () => (await (await handleRatingCoverageRequest("SPOT", pro.d)).json()).status as RatingCoverageRequestResult;
  assert.equal(await runAutoRequest({ key: "SPOT", registry, request: post, canRetry: visible }), "queued");
  assert.equal(await runAutoRequest({ key: "SPOT", registry, request: post, canRetry: visible }), "queued");
  assert.deepEqual(pro.enqueued, ["SPOT"]);
  const reopened = await (await handleRatingRequest("SPOT", pro.d)).json();
  assert.deepEqual(reopened.request, { status: "queued" }, "a later open polls instead of requesting again");

  const free = deps(false);
  const f = await (await handleRatingRequest("SPOT", free.d)).json();
  assert.equal(f.request, undefined, "free members get no request offer");
  assert.equal((await handleRatingCoverageRequest("SPOT", free.d)).status, 403);
  assert.deepEqual(free.enqueued, []);
});
