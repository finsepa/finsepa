import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { PortfolioHolding } from "../../components/portfolio/portfolio-types.ts";
import type { PublicListingHolding } from "./public-listing-live-source.ts";
import {
  loadPublicListingBooks,
  PublicListingSourceUnavailableError,
  publicListingEtag,
  quotePublicListingHoldings,
  requestMatchesEtag,
} from "./public-listing-live-source.server.ts";

function holding(id: string, symbol: string, shares: number, assetKind?: "crypto" | "etf"): PublicListingHolding {
  return {
    id,
    symbol,
    name: symbol,
    logoUrl: null,
    shares,
    avgPrice: 1,
    costBasis: shares,
    currentValue: shares,
    marketPrice: 1,
    ...(assetKind ? { assetKind } : {}),
  };
}

describe("quotePublicListingHoldings (offline, injected quotes)", () => {
  it("prices a same-ticker BTC ETF from the equity close and Bitcoin from the shared crypto path", async () => {
    const quotedSymbols: string[] = [];
    const equityCalls: string[] = [];
    const out = await quotePublicListingHoldings(
      [holding("h-coin", "BTC", 0.5, "crypto"), holding("h-etf", "BTC", 100, "etf"), holding("h-aapl", "AAPL", 2)],
      {
        quoteHoldings: async (hs: PortfolioHolding[]) => {
          quotedSymbols.push(...hs.map((h) => h.symbol));
          const px: Record<string, number> = { BTC: 95_000, AAPL: 250 };
          return hs.map((h) => ({ ...h, marketPrice: px[h.symbol]!, currentValue: h.shares * px[h.symbol]! }));
        },
        equityPerformance: async (sym) => {
          equityCalls.push(sym);
          return { price: 42.5, priceDate: "2026-12-24" };
        },
      },
    );
    assert.deepEqual(quotedSymbols, ["BTC", "AAPL"]);
    assert.deepEqual(equityCalls, ["BTC"]);
    const byId = Object.fromEntries(out.map((h) => [h.id, h]));
    assert.equal(byId["h-coin"]!.marketPrice, 95_000);
    assert.equal(byId["h-etf"]!.marketPrice, 42.5);
    assert.equal(byId["h-etf"]!.currentValue, 4250);
    assert.equal(byId["h-etf"]!.assetKind, "etf");
    assert.equal(byId["h-aapl"]!.currentValue, 500);
    assert.deepEqual(out.map((h) => h.id), ["h-coin", "h-etf", "h-aapl"]);
  });

  it("a missing equity close keeps the fill mark instead of falling back to the coin price", async () => {
    const out = await quotePublicListingHoldings([holding("h-etf", "BTC", 10, "etf")], {
      quoteHoldings: async () => {
        throw new Error("crypto path must not be used for the ETF");
      },
      equityPerformance: async () => null,
    });
    assert.equal(out[0]!.marketPrice, 1);
  });
});

type Result = { data: unknown; error: { message: string } | null };

/** Minimal chainable stand-in for the service-role client (`from().select().eq()/order()/in()`). */
function fakeAdmin(tables: Record<string, Result>) {
  return {
    from(table: string) {
      const res = tables[table] ?? { data: [], error: null };
      const chain = {
        select: () => chain,
        eq: () => chain,
        order: () => chain,
        in: () => chain,
        then: (ok: (r: Result) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve(res).then(ok, bad),
      };
      return chain;
    },
  } as never;
}

const LISTING_ROW = {
  id: "l1",
  user_id: "u1",
  portfolio_id: "p1",
  display_name: "Growth",
  metrics: { snapshot: { holdings: [], transactions: [] }, valueUsd: 123 },
  updated_at: "2026-12-24T00:00:00Z",
};

describe("loadPublicListingBooks — DB unavailable fails closed", () => {
  it("missing service-role key → unavailable error (route answers 503)", async () => {
    await assert.rejects(loadPublicListingBooks({ id: "l1" }, { admin: null }), PublicListingSourceUnavailableError);
  });

  it("listing read error → unavailable", async () => {
    const admin = fakeAdmin({ public_portfolio_listings: { data: null, error: { message: "down" } } });
    await assert.rejects(loadPublicListingBooks({}, { admin }), PublicListingSourceUnavailableError);
  });

  it("workspace read error → unavailable, never the stored snapshot", async () => {
    const admin = fakeAdmin({
      public_portfolio_listings: { data: [LISTING_ROW], error: null },
      portfolio_workspace: { data: null, error: { message: "timeout" } },
    });
    await assert.rejects(loadPublicListingBooks({ id: "l1" }, { admin }), PublicListingSourceUnavailableError);
  });

  it("owner workspace gone → revoked; Private → revoked", async () => {
    const gone = fakeAdmin({
      public_portfolio_listings: { data: [LISTING_ROW], error: null },
      portfolio_workspace: { data: [], error: null },
    });
    assert.equal((await loadPublicListingBooks({ id: "l1" }, { admin: gone }))[0]!.book.status, "revoked");
    const priv = fakeAdmin({
      public_portfolio_listings: { data: [LISTING_ROW], error: null },
      portfolio_workspace: {
        data: [{ user_id: "u1", state: { portfolios: [{ id: "p1", name: "G", privacy: "private" }] }, updated_at: null }],
        error: null,
      },
    });
    assert.deepEqual((await loadPublicListingBooks({ id: "l1" }, { admin: priv }))[0]!.book, {
      status: "revoked",
      reason: "private",
    });
  });

  it("unknown listing id → no rows (404)", async () => {
    const admin = fakeAdmin({ public_portfolio_listings: { data: [], error: null } });
    assert.deepEqual(await loadPublicListingBooks({ id: "nope" }, { admin }), []);
  });
});

describe("ETag / If-None-Match", () => {
  it("matches only the current version", () => {
    const etag = publicListingEtag("3-abc");
    const req = (v?: string) => new Request("http://x/", v ? { headers: { "If-None-Match": v } } : {});
    assert.equal(requestMatchesEtag(req(etag), etag), true);
    assert.equal(requestMatchesEtag(req(`W/"pl-old", ${etag}`), etag), true);
    assert.equal(requestMatchesEtag(req(publicListingEtag("3-abd")), etag), false);
    assert.equal(requestMatchesEtag(req(), etag), false);
  });
});
