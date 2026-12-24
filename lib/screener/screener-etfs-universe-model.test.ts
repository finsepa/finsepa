import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  buildScreenerEtfUniverse,
  CURATED_US_ETFS_TOP100,
  etfsTabCoversUniverse,
  isSupportedUsEtfTicker,
  SCREENER_ETFS_TOP_N,
  type EtfUniverseCandidate,
} from "./screener-etfs-universe-model";
import { SCREENER_ETFS_PAGE_SIZE } from "./screener-markets-page-size";
import { POPULAR_US_ETFS } from "../search/popular-us-etfs";

function cand(ticker: string, marketCapUsd: number | null, extra: Partial<EtfUniverseCandidate> = {}): EtfUniverseCandidate {
  return {
    ticker,
    name: `${ticker} Fund`,
    marketCapUsd,
    refund1dP: 0.5,
    refund1mP: 1,
    refundYtdP: 2,
    adjustedClose: 100,
    ...extra,
  };
}

describe("ETF universe caps", () => {
  it("universe is 100 and web paginates it in 2 pages", () => {
    assert.equal(SCREENER_ETFS_TOP_N, 100);
    assert.equal(SCREENER_ETFS_PAGE_SIZE, 50);
    assert.equal(Math.ceil(SCREENER_ETFS_TOP_N / SCREENER_ETFS_PAGE_SIZE), 2);
  });
});

describe("CURATED_US_ETFS_TOP100", () => {
  it("has exactly 100 unique, supported tickers with names", () => {
    assert.equal(CURATED_US_ETFS_TOP100.length, 100);
    const set = new Set(CURATED_US_ETFS_TOP100.map((e) => e.ticker));
    assert.equal(set.size, 100);
    for (const e of CURATED_US_ETFS_TOP100) {
      assert.ok(isSupportedUsEtfTicker(e.ticker), e.ticker);
      assert.ok(e.name.trim().length > 0, e.ticker);
    }
  });

  it("keeps every legacy popular ETF (no regression vs the old 20-row list)", () => {
    const set = new Set(CURATED_US_ETFS_TOP100.map((e) => e.ticker));
    for (const e of POPULAR_US_ETFS) assert.ok(set.has(e.ticker.toUpperCase()), e.ticker);
  });
});

describe("isSupportedUsEtfTicker", () => {
  it("accepts plain US codes and rejects suffixed / crypto / junk", () => {
    for (const ok of ["SPY", "QQQM", "BRK.B", "spy"]) assert.ok(isSupportedUsEtfTicker(ok), ok);
    for (const bad of ["", "SPY.US", "BTC-USD", "CRYPTO:BTC", "1ABC", "TOOLONGX"]) {
      assert.equal(isSupportedUsEtfTicker(bad), false, bad);
    }
  });
});

describe("buildScreenerEtfUniverse", () => {
  it("orders provider rows by AUM desc (deterministic tiebreak) and keeps provider metrics", () => {
    const out = buildScreenerEtfUniverse(
      [cand("IVV", 5e11), cand("SPY", 6e11), cand("VOO", 6e11), cand("QQQ", 3e11)],
      [],
      10,
    );
    assert.deepEqual(
      out.map((r) => r.ticker),
      ["SPY", "VOO", "IVV", "QQQ"],
    );
    assert.equal(out[0]!.adjustedClose, 100);
    assert.equal(out[0]!.refund1dP, 0.5);
  });

  it("fills from curated without fabricating metrics, deduped and capped at N", () => {
    const provider = [cand("spy", 6e11), cand("SPY", 6e11), cand("ZZZZ", 1e9)];
    const out = buildScreenerEtfUniverse(provider, CURATED_US_ETFS_TOP100, 100);
    assert.equal(out.length, 100);
    assert.equal(new Set(out.map((r) => r.ticker)).size, 100);
    assert.deepEqual(
      out.slice(0, 2).map((r) => r.ticker),
      ["SPY", "ZZZZ"],
    );
    const curatedRow = out.find((r) => r.ticker === "VOO")!;
    assert.deepEqual(
      [curatedRow.refund1dP, curatedRow.refund1mP, curatedRow.refundYtdP, curatedRow.adjustedClose],
      [null, null, null, null],
    );
  });

  it("provider unavailable → curated top 100 in fixed order", () => {
    const out = buildScreenerEtfUniverse([], CURATED_US_ETFS_TOP100, 100);
    assert.deepEqual(
      out.map((r) => r.ticker),
      CURATED_US_ETFS_TOP100.map((e) => e.ticker),
    );
  });

  it("drops unsupported provider tickers and ranks missing AUM last", () => {
    const out = buildScreenerEtfUniverse([cand("BAD.US", 9e12), cand("AAA", null), cand("BBB", 1e9)], [], 10);
    assert.deepEqual(
      out.map((r) => r.ticker),
      ["BBB", "AAA"],
    );
  });

  it("is a pure function (same input → same output)", () => {
    const rows = [cand("B", 2), cand("A", 2), cand("C", 3)];
    assert.deepEqual(buildScreenerEtfUniverse(rows, [], 5), buildScreenerEtfUniverse([...rows].reverse(), [], 5));
  });
});

describe("etfsTabCoversUniverse", () => {
  const universe = CURATED_US_ETFS_TOP100.map((e) => e.ticker);

  it("rejects a legacy 20-row hub so it is rebuilt", () => {
    const legacy = universe.slice(0, 20);
    const data = {
      extraScreenerStocks: Object.fromEntries(legacy.map((t) => [t, { price: 1 }])),
      screenerStocksPage2Tickers: legacy,
    };
    assert.equal(etfsTabCoversUniverse(data, universe), false);
  });

  it("accepts a rebuilt hub even when some quotes are missing (no rebuild loop)", () => {
    const data = {
      extraScreenerStocks: { SPY: { price: 1 } },
      screenerStocksPage2Tickers: universe,
    };
    assert.equal(etfsTabCoversUniverse(data, universe), true);
  });

  it("rejects empty / null hubs", () => {
    assert.equal(etfsTabCoversUniverse(null, universe), false);
    assert.equal(etfsTabCoversUniverse({ extraScreenerStocks: {}, screenerStocksPage2Tickers: universe }, universe), false);
  });
});
