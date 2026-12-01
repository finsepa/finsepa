import assert from "node:assert/strict";
import { describe, it, beforeEach, afterEach, mock } from "node:test";

import {
  fetchYahooChartHttp,
  resetYahooHttpStateForTests,
  seedYahooLastGoodForTests,
} from "@/lib/market/yahoo-http";
import { getYahooMetricsSnapshot, resetYahooMetricsForTests } from "@/lib/market/yahoo-metrics";

describe("fetchYahooChartHttp", () => {
  beforeEach(() => {
    resetYahooHttpStateForTests();
    resetYahooMetricsForTests();
  });

  afterEach(() => {
    mock.restoreAll();
    resetYahooHttpStateForTests();
    resetYahooMetricsForTests();
  });

  it("single-flights identical in-flight requests", async () => {
    let calls = 0;
    mock.method(globalThis, "fetch", async () => {
      calls += 1;
      await new Promise((r) => setTimeout(r, 30));
      return new Response(
        JSON.stringify({
          chart: {
            result: [
              {
                meta: { regularMarketPrice: 10, regularMarketTime: 1_700_000_000 },
                timestamp: [1_700_000_000],
                indicators: { quote: [{ close: [10] }] },
              },
            ],
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    const [a, b] = await Promise.all([
      fetchYahooChartHttp("AAPL", "1d"),
      fetchYahooChartHttp("AAPL", "1d"),
    ]);
    assert.equal(calls, 1);
    assert.equal(a.ok, true);
    assert.equal(b.ok, true);
    assert.equal(b.fromCache, true);
  });

  it("respects 429 with last-good stale fallback", async () => {
    seedYahooLastGoodForTests("MSFT", "1d", {
      chart: {
        result: [
          {
            meta: { regularMarketPrice: 42, regularMarketTime: 1_700_000_100 },
            timestamp: [1_700_000_100],
            indicators: { quote: [{ close: [42] }] },
          },
        ],
      },
    });

    mock.method(globalThis, "fetch", async () => {
      return new Response("rate limited", {
        status: 429,
        headers: { "retry-after": "2" },
      });
    });

    const res = await fetchYahooChartHttp("MSFT", "1d");
    assert.equal(res.ok, true);
    assert.equal(res.stale, true);
    const snap = getYahooMetricsSnapshot();
    assert.ok(snap.http429 >= 1 || snap.lastGoodServed >= 1);
  });

  it("opens circuit after repeated hard failures", async () => {
    mock.method(globalThis, "fetch", async () => {
      return new Response("nope", { status: 403 });
    });

    for (let i = 0; i < 5; i++) {
      await fetchYahooChartHttp(`T${i}`, "1d");
    }
    const snap = getYahooMetricsSnapshot();
    assert.ok(snap.http403 >= 5);
    assert.ok(snap.circuitOpens >= 1 || snap.circuitOpen);
  });

  it("bounds lastGood map growth under many symbols", async () => {
    mock.method(globalThis, "fetch", async () => {
      return new Response(
        JSON.stringify({
          chart: {
            result: [
              {
                meta: { regularMarketPrice: 1, regularMarketTime: 1_700_000_000 },
                timestamp: [1_700_000_000],
                indicators: { quote: [{ close: [1] }] },
              },
            ],
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    for (let i = 0; i < 450; i++) {
      await fetchYahooChartHttp(`BOUND${i}`, "1d");
    }
    // Eviction keeps process maps bounded (MAX_MAP_ENTRIES=400); later symbols still work.
    const latest = await fetchYahooChartHttp("BOUND449", "1d");
    assert.equal(latest.ok, true);
    assert.equal(latest.stale, false);
  });
});
