import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { PortfolioEntry, PortfolioTransaction } from "../../components/portfolio/portfolio-types.ts";
import type { PersistedPortfolioState } from "./portfolio-storage.ts";
import {
  latestTransactionDate,
  publicListingAssetKind,
  publicListingBookFromSources,
  publicListingHoldingsFromLedger,
  publicListingUpdatedAt,
  resolvePublicListingSource,
  sortTransactionsNewestFirst,
  toPublicListingTransactions,
  type PublicListingOwnerWorkspace,
  type PublicListingRow,
} from "./public-listing-live-source.ts";
import { computePublicPortfolioListingMetrics } from "./public-listing-metrics.ts";
import {
  capSnapshotTransactions,
  PUBLIC_HOLDING_KEYS,
  PUBLIC_TRANSACTION_KEYS,
  sanitizePublicListingSnapshot,
} from "./public-listing-snapshot.ts";
import {
  replayTradeTransactionsToHoldings,
  replayTradeTransactionsToHoldingsUpTo,
} from "./rebuild-holdings-from-trades.ts";

const OWNER = "owner-user";
const PID = "owner-portfolio-1";
const LISTING = "listing-1";

function tx(p: Partial<PortfolioTransaction> & Pick<PortfolioTransaction, "id" | "date">): PortfolioTransaction {
  const shares = p.shares ?? 0;
  const price = p.price ?? 0;
  const op = p.operation ?? "Buy";
  return {
    portfolioId: PID,
    kind: "trade",
    operation: op,
    symbol: "AAPL",
    name: "Apple Inc",
    logoUrl: null,
    shares,
    price,
    fee: 0,
    sum: op === "Sell" ? shares * price : -shares * price,
    profitPct: null,
    profitUsd: null,
    ...p,
  };
}

function cash(id: string, date: string, sum: number, portfolioId = PID): PortfolioTransaction {
  return tx({ id, date, kind: "cash", operation: "Cash In", symbol: "USD", name: "Cash", sum, portfolioId });
}

function state(
  txs: PortfolioTransaction[],
  portfolio: Partial<PortfolioEntry> = {},
  extra: { portfolios?: PortfolioEntry[]; txs?: Record<string, PortfolioTransaction[]> } = {},
): PersistedPortfolioState {
  const entry: PortfolioEntry = { id: PID, name: "Growth", privacy: "public", ...portfolio };
  return {
    v: 1,
    portfolios: [entry, ...(extra.portfolios ?? [])],
    selectedPortfolioId: PID,
    holdingsByPortfolioId: {},
    transactionsByPortfolioId: { [PID]: [...txs], ...(extra.txs ?? {}) },
  };
}

function ws(s: PersistedPortfolioState, updatedAt = "2026-12-25T04:45:08Z") {
  return new Map<string, PublicListingOwnerWorkspace>([[OWNER, { state: s, updatedAt }]]);
}

function row(metrics: Record<string, unknown> = {}): PublicListingRow {
  return {
    id: LISTING,
    user_id: OWNER,
    portfolio_id: PID,
    display_name: "Growth (published)",
    metrics,
    updated_at: "2026-12-24T04:44:20Z",
  };
}

const BASE: PortfolioTransaction[] = [
  cash("c1", "2026-01-02", 10_000),
  tx({ id: "t1", date: "2026-01-05", shares: 10, price: 100 }),
  tx({ id: "t2", date: "2026-03-10", shares: 5, price: 120 }),
];

/** Published snapshot frozen at BASE (what the listing row holds without republish). */
const STALE_METRICS = {
  snapshot: { holdings: replayTradeTransactionsToHoldings(BASE), transactions: BASE },
};

function liveBook(s: PersistedPortfolioState) {
  const b = publicListingBookFromSources(row(STALE_METRICS), ws(s));
  assert.equal(b.status, "live");
  if (b.status !== "live") throw new Error("not live");
  return b;
}

describe("public listing live source — owner sync without republish", () => {
  it("create: a transaction added after publish is visible", () => {
    const added = tx({ id: "t3", date: "2026-12-22", shares: 2, price: 250 });
    const b = liveBook(state([...BASE, added]));
    assert.equal(b.transactions.length, 4);
    assert.equal(b.transactions[0]!.id, "t3");
    assert.equal(latestTransactionDate(b.transactions), "2026-12-22");
    assert.equal(b.holdings.find((h) => h.symbol === "AAPL")?.shares, 17);
  });

  it("edit: changed shares/price on an existing row are reflected", () => {
    const edited = BASE.map((t) => (t.id === "t2" ? { ...t, shares: 1, price: 130, sum: -130 } : t));
    const before = liveBook(state(BASE));
    const after = liveBook(state(edited));
    assert.equal(after.holdings.find((h) => h.symbol === "AAPL")?.shares, 11);
    assert.notEqual(before.version, after.version);
  });

  it("delete: a removed row disappears", () => {
    const b = liveBook(state(BASE.filter((t) => t.id !== "t2")));
    assert.deepEqual(
      b.transactions.map((t) => t.id),
      ["t1", "c1"],
    );
    assert.equal(b.holdings.find((h) => h.symbol === "AAPL")?.shares, 10);
  });

  it("rename shows the owner's current portfolio name", () => {
    assert.equal(liveBook(state(BASE, { name: "Renamed" })).name, "Renamed");
  });

  it("version is stable when nothing changed (open viewer keeps its tree)", () => {
    assert.equal(liveBook(state(BASE)).version, liveBook(state(BASE)).version);
  });

  it("updatedAt reflects the later of listing row and owner save", () => {
    assert.equal(publicListingUpdatedAt("2026-12-24T04:44:20Z", "2026-12-25T04:45:08Z"), "2026-12-25T04:45:08Z");
    assert.equal(publicListingUpdatedAt("2026-12-24T04:44:20Z", null), "2026-12-24T04:44:20Z");
    assert.equal(liveBook(state(BASE)).sourceUpdatedAt, "2026-12-25T04:45:08Z");
  });
});

describe("public listing live source — privacy and revocation", () => {
  it("Private source revokes even though the listing row still exists", () => {
    const b = publicListingBookFromSources(row(STALE_METRICS), ws(state(BASE, { privacy: "private" })));
    assert.deepEqual(b, { status: "revoked", reason: "private" });
  });

  it("deleted source portfolio revokes", () => {
    const s = state(BASE);
    s.portfolios = [];
    assert.deepEqual(publicListingBookFromSources(row(STALE_METRICS), ws(s)), {
      status: "revoked",
      reason: "portfolio_missing",
    });
  });

  it("Private source with an unparseable ledger still revokes (no stale snapshot)", () => {
    const s = state(BASE, { privacy: "private" }) as unknown as Record<string, unknown>;
    (s.transactionsByPortfolioId as Record<string, unknown[]>)[PID]!.push({ broken: true });
    const b = publicListingBookFromSources(
      row(STALE_METRICS),
      new Map([[OWNER, { state: s, updatedAt: null }]]),
    );
    assert.deepEqual(b, { status: "revoked", reason: "private" });
  });

  it("owner with no workspace row revokes", () => {
    assert.equal(publicListingBookFromSources(row(STALE_METRICS), new Map()).status, "revoked");
  });

  it("demo portfolios are never shared", () => {
    const b = publicListingBookFromSources(row(STALE_METRICS), ws(state(BASE, { isDemo: true, kind: "demo" })));
    assert.equal(b.status, "revoked");
  });

  it("DB unavailable (no service key / read error) fails closed — never the stored snapshot", () => {
    assert.deepEqual(publicListingBookFromSources(row(STALE_METRICS), null), {
      status: "unavailable",
      reason: "source_unreadable",
    });
    assert.deepEqual(publicListingBookFromSources(row({}), null), {
      status: "unavailable",
      reason: "source_unreadable",
    });
  });

  it("malformed workspace for a still-public portfolio fails closed (503), not the stored copy", () => {
    const s = state(BASE) as unknown as Record<string, unknown>;
    (s.transactionsByPortfolioId as Record<string, unknown[]>)[PID]!.push({ broken: true });
    const b = publicListingBookFromSources(row(STALE_METRICS), new Map([[OWNER, { state: s, updatedAt: null }]]));
    assert.deepEqual(b, { status: "unavailable", reason: "malformed_workspace" });
    for (const bad of ["{not json", 42, null, { portfolios: "nope" }]) {
      assert.equal(
        publicListingBookFromSources(row(STALE_METRICS), new Map([[OWNER, { state: bad, updatedAt: null }]])).status,
        "unavailable",
      );
    }
  });

  it("viewer rows drop owner memos, brokerage ids and the owner portfolio id", () => {
    const priv = tx({
      id: "t9",
      date: "2026-04-01",
      shares: 1,
      price: 1,
      note: "my private memo",
      externalId: "snaptrade:activity:acct:1",
      externalAccountId: "acct-secret",
      externalAuthorizationId: "auth-secret",
      importedAt: "2026-04-01T00:00:00Z",
    });
    const b = liveBook(state([...BASE, priv]));
    const json = JSON.stringify(b);
    for (const secret of ["my private memo", "acct-secret", "auth-secret", "snaptrade:activity", PID, OWNER]) {
      assert.equal(json.includes(secret), false, `leaked ${secret}`);
    }
    assert.ok(b.transactions.every((t) => t.portfolioId === LISTING));
  });

  it("served rows and holdings carry only allowlisted keys", () => {
    const extra = {
      ...tx({ id: "t9", date: "2026-04-01", shares: 1, price: 1 }),
      holdingId: "h-secret",
      createdAt: "2026-04-01T00:00:00Z",
      source: "snaptrade",
      provider: "broker-x",
      currency: "USD",
      settlementDate: "2026-04-03",
      lastSyncedAt: "2026-04-02T00:00:00Z",
      brokerSecret: "zzz",
    } as unknown as PortfolioTransaction;
    const b = liveBook(state([...BASE, extra]));
    const txKeys = new Set([...PUBLIC_TRANSACTION_KEYS, "portfolioId", "assetKind"]);
    for (const t of b.transactions) {
      for (const k of Object.keys(t)) assert.ok(txKeys.has(k as never), `tx key ${k}`);
    }
    const hKeys = new Set([...PUBLIC_HOLDING_KEYS, "assetKind"]);
    for (const h of b.holdings) {
      for (const k of Object.keys(h)) assert.ok(hKeys.has(k as never), `holding key ${k}`);
    }
    assert.equal(JSON.stringify(b).includes("h-secret"), false);
  });

  it("other owner portfolios (names, ids, rows) never reach the viewer", () => {
    const P2 = "owner-secret-portfolio";
    const s = state(BASE, {}, {
      portfolios: [{ id: P2, name: "Secret Retirement", privacy: "private" }],
      txs: { [P2]: [cash("x1", "2026-01-02", 999_999, P2), tx({ id: "x2", date: "2026-02-02", symbol: "NVDA", portfolioId: P2, shares: 7, price: 1 })] },
    });
    const json = JSON.stringify(liveBook(s));
    for (const leak of [P2, "Secret Retirement", "x1", "x2", "NVDA", "999999"]) {
      assert.equal(json.includes(leak), false, `leaked ${leak}`);
    }
  });

  it("persisted snapshot is allowlisted and pseudonymizes portfolio ids", () => {
    const dirty = {
      holdings: [{ ...replayTradeTransactionsToHoldings(BASE)[0]!, brokerAccount: "acct-secret", assetKind: "etf" }],
      transactions: BASE.map((t) => ({ ...t, note: "memo", externalAccountId: "acct-secret", holdingId: "h1" })),
    };
    const snap = sanitizePublicListingSnapshot(dirty)!;
    const json = JSON.stringify(snap);
    for (const leak of ["memo", "acct-secret", PID, "holdingId"]) {
      assert.equal(json.includes(leak), false, `persisted ${leak}`);
    }
    assert.ok(snap.transactions.every((t) => t.portfolioId === "p0"));
    assert.equal((snap.holdings[0] as { assetKind?: string }).assetKind, "etf");
  });
});

describe("public listing version — catches every displayed change", () => {
  it("name-only change bumps the version", () => {
    assert.notEqual(liveBook(state(BASE)).version, liveBook(state(BASE, { name: "Renamed" })).version);
  });

  it("instrument name / logo change bumps the version", () => {
    const renamed = BASE.map((t) => (t.id === "t1" ? { ...t, name: "Apple Inc." } : t));
    const relogo = BASE.map((t) => (t.id === "t1" ? { ...t, logoUrl: "https://x/aapl.png" } : t));
    const v = liveBook(state(BASE)).version;
    assert.notEqual(v, liveBook(state(renamed)).version);
    assert.notEqual(v, liveBook(state(relogo)).version);
  });

  it("assetKind-only change bumps the version (BTC coin ↔ ETF)", () => {
    const coin = [cash("c1", "2026-01-02", 1e6), tx({ id: "b", date: "2026-02-01", symbol: "BTC", name: "Bitcoin", shares: 1, price: 50 })];
    const etf = coin.map((t) => (t.id === "b" ? ({ ...t, assetKind: "etf" } as PortfolioTransaction) : t));
    assert.notEqual(liveBook(state(coin)).version, liveBook(state(etf)).version);
  });

  it("same-day reorder and date edits bump the version", () => {
    const a = [cash("c1", "2026-01-02", 1e4), tx({ id: "x", date: "2026-06-01", shares: 1, price: 1, sequence: 1 }), tx({ id: "y", date: "2026-06-01", shares: 2, price: 1, sequence: 2 })];
    const reordered = a.map((t) => (t.id === "x" ? { ...t, sequence: 3 } : t));
    const redated = a.map((t) => (t.id === "x" ? { ...t, date: "2026-06-02" } : t));
    const v = liveBook(state(a)).version;
    assert.notEqual(v, liveBook(state(reordered)).version);
    assert.notEqual(v, liveBook(state(redated)).version);
  });
});

describe("public listing live source — complete, newest first, owner-equivalent", () => {
  it("returns the complete ledger past the old 4000-row snapshot cap", () => {
    const many: PortfolioTransaction[] = [cash("c0", "2010-01-01", 1e9)];
    for (let i = 0; i < 4500; i++) {
      const d = new Date(Date.UTC(2012, 0, 1) + i * 86_400_000).toISOString().slice(0, 10);
      many.push(tx({ id: `b${i}`, date: d, shares: 1, price: 10 }));
    }
    const b = liveBook(state(many));
    assert.equal(b.transactions.length, 4501);
    assert.equal(b.transactions[0]!.id, "b4499");
    assert.equal(b.holdings.find((h) => h.symbol === "AAPL")?.shares, 4500);
  });

  it("persisted snapshot cap keeps the newest rows, not the oldest", () => {
    const rows = Array.from({ length: 4010 }, (_, i) =>
      tx({ id: `s${i}`, date: new Date(Date.UTC(2014, 0, 1) + i * 86_400_000).toISOString().slice(0, 10), shares: 1, price: 1 }),
    );
    const kept = capSnapshotTransactions(rows);
    assert.equal(kept.length, 4000);
    assert.ok(kept.some((t) => t.id === "s4009"));
    assert.ok(!kept.some((t) => t.id === "s0"));
    assert.equal(sanitizePublicListingSnapshot({ holdings: [], transactions: rows })!.transactions.length, 4000);
  });

  it("orders newest date first and keeps same-day ledger order (buy before sell)", () => {
    const sameDay = [
      cash("c1", "2026-01-02", 5000),
      tx({ id: "z-buy", date: "2026-06-01", shares: 10, price: 50, sequence: 2 }),
      tx({ id: "a-sell", date: "2026-06-01", operation: "Sell", shares: 10, price: 55, sequence: 3 }),
      tx({ id: "t-old", date: "2026-02-01", shares: 1, price: 40, sequence: 1 }),
    ];
    const out = sortTransactionsNewestFirst(sameDay);
    assert.deepEqual(
      out.map((t) => t.id),
      ["z-buy", "a-sell", "t-old", "c1"],
    );
  });

  it("insight replays that drop `sequence` (value-history, analytics, shipped iOS) match the owner", () => {
    // Legacy rows without sequence: owner array order is the same-day truth.
    const owner = [
      cash("c1", "2026-01-02", 5000),
      tx({ id: "z-buy", date: "2026-06-01", shares: 10, price: 50 }),
      tx({ id: "a-sell", date: "2026-06-01", operation: "Sell", shares: 4, price: 55 }),
      tx({ id: "m-buy", date: "2026-07-01", symbol: "MSFT", name: "Microsoft", shares: 3, price: 400 }),
    ];
    const b = liveBook(state(owner));
    const stripped = b.transactions.map((t) => {
      const copy: PortfolioTransaction = { ...t };
      delete copy.sequence;
      return copy;
    });
    for (const asOf of ["2026-05-31", "2026-06-01", "2026-07-01", "2026-12-25"]) {
      assert.deepEqual(
        replayTradeTransactionsToHoldingsUpTo(stripped, asOf).map((h) => [h.symbol, h.shares, h.costBasis]),
        replayTradeTransactionsToHoldingsUpTo(owner, asOf).map((h) => [h.symbol, h.shares, h.costBasis]),
        asOf,
      );
    }
  });

  it("card metrics (value, profit, TWR, dividends cash) equal the owner's book", () => {
    const owner = [
      ...BASE,
      tx({ id: "d1", date: "2026-05-15", kind: "income", operation: "Dividend", shares: 15, price: 0.25, sum: 3.75 }),
      tx({ id: "s1", date: "2026-08-01", operation: "Sell", shares: 5, price: 90 }),
    ];
    const b = liveBook(state(owner));
    const ownerHoldings = replayTradeTransactionsToHoldings(owner);
    assert.deepEqual(
      computePublicPortfolioListingMetrics(b.holdings, b.transactions),
      computePublicPortfolioListingMetrics(ownerHoldings, owner),
    );
  });

  it("combined portfolio: sources merged, each source replayed in isolation", () => {
    const P2 = "owner-portfolio-2";
    const combined: PortfolioEntry = {
      id: "combo",
      name: "All",
      privacy: "public",
      kind: "combined",
      combinedFrom: [PID, P2],
    };
    const s = state(
      [cash("c1", "2026-01-02", 1000), tx({ id: "a1", date: "2026-01-05", shares: 2, price: 100 })],
      {},
      {
        portfolios: [{ id: P2, name: "Second", privacy: "private" }, combined],
        txs: {
          [P2]: [
            cash("c2", "2026-01-02", 1000, P2),
            tx({ id: "b1", date: "2026-01-06", shares: 3, price: 100, portfolioId: P2 }),
            tx({ id: "b2", date: "2026-02-01", operation: "Sell", shares: 3, price: 110, portfolioId: P2 }),
          ],
        },
      },
    );
    const b = publicListingBookFromSources({ ...row(), portfolio_id: "combo" }, ws(s));
    assert.equal(b.status, "live");
    if (b.status !== "live") return;
    assert.equal(b.transactions.length, 5);
    assert.equal(b.holdings.find((h) => h.symbol === "AAPL")?.shares, 2);
    assert.deepEqual([...new Set(b.transactions.map((t) => t.portfolioId))].sort(), [LISTING, `${LISTING}~1`]);
  });
});

describe("public listing asset identity — BTC crypto vs BTC ETF", () => {
  it("Bitcoin rows are crypto", () => {
    assert.equal(publicListingAssetKind({ symbol: "BTC", name: "Bitcoin" }), "crypto");
    assert.equal(publicListingAssetKind({ symbol: "BTC-USD", name: "Bitcoin" }), "crypto");
    assert.equal(publicListingAssetKind({ symbol: "BTC", name: "" }), "crypto");
  });

  it("same-ticker exchange-traded product is the ETF", () => {
    assert.equal(publicListingAssetKind({ symbol: "BTC", name: "Grayscale Bitcoin Mini Trust ETF" }), "etf");
  });

  it("explicit assetKind / assetClass wins", () => {
    assert.equal(publicListingAssetKind({ symbol: "BTC", name: "Bitcoin", assetKind: "etf" } as never), "etf");
    assert.equal(
      publicListingAssetKind({ symbol: "BTC", name: "Grayscale Bitcoin Mini Trust ETF", assetClass: "crypto" } as never),
      "crypto",
    );
  });

  it("plain equities and spot-bitcoin ETFs with their own tickers are untagged", () => {
    assert.equal(publicListingAssetKind({ symbol: "AAPL", name: "Apple Inc" }), null);
    assert.equal(publicListingAssetKind({ symbol: "IBIT", name: "iShares Bitcoin Trust ETF" }), null);
  });

  it("holdings and ledger rows carry assetKind for the viewer", () => {
    const owner = [
      cash("c1", "2026-01-02", 200_000),
      tx({ id: "coin", date: "2026-02-01", symbol: "BTC", name: "Bitcoin", shares: 0.5, price: 90_000 }),
      tx({ id: "aapl", date: "2026-02-02", shares: 1, price: 200 }),
    ];
    const b = liveBook(state(owner));
    assert.equal(b.holdings.find((h) => h.symbol === "BTC")?.assetKind, "crypto");
    assert.equal(b.holdings.find((h) => h.symbol === "AAPL")?.assetKind, undefined);
    assert.equal(b.transactions.find((t) => t.id === "coin")?.assetKind, "crypto");

    const etfTxs = toPublicListingTransactions(
      [tx({ id: "etf", date: "2026-02-01", symbol: "BTC", name: "Grayscale Bitcoin Mini Trust ETF", shares: 100, price: 40 })],
      LISTING,
    );
    assert.equal(publicListingHoldingsFromLedger(etfTxs)[0]?.assetKind, "etf");
  });
});

describe("resolvePublicListingSource", () => {
  it("reads the portfolio's current privacy, not the listing's", () => {
    assert.equal(resolvePublicListingSource(state(BASE), PID).status, "live");
    assert.equal(resolvePublicListingSource(state(BASE, { privacy: "private" }), PID).status, "revoked");
  });
});
