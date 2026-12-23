/**
 *   npx tsx --test lib/finsepa-rating/access-handler.test.ts
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { decideRatingAccess, FREE_RATING_TICKERS, isFreeRatingTicker } from "./access";
import { handleRatingRequest, type RatingHandlerDeps } from "./handler";
import type { RatingFullPayload } from "./types";

const COVERED = new Set(["GOOGL", "META", "MSFT", "AAPL", "BRK-B"]);
const FAKE_PAYLOAD = { access: "full", ticker: "X", series: { d: ["2026-12-15"] } } as unknown as RatingFullPayload;

function deps(opts: { viewer?: boolean; pro?: boolean }) {
  const calls = { loadPayload: [] as string[], resolveIsPro: 0 };
  const d: RatingHandlerDeps = {
    resolveViewer: async () => (opts.viewer === false ? null : { userId: "u1" }),
    resolveIsPro: async () => {
      calls.resolveIsPro++;
      return !!opts.pro;
    },
    isCovered: (t) => COVERED.has(t),
    loadPayload: async (t) => {
      calls.loadPayload.push(t);
      return { ...FAKE_PAYLOAD, ticker: t };
    },
  };
  return { d, calls };
}

function assertPrivate(res: Response) {
  assert.equal(res.headers.get("cache-control"), "private, no-store, max-age=0");
  assert.match(res.headers.get("vary") ?? "", /Cookie/);
  assert.match(res.headers.get("vary") ?? "", /Authorization/);
}

test("free list is exactly GOOGL, META, MSFT", () => {
  assert.deepEqual([...FREE_RATING_TICKERS].sort(), ["GOOGL", "META", "MSFT"]);
  assert.equal(isFreeRatingTicker("googl"), true);
  assert.equal(isFreeRatingTicker("AAPL"), false);
  assert.equal(isFreeRatingTicker("GOOG"), false);
});

test("decideRatingAccess ordering", () => {
  assert.equal(decideRatingAccess({ signedIn: false, isPro: true, ticker: "GOOGL", covered: true }), "unauthorized");
  assert.equal(decideRatingAccess({ signedIn: true, isPro: true, ticker: "ZZZZ", covered: false }), "not_covered");
  assert.equal(decideRatingAccess({ signedIn: true, isPro: false, ticker: "META", covered: true }), "full");
  assert.equal(decideRatingAccess({ signedIn: true, isPro: false, ticker: "AAPL", covered: true }), "locked");
  assert.equal(decideRatingAccess({ signedIn: true, isPro: true, ticker: "AAPL", covered: true }), "full");
});

test("anonymous viewer gets 401 and no data is loaded", async () => {
  const { d, calls } = deps({ viewer: false });
  const res = await handleRatingRequest("GOOGL", d);
  assert.equal(res.status, 401);
  assertPrivate(res);
  assert.equal(calls.loadPayload.length, 0);
  assert.equal(calls.resolveIsPro, 0);
});

test("Free viewer gets full data for the three free tickers", async () => {
  for (const t of FREE_RATING_TICKERS) {
    const { d, calls } = deps({ pro: false });
    const res = await handleRatingRequest(t.toLowerCase(), d);
    assert.equal(res.status, 200);
    assertPrivate(res);
    assert.deepEqual(calls.loadPayload, [t]);
    assert.equal(((await res.json()) as { ticker: string }).ticker, t);
  }
});

test("Free viewer on another covered stock is locked with no rating data", async () => {
  const { d, calls } = deps({ pro: false });
  const res = await handleRatingRequest("AAPL", d);
  assert.equal(res.status, 403);
  assertPrivate(res);
  assert.equal(calls.loadPayload.length, 0, "payload must not be read before the gate");
  const body = (await res.json()) as Record<string, unknown>;
  assert.deepEqual(Object.keys(body).sort(), ["access", "samples", "ticker"]);
  assert.equal(body.access, "locked");
  assert.deepEqual(body.samples, ["GOOGL", "META", "MSFT"]);
});

test("Pro viewer gets full data on any covered stock", async () => {
  const { d, calls } = deps({ pro: true });
  const res = await handleRatingRequest("brk.b", d);
  assert.equal(res.status, 200);
  assertPrivate(res);
  assert.deepEqual(calls.loadPayload, ["BRK-B"]);
});

test("uncovered and invalid tickers never load data", async () => {
  const a = deps({ pro: true });
  const nc = await handleRatingRequest("ZZZZ", a.d);
  assert.equal(nc.status, 200);
  assert.equal(((await nc.json()) as { access: string }).access, "not_covered");
  assert.equal(a.calls.loadPayload.length, 0);
  assert.equal(a.calls.resolveIsPro, 0);

  const b = deps({ pro: true });
  const bad = await handleRatingRequest("../etc/passwd", b.d);
  assert.equal(bad.status, 400);
  assertPrivate(bad);
  assert.equal(b.calls.loadPayload.length, 0);
});
