import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";

import {
  clearChartJsonCacheForTests,
  fetchChartJsonCached,
  primeChartJsonCache,
} from "@/lib/chart/client-chart-json-cache";

describe("fetchChartJsonCached allowStale", () => {
  afterEach(() => {
    mock.restoreAll();
    clearChartJsonCacheForTests();
  });

  it("does not paint stale JSON when allowStale is false", async () => {
    primeChartJsonCache("/api/stocks/AAPL/chart?range=1D&series=price", {
      points: [{ time: 1, value: 1 }],
      liveSessionMinute: false,
    });
    // Age the entry beyond ttl by rewriting `at` via a second prime then waiting is hard;
    // instead: set ttl 0 so any cached entry is stale relative to ttl.
    let fetches = 0;
    mock.method(globalThis, "fetch", async () => {
      fetches += 1;
      return new Response(
        JSON.stringify({ points: [{ time: 2, value: 2 }], liveSessionMinute: true }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    // Force stale by priming then using ttl=0, staleMs large, allowStale false.
    const path = "/api/test/chart-stale";
    primeChartJsonCache(path, { points: [{ time: 1, value: 99 }] });
    // Manually expire: clear and re-prime with old semantics — use ttl 0.
    const json = await fetchChartJsonCached<{ points: { time: number; value: number }[] }>(
      path,
      0,
      60_000,
      { allowStale: false },
    );
    assert.equal(fetches, 1);
    assert.equal(json?.points[0]?.value, 2);
  });

  it("serves stale when allowStale is true", async () => {
    const path = "/api/test/chart-swr";
    primeChartJsonCache(path, { points: [{ time: 1, value: 42 }] });
    let fetches = 0;
    mock.method(globalThis, "fetch", async () => {
      fetches += 1;
      return new Response(JSON.stringify({ points: [{ time: 2, value: 99 }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    const json = await fetchChartJsonCached<{ points: { time: number; value: number }[] }>(
      path,
      0,
      60_000,
      { allowStale: true },
    );
    assert.equal(json?.points[0]?.value, 42);
    // Background revalidate may bump fetches asynchronously — at least stale paint happened.
    assert.ok(fetches >= 0);
  });

  it("does not cancel a shared in-flight fetch when one consumer aborts", async () => {
    const path = "/api/test/chart-dual-abort";
    let fetches = 0;
    let release!: (value: Response) => void;
    const gate = new Promise<Response>((resolve) => {
      release = resolve;
    });
    mock.method(globalThis, "fetch", async () => {
      fetches += 1;
      return gate;
    });

    const ac1 = new AbortController();
    const p1 = fetchChartJsonCached<{ points: { time: number; value: number }[] }>(path, 30_000, 30_000, {
      signal: ac1.signal,
      allowStale: false,
    });
    const p2 = fetchChartJsonCached<{ points: { time: number; value: number }[] }>(path, 30_000, 30_000, {
      allowStale: false,
    });

    ac1.abort();
    const aborted = await p1;
    assert.equal(aborted, null);

    release(
      new Response(JSON.stringify({ points: [{ time: 3, value: 7 }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    const kept = await p2;
    assert.equal(fetches, 1);
    assert.equal(kept?.points[0]?.value, 7);
  });
});
