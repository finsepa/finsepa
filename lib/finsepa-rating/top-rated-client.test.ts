/**
 * Web Top Ratings client: one request per TTL window, shared in flight, and an account change drops
 * both the cache and any response still in flight (never delivered to the view). Strip links do not
 * prefetch 20 stock pages.
 *   npx tsx --test lib/finsepa-rating/top-rated-client.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import {
  clearTopRatedClientCache,
  fetchTopRated,
  onTopRatedReset,
  peekTopRated,
  topRatedGeneration,
} from "./top-rated-client";

const body = { access: "full", asOf: "2026-12-23", items: [{ rank: 1, ticker: "AAA", name: "A", score: 90, zone: "excellent", asOf: "2026-12-23" }] };

test("shared in-flight request, cached inside the TTL", async () => {
  clearTopRatedClientCache();
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    return new Response(JSON.stringify(body), { status: 200 });
  }) as typeof fetch;
  try {
    const [a, b] = await Promise.all([fetchTopRated(), fetchTopRated()]);
    assert.equal(calls, 1);
    assert.equal(a.kind, "ok");
    assert.equal(b.kind, "ok");
    assert.equal((await fetchTopRated()).kind, "ok");
    assert.equal(calls, 1);
    assert.equal(peekTopRated()?.items[0]?.ticker, "AAA");
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("account change mid-flight: response superseded, nothing cached, listeners told to clear", async () => {
  clearTopRatedClientCache();
  const realFetch = globalThis.fetch;
  let release!: () => void;
  globalThis.fetch = (() =>
    new Promise<Response>((resolve) => {
      release = () => resolve(new Response(JSON.stringify(body), { status: 200 }));
    })) as typeof fetch;
  let resets = 0;
  const off = onTopRatedReset(() => resets++);
  try {
    const gen = topRatedGeneration();
    const pending = fetchTopRated();
    clearTopRatedClientCache();
    assert.notEqual(topRatedGeneration(), gen);
    release();
    assert.deepEqual(await pending, { kind: "superseded" });
    assert.equal(peekTopRated(), null);
    assert.equal(resets, 1);
  } finally {
    off();
    globalThis.fetch = realFetch;
  }
});

test("401 is reported, never cached", async () => {
  clearTopRatedClientCache();
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response("{}", { status: 401 })) as typeof fetch;
  try {
    assert.deepEqual(await fetchTopRated(), { kind: "unauthorized" });
    assert.equal(peekTopRated(), null);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("strip: ticker links opt out of prefetch; superseded results are ignored", () => {
  const src = readFileSync(path.join(__dirname, "../../components/screener/top-rated-stocks-strip.tsx"), "utf8");
  assert.match(src, /<Link\s[\s\S]*?prefetch=\{false\}/);
  assert.match(src, /r\.kind === "superseded"/);
  assert.match(src, /onTopRatedReset\(/);
});
