/**
 * Run: npx tsx --conditions=react-server --test lib/market/stock-extended-hours-listing.test.ts
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { resolveExtendedHoursListingMeta } from "@/lib/market/stock-extended-hours-listing";
import { isUsListedStockHeaderMeta } from "@/lib/market/stock-header-meta";

type Identity = { exchange: string | null; countryIso: string | null } | null;

function loader(map: Record<string, Identity | Error>) {
  const calls: string[] = [];
  const load = async (ticker: string): Promise<Identity> => {
    calls.push(ticker);
    const v = map[ticker];
    if (v instanceof Error) throw v;
    return v ?? null;
  };
  return { load, calls };
}

const NONE = { exchange: null, countryIso: null };

async function eligible(ticker: string, hints: { exchange: string | null; countryIso: string | null }, map: Record<string, Identity | Error>) {
  const { load, calls } = loader(map);
  const meta = await resolveExtendedHoursListingMeta(ticker, hints, load);
  return { meta, ok: meta != null && isUsListedStockHeaderMeta(meta), calls };
}

describe("extended-hours listing identity (cold iOS request without exchange/country)", () => {
  const identities: Record<string, Identity | Error> = {
    ADBE: { exchange: "NASDAQ", countryIso: "US" },
    SPGI: { exchange: "NYSE", countryIso: "US" },
    SPY: { exchange: "NYSE ARCA", countryIso: "US" },
    "VOD.LSE": { exchange: "LSE", countryIso: "GB" },
    "7203.TSE": { exchange: "TSE", countryIso: "JP" },
    "SAP.XETRA": { exchange: "XETRA", countryIso: "DE" },
    BROKEN: new Error("fundamentals timeout"),
  };

  it("bare request (no hints) resolves US listings from the server identity", async () => {
    for (const t of ["ADBE", "SPGI", "SPY"]) {
      const r = await eligible(t, NONE, identities);
      assert.equal(r.ok, true, t);
      assert.deepEqual(r.calls, [t]);
    }
  });

  it("empty-string hints (close-only request) are treated as missing", async () => {
    const r = await eligible("ADBE", { exchange: "", countryIso: "  " }, identities);
    assert.equal(r.ok, true);
    assert.deepEqual(r.calls, ["ADBE"]);
  });

  it("known non-US listings stay ineligible without hints", async () => {
    for (const t of ["VOD.LSE", "7203.TSE", "SAP.XETRA"]) {
      const r = await eligible(t, NONE, identities);
      assert.equal(r.ok, false, t);
    }
  });

  it("unknown instrument or identity failure is not assumed US", async () => {
    const unknown = await eligible("ZZZZ", NONE, identities);
    assert.equal(unknown.meta, null);
    assert.equal(unknown.ok, false);
    const broken = await eligible("BROKEN", NONE, identities);
    assert.equal(broken.meta, null);
    assert.equal(broken.ok, false);
  });

  it("explicit client hints win and skip the identity load", async () => {
    const us = await eligible("ADBE", { exchange: "NASDAQ", countryIso: "US" }, identities);
    assert.equal(us.ok, true);
    assert.deepEqual(us.calls, []);
    const nonUs = await eligible("ADBE", { exchange: "LSE", countryIso: "GB" }, identities);
    assert.equal(nonUs.ok, false);
    const countryOnly = await eligible("SPGI", { exchange: null, countryIso: "US" }, identities);
    assert.equal(countryOnly.ok, true);
    assert.deepEqual(countryOnly.calls, []);
  });
});
