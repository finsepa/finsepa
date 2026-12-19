import assert from "node:assert/strict";
import { describe, it, beforeEach, afterEach, mock } from "node:test";

import {
  expireTiingoBarsSoftCacheForTests,
  fetchTiingo1mBars,
  fetchTiingoSnapshotQuotes,
  resetTiingoHttpStateForTests,
  seedTiingoLastGoodForTests,
  setTiingoUpstreamEnabledForTests,
  TIINGO_SNAPSHOT_MAX_BATCH,
} from "@/lib/market/tiingo-http";
import {
  getTiingoMetricsSnapshot,
  resetTiingoMetricsForTests,
  tiingoMetricsRecordRequest,
} from "@/lib/market/tiingo-metrics";
import { tiingoSymbolForEquity } from "@/lib/market/tiingo-equity-symbol";

function snapshotRow(ticker: string, last: number, prev: number, ts?: string) {
  return {
    ticker,
    tngoLast: last,
    prevClose: prev,
    timestamp: ts ?? "2026-03-01T14:30:00.000Z",
  };
}

describe("tiingoSymbolForEquity", () => {
  it("maps share classes and strips .US", () => {
    assert.equal(tiingoSymbolForEquity("AAPL.US"), "AAPL");
    assert.equal(tiingoSymbolForEquity("BRK.B"), "BRK-B");
    assert.equal(tiingoSymbolForEquity("BRK.A.US"), "BRK-A");
  });

  it("returns null for cash indices", () => {
    assert.equal(tiingoSymbolForEquity("GSPC.INDX"), null);
    assert.equal(tiingoSymbolForEquity("NDX.INDX"), null);
    assert.equal(tiingoSymbolForEquity("VIX.INDX"), null);
  });

  it("returns null for crypto-catalog bare tickers unless explicit equity class", () => {
    assert.equal(tiingoSymbolForEquity("BTC"), null);
    assert.equal(tiingoSymbolForEquity("ETH"), null);
    assert.equal(tiingoSymbolForEquity("BTC", { assetClass: "equity" }), "BTC");
  });
});

describe("fetchTiingoSnapshotQuote asset-class routing", () => {
  const prevKey = process.env.TIINGO_API_KEY;

  beforeEach(() => {
    process.env.TIINGO_API_KEY = "test-key";
    resetTiingoHttpStateForTests();
    resetTiingoMetricsForTests();
    setTiingoUpstreamEnabledForTests(true);
    mock.restoreAll();
  });

  afterEach(() => {
    mock.restoreAll();
    setTiingoUpstreamEnabledForTests(null);
    if (prevKey === undefined) delete process.env.TIINGO_API_KEY;
    else process.env.TIINGO_API_KEY = prevKey;
  });

  it("does not upstream bare crypto-catalog tickers; explicit equity class does", async () => {
    const { fetchTiingoSnapshotQuote } = await import("@/lib/market/tiingo-http");
    let urls: string[] = [];
    mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
      urls.push(String(input));
      return new Response(JSON.stringify([snapshotRow("BTC", 20.5, 19.0)]), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });

    assert.equal(await fetchTiingoSnapshotQuote("BTC"), null);
    assert.equal(urls.length, 0);

    const q = await fetchTiingoSnapshotQuote("BTC", { assetClass: "equity" });
    assert.ok(q);
    assert.equal(q!.price, 20.5);
    assert.equal(urls.length, 1);
  });
});

describe("fetchTiingoSnapshotQuotes", () => {
  const prevKey = process.env.TIINGO_API_KEY;

  beforeEach(() => {
    process.env.TIINGO_API_KEY = "test-key";
    resetTiingoHttpStateForTests();
    resetTiingoMetricsForTests();
    setTiingoUpstreamEnabledForTests(true);
  });

  afterEach(() => {
    mock.restoreAll();
    resetTiingoHttpStateForTests();
    resetTiingoMetricsForTests();
    if (prevKey === undefined) delete process.env.TIINGO_API_KEY;
    else process.env.TIINGO_API_KEY = prevKey;
  });

  it("batches unique tickers in one upstream request and fills per-ticker cache", async () => {
    let calls = 0;
    mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
      calls += 1;
      const url = String(input);
      assert.match(url, /tiingo\/equity\/intraday\?tickers=/);
      assert.doesNotMatch(url, /iex/);
      return new Response(
        JSON.stringify([
          snapshotRow("AAPL", 190.5, 189),
          snapshotRow("TSLA", 250.1, 248),
          snapshotRow("SPY", 510.2, 508),
        ]),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    const map = await fetchTiingoSnapshotQuotes(["AAPL", "TSLA", "AAPL", "spy"]);
    assert.equal(calls, 1);
    assert.equal(map.size, 3);
    assert.equal(map.get("AAPL")?.price, 190.5);
    assert.equal(map.get("AAPL")?.previousClose, 189);
    assert.equal(map.get("AAPL")?.stale, false);
    assert.ok((map.get("AAPL")?.quotedAtSec ?? 0) > 0);

    // Second call should hit tip cache (no new upstream).
    const again = await fetchTiingoSnapshotQuotes(["AAPL"]);
    assert.equal(calls, 1);
    assert.equal(again.get("AAPL")?.price, 190.5);

    const snap = getTiingoMetricsSnapshot();
    assert.equal(snap.requests, 1);
    assert.ok(snap.batchRequests >= 1);
    assert.ok(snap.cacheHits >= 1);
  });

  it("chunks above max batch size", async () => {
    const tickers = Array.from({ length: TIINGO_SNAPSHOT_MAX_BATCH + 5 }, (_, i) => `T${i}`);
    let calls = 0;
    mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
      calls += 1;
      const url = String(input);
      const m = url.match(/tickers=([^&]+)/);
      const list = decodeURIComponent(m?.[1] ?? "").split(",").filter(Boolean);
      assert.ok(list.length <= TIINGO_SNAPSHOT_MAX_BATCH);
      return new Response(
        JSON.stringify(list.map((t) => snapshotRow(t.toUpperCase(), 10 + calls, 9))),
        { status: 200 },
      );
    });

    const map = await fetchTiingoSnapshotQuotes(tickers);
    assert.equal(calls, 2);
    assert.equal(map.size, tickers.length);
  });

  it("handles partial / missing symbols without failing the batch", async () => {
    mock.method(globalThis, "fetch", async () => {
      return new Response(JSON.stringify([snapshotRow("AAPL", 100, 99)]), { status: 200 });
    });
    const map = await fetchTiingoSnapshotQuotes(["AAPL", "ZZZZNOTAREAL", "GSPC.INDX"]);
    assert.equal(map.get("AAPL")?.price, 100);
    assert.equal(map.has("ZZZZNOTAREAL"), false);
    assert.equal(map.has("GSPC.INDX"), false);
  });

  it("flags fetch-time stamps when the row has no usable timestamp", async () => {
    mock.method(globalThis, "fetch", async () => {
      return new Response(
        JSON.stringify([
          snapshotRow("AAPL", 100, 99),
          { ticker: "MSFT", tngoLast: 400, prevClose: 399 },
          { ticker: "NVDA", tngoLast: 800, prevClose: 790, timestamp: "not-a-date" },
        ]),
        { status: 200 },
      );
    });
    const map = await fetchTiingoSnapshotQuotes(["AAPL", "MSFT", "NVDA"]);
    assert.equal(map.get("AAPL")?.quotedAtInferred, undefined);
    assert.equal(map.get("AAPL")?.quotedAtSec, Math.floor(Date.parse("2026-03-01T14:30:00.000Z") / 1000));
    assert.equal(map.get("MSFT")?.quotedAtInferred, true);
    assert.equal(map.get("NVDA")?.quotedAtInferred, true);
  });

  it("serves last-good stale on 429", async () => {
    seedTiingoLastGoodForTests({
      tiingoSymbol: "MSFT",
      finsepaSymbol: "MSFT",
      price: 421,
      previousClose: 418,
      quotedAtSec: 1_700_000_000,
      stale: true,
    });
    mock.method(globalThis, "fetch", async () => {
      return new Response("rate limited", { status: 429, headers: { "retry-after": "2" } });
    });
    const map = await fetchTiingoSnapshotQuotes(["MSFT"]);
    assert.equal(map.get("MSFT")?.price, 421);
    assert.equal(map.get("MSFT")?.stale, true);
    assert.equal(map.get("MSFT")?.quotedAtSec, 1_700_000_000);
    const snap = getTiingoMetricsSnapshot();
    assert.ok(snap.http429 >= 1 || snap.lastGoodServed >= 1);
  });

  it("respects kill switch and skips upstream", async () => {
    let calls = 0;
    mock.method(globalThis, "fetch", async () => {
      calls += 1;
      return new Response(JSON.stringify([snapshotRow("AAPL", 1, 1)]), { status: 200 });
    });
    setTiingoUpstreamEnabledForTests(false);
    const map = await fetchTiingoSnapshotQuotes(["AAPL"]);
    assert.equal(calls, 0);
    assert.equal(map.size, 0);
    const snap = getTiingoMetricsSnapshot();
    assert.ok(snap.killSwitchSkips >= 1);
  });

  it("opens circuit after repeated hard failures", async () => {
    mock.method(globalThis, "fetch", async () => {
      return new Response("forbidden", { status: 403 });
    });
    for (let i = 0; i < 5; i++) {
      await fetchTiingoSnapshotQuotes([`SYM${i}`]);
    }
    const snap = getTiingoMetricsSnapshot();
    assert.ok(snap.http403 >= 5 || (snap.byStatus.http_403 ?? 0) >= 5);
    assert.ok(snap.circuitOpens >= 1 || snap.circuitOpen);
  });

  it("single-flights identical batch keys", async () => {
    let calls = 0;
    mock.method(globalThis, "fetch", async () => {
      calls += 1;
      await new Promise((r) => setTimeout(r, 40));
      return new Response(JSON.stringify([snapshotRow("NVDA", 800, 790)]), { status: 200 });
    });
    const [a, b] = await Promise.all([
      fetchTiingoSnapshotQuotes(["NVDA"]),
      fetchTiingoSnapshotQuotes(["NVDA"]),
    ]);
    assert.equal(calls, 1);
    assert.equal(a.get("NVDA")?.price, 800);
    assert.equal(b.get("NVDA")?.price, 800);
  });
});

describe("fetchTiingo1mBars", () => {
  const prevKey = process.env.TIINGO_API_KEY;

  beforeEach(() => {
    process.env.TIINGO_API_KEY = "test-key";
    resetTiingoHttpStateForTests();
    resetTiingoMetricsForTests();
    setTiingoUpstreamEnabledForTests(true);
  });

  afterEach(() => {
    mock.restoreAll();
    resetTiingoHttpStateForTests();
    resetTiingoMetricsForTests();
    if (prevKey === undefined) delete process.env.TIINGO_API_KEY;
    else process.env.TIINGO_API_KEY = prevKey;
  });

  it("requests 1min afterHours bars and normalizes closes", async () => {
    const recentIso = new Date(Date.now() - 60_000).toISOString();
    mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
      const url = String(input);
      assert.match(url, /\/tiingo\/equity\/intraday\/aapl\/prices/);
      assert.match(url, /resampleFreq=1min/);
      assert.match(url, /afterHours=true/);
      return new Response(
        JSON.stringify([
          {
            date: recentIso,
            open: 100,
            high: 101,
            low: 99.5,
            close: 100.5,
            volume: 1000,
          },
        ]),
        { status: 200 },
      );
    });
    const { bars, stale } = await fetchTiingo1mBars("AAPL", { rangeDays: 1 });
    assert.equal(stale, false);
    assert.equal(bars.length, 1);
    assert.equal(bars[0]?.close, 100.5);
    assert.ok((bars[0]?.time ?? 0) > 0);
  });

  it("skips bars upstream when kill switch is on", async () => {
    let calls = 0;
    mock.method(globalThis, "fetch", async () => {
      calls += 1;
      return new Response("[]", { status: 200 });
    });
    setTiingoUpstreamEnabledForTests(false);
    const { bars } = await fetchTiingo1mBars("AAPL");
    assert.equal(calls, 0);
    assert.equal(bars.length, 0);
  });

  it("incrementally refetches from last bar day when soft already covers lookback", async () => {
    const starts: string[] = [];
    const nowMs = Date.now();
    const oldMs = nowMs - 5 * 86_400_000;
    const tipMs = nowMs - 120_000;
    const tipYmd = new Date(tipMs).toISOString().slice(0, 10);
    let call = 0;
    mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      starts.push(url.searchParams.get("startDate") ?? "");
      call += 1;
      // Cold: two bars spanning the lookback. Incremental: tip bar only.
      const rows =
        call === 1
          ? [
              {
                date: new Date(oldMs).toISOString(),
                open: 100,
                high: 101,
                low: 99,
                close: 100,
                volume: 10,
              },
              {
                date: new Date(tipMs).toISOString(),
                open: 100,
                high: 101,
                low: 99,
                close: 100.5,
                volume: 10,
              },
            ]
          : [
              {
                date: new Date(tipMs + 60_000).toISOString(),
                open: 100,
                high: 101,
                low: 99,
                close: 100.6,
                volume: 10,
              },
            ];
      return new Response(JSON.stringify(rows), { status: 200 });
    });

    const first = await fetchTiingo1mBars("AAPL", { rangeDays: 5 });
    assert.ok(first.bars.length >= 2);
    const coldStart = starts[0]!;
    assert.match(coldStart, /^\d{4}-\d{2}-\d{2}$/);

    await fetchTiingo1mBars("AAPL", { rangeDays: 5 });
    assert.equal(starts.length, 1);

    expireTiingoBarsSoftCacheForTests();
    const second = await fetchTiingo1mBars("AAPL", { rangeDays: 5 });
    assert.equal(starts.length, 2);
    assert.equal(starts[1], tipYmd);
    assert.ok(starts[1]! >= coldStart);
    assert.ok(second.bars.length >= 1);
  });

  it("full-refetches when soft lookback is shorter than requested rangeDays", async () => {
    const starts: string[] = [];
    const nowMs = Date.now();
    mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      starts.push(url.searchParams.get("startDate") ?? "");
      return new Response(
        JSON.stringify([
          {
            date: new Date(nowMs - 60_000).toISOString(),
            open: 100,
            high: 101,
            low: 99,
            close: 100.5,
            volume: 10,
          },
        ]),
        { status: 200 },
      );
    });

    await fetchTiingo1mBars("AAPL", { rangeDays: 5 });
    assert.equal(starts.length, 1);
    expireTiingoBarsSoftCacheForTests();
    await fetchTiingo1mBars("AAPL", { rangeDays: 8 });
    assert.equal(starts.length, 2);
    // Expanded lookback must not incremental-tip from a short soft window.
    assert.ok(starts[1]! < starts[0]! || starts[1] !== new Date(nowMs).toISOString().slice(0, 10));
    assert.match(starts[1]!, /^\d{4}-\d{2}-\d{2}$/);
  });
});

describe("Tiingo quota thresholds", () => {
  const prevHour = process.env.TIINGO_QUOTA_REQUESTS_PER_HOUR;
  const prevBytes = process.env.TIINGO_QUOTA_BYTES_PER_MONTH;

  beforeEach(() => {
    resetTiingoMetricsForTests();
    process.env.TIINGO_QUOTA_REQUESTS_PER_HOUR = "10";
    process.env.TIINGO_QUOTA_BYTES_PER_MONTH = "1000B";
  });

  afterEach(() => {
    resetTiingoMetricsForTests();
    if (prevHour === undefined) delete process.env.TIINGO_QUOTA_REQUESTS_PER_HOUR;
    else process.env.TIINGO_QUOTA_REQUESTS_PER_HOUR = prevHour;
    if (prevBytes === undefined) delete process.env.TIINGO_QUOTA_BYTES_PER_MONTH;
    else process.env.TIINGO_QUOTA_BYTES_PER_MONTH = prevBytes;
  });

  it("fires 50/75/90 hourly request alerts once each", () => {
    for (let i = 0; i < 5; i++) {
      tiingoMetricsRecordRequest({
        symbol: "AAPL",
        ok: true,
        statusBucket: "ok",
        latencyMs: 10,
        bytes: 1,
      });
    }
    let snap = getTiingoMetricsSnapshot();
    assert.equal(snap.quota.hourlyRequestsUsed, 5);
    assert.ok(snap.quota.alerts.some((a) => a.kind === "hourly_requests" && a.thresholdPct === 50));

    for (let i = 0; i < 3; i++) {
      tiingoMetricsRecordRequest({
        symbol: "AAPL",
        ok: true,
        statusBucket: "ok",
        latencyMs: 10,
        bytes: 1,
      });
    }
    snap = getTiingoMetricsSnapshot();
    assert.ok(snap.quota.alerts.some((a) => a.kind === "hourly_requests" && a.thresholdPct === 75));

    for (let i = 0; i < 2; i++) {
      tiingoMetricsRecordRequest({
        symbol: "AAPL",
        ok: true,
        statusBucket: "ok",
        latencyMs: 10,
        bytes: 1,
      });
    }
    snap = getTiingoMetricsSnapshot();
    assert.ok(snap.quota.alerts.some((a) => a.kind === "hourly_requests" && a.thresholdPct === 90));
    const hourly50 = snap.quota.alerts.filter(
      (a) => a.kind === "hourly_requests" && a.thresholdPct === 50,
    );
    assert.equal(hourly50.length, 1);
  });
});
