/**
 * Community listing → owner's current ledger (pure; server loader in `public-listing-live-source.server.ts`).
 *
 * A listing row only says "this owner shared this portfolio". What viewers see is the owner's
 * live `portfolio_workspace` ledger for that portfolio, gated by its current privacy, so owner
 * create/edit/delete (web or iOS) shows up without republishing and Private/delete revokes at once.
 */

import type {
  PortfolioEntry,
  PortfolioHolding,
  PortfolioTransaction,
} from "@/components/portfolio/portfolio-types";
import { portfolioIsCombined, portfolioIsDemo } from "@/components/portfolio/portfolio-types";
import { ALL_CRYPTO_METAS, toSupportedCryptoTicker } from "@/lib/market/crypto-meta";
import { replayDisplayLedgerPerPortfolio } from "@/lib/portfolio/ledger/portfolio-ledger-multi";
import { migratePortfolioTransactionSequences } from "@/lib/portfolio/ledger/portfolio-ledger-migrate";
import { comparePortfolioTransactions } from "@/lib/portfolio/ledger/portfolio-ledger-order";
import { isPortfolioCryptoSymbol } from "@/lib/portfolio/portfolio-crypto-symbol";
import {
  parsePersistedPortfolioUnknown,
  type PersistedPortfolioState,
} from "@/lib/portfolio/portfolio-storage";
import { pickPublicHolding, pickPublicTransaction } from "@/lib/portfolio/public-listing-snapshot";

export type PublicListingRevokedReason = "portfolio_missing" | "private" | "demo";

export type PublicListingSourceResolution =
  | {
      status: "live";
      portfolio: PortfolioEntry;
      /** Owner ledger, newest date first (see {@link sortTransactionsNewestFirst}). */
      transactions: PortfolioTransaction[];
    }
  | { status: "revoked"; reason: PublicListingRevokedReason };

/** `crypto` / `etf` only where a bare ticker is ambiguous; omitted for plain equities. */
export type PublicListingAssetKind = "crypto" | "etf";

const CRYPTO_NAME_BY_SYMBOL = new Map(
  ALL_CRYPTO_METAS.map((m) => [m.symbol.toUpperCase(), m.name.trim().toLowerCase()]),
);

const FUND_NAME_RE = /\b(etf|etn|etp|trust|fund|ishares|proshares)\b/i;

function explicitAssetKind(row: unknown): "crypto" | "etf" | "stock" | null {
  if (!row || typeof row !== "object") return null;
  const o = row as Record<string, unknown>;
  const raw = [o.assetKind, o.assetClass].find((v) => typeof v === "string") as string | undefined;
  switch (raw?.trim().toLowerCase()) {
    case "crypto":
    case "cryptocurrency":
      return "crypto";
    case "etf":
    case "fund":
      return "etf";
    case "stock":
    case "equity":
    case "equities":
      return "stock";
    default:
      return null;
  }
}

/**
 * Crypto vs same-ticker exchange-traded product (e.g. Bitcoin `BTC` vs Grayscale Bitcoin Mini Trust
 * ETF `BTC`). Explicit `assetKind`/`assetClass` wins; otherwise a crypto-catalog ticker whose row name
 * reads as a fund (and is not the coin's own name) is the ETF.
 */
export function publicListingAssetKind(row: {
  symbol: string;
  name?: string | null;
}): PublicListingAssetKind | null {
  const explicit = explicitAssetKind(row);
  if (explicit === "crypto") return "crypto";
  if (explicit === "etf") return isPortfolioCryptoSymbol(row.symbol) ? "etf" : null;
  if (explicit === "stock") return null;
  if (!isPortfolioCryptoSymbol(row.symbol)) return null;
  const name = (row.name ?? "").trim();
  const base = toSupportedCryptoTicker(row.symbol);
  const coinName = base ? CRYPTO_NAME_BY_SYMBOL.get(base) : undefined;
  if (name && FUND_NAME_RE.test(name) && name.toLowerCase() !== coinName) return "etf";
  return "crypto";
}

/**
 * Newest date first; rows within one date stay in ledger order (sequence → id). Insight endpoints
 * and shipped iOS drop `sequence` and re-derive same-day order from array position, so reversing a
 * day would replay a same-day sell before its buy.
 */
export function sortTransactionsNewestFirst(
  transactions: readonly PortfolioTransaction[],
): PortfolioTransaction[] {
  return [...transactions].sort((a, b) =>
    a.date !== b.date ? b.date.localeCompare(a.date) : comparePortfolioTransactions(a, b),
  );
}

function ledgerWithSequences(rows: readonly PortfolioTransaction[]): PortfolioTransaction[] {
  return migratePortfolioTransactionSequences(rows).transactions;
}

/**
 * Same book the owner sees: standard → its ledger; combined → its existing standard sources
 * (owner's `displayTransactionsByPortfolioId`). Privacy is read from the owner's current entry.
 */
export function resolvePublicListingSource(
  state: PersistedPortfolioState,
  portfolioId: string,
): PublicListingSourceResolution {
  const portfolio = state.portfolios.find((p) => p.id === portfolioId);
  if (!portfolio) return { status: "revoked", reason: "portfolio_missing" };
  if (portfolioIsDemo(portfolio)) return { status: "revoked", reason: "demo" };
  if (portfolio.privacy !== "public") return { status: "revoked", reason: "private" };

  const sourceIds =
    portfolioIsCombined(portfolio) ?
      (portfolio.combinedFrom ?? []).filter((sid) =>
        state.portfolios.some((x) => x.id === sid && x.kind !== "combined"),
      )
    : [portfolio.id];

  const rows = sourceIds.flatMap((sid) =>
    ledgerWithSequences(state.transactionsByPortfolioId[sid] ?? []),
  );
  return { status: "live", portfolio, transactions: sortTransactionsNewestFirst(rows) };
}

export type PublicListingTransaction = PortfolioTransaction & { assetKind?: PublicListingAssetKind };
export type PublicListingHolding = PortfolioHolding & { assetKind?: PublicListingAssetKind };

/**
 * Viewer-safe ledger rows ({@link PUBLIC_TRANSACTION_KEYS} only). Owner portfolio ids become
 * listing-scoped ids (`<listingId>`, or `<listingId>~<n>` per combined source) so per-portfolio
 * replay still isolates sources.
 */
export function toPublicListingTransactions(
  transactions: readonly PortfolioTransaction[],
  listingId: string,
): PublicListingTransaction[] {
  const pidMap = new Map<string, string>();
  for (const t of transactions) {
    if (!pidMap.has(t.portfolioId)) {
      pidMap.set(t.portfolioId, pidMap.size === 0 ? listingId : `${listingId}~${pidMap.size}`);
    }
  }
  return transactions.map((t) =>
    pickPublicTransaction(
      t,
      pidMap.get(t.portfolioId)!,
      t.kind === "trade" || t.kind === "income" ? publicListingAssetKind(t) : null,
    ),
  );
}

/** Holdings replayed from the public ledger (owner's display replay), tagged with asset identity. */
export function publicListingHoldingsFromLedger(
  transactions: readonly PublicListingTransaction[],
): PublicListingHolding[] {
  const kindBySymbol = new Map<string, PublicListingAssetKind>();
  for (const t of transactions) {
    if (t.kind !== "trade" || !t.assetKind) continue;
    const sym = t.symbol.trim().toUpperCase();
    // Any fund-named fill marks the ticker as the ETF; otherwise crypto.
    if (kindBySymbol.get(sym) !== "etf") kindBySymbol.set(sym, t.assetKind);
  }
  return replayDisplayLedgerPerPortfolio(transactions).holdings.map((h) =>
    pickPublicHolding(h, kindBySymbol.get(h.symbol.trim().toUpperCase())),
  );
}

export type PublicListingRow = {
  id: string;
  user_id: string;
  portfolio_id: string;
  display_name: string;
  metrics: Record<string, unknown> | null;
  updated_at: string | null;
};

export const PUBLIC_LISTING_ROW_SELECT = "id, user_id, portfolio_id, display_name, metrics, updated_at";

export type PublicListingOwnerWorkspace = { state: unknown; updatedAt: string | null };

export type PublicListingBook =
  | {
      status: "live";
      name: string;
      /** Fill-priced; quote before serving. */
      holdings: PublicListingHolding[];
      /** Newest date first. */
      transactions: PublicListingTransaction[];
      sourceUpdatedAt: string | null;
      /** Fingerprint of everything served except live marks. */
      version: string;
    }
  /** Owner unpublished, deleted, set Private, or demo — 404 / omit. */
  | { status: "revoked"; reason: PublicListingRevokedReason }
  /** Current sharing could not be verified (no service key, read error, malformed workspace) — 503. */
  | { status: "unavailable"; reason: "source_unreadable" | "malformed_workspace" };

function rawSourceRevocation(
  rawState: unknown,
  portfolioId: string,
): PublicListingRevokedReason | "public" | "malformed" {
  let s = rawState;
  if (typeof s === "string") {
    try {
      s = JSON.parse(s);
    } catch {
      return "malformed";
    }
  }
  if (!s || typeof s !== "object") return "malformed";
  const list = (s as { portfolios?: unknown }).portfolios;
  if (!Array.isArray(list)) return "malformed";
  const entry = list.find(
    (p): p is Record<string, unknown> =>
      !!p && typeof p === "object" && (p as { id?: unknown }).id === portfolioId,
  );
  if (!entry) return "portfolio_missing";
  if (entry.isDemo === true || entry.kind === "demo") return "demo";
  if (entry.privacy !== "public") return "private";
  return "public";
}

/**
 * Unquoted book for one listing row — fail closed. Only the owner's current, parseable, Public
 * portfolio is served; the stored copy in `metrics.snapshot` is never a fallback.
 * `workspaces === null` = owner sources could not be read.
 */
export function publicListingBookFromSources(
  row: PublicListingRow,
  workspaces: ReadonlyMap<string, PublicListingOwnerWorkspace> | null,
): PublicListingBook {
  if (!workspaces) return { status: "unavailable", reason: "source_unreadable" };
  const ws = workspaces.get(row.user_id);
  if (!ws) return { status: "revoked", reason: "portfolio_missing" };

  // Gate on the raw entry first: the full parser rejects a workspace with zero portfolios or one
  // malformed row; a missing/Private entry must still read as revoked, not as an error.
  const raw = rawSourceRevocation(ws.state, row.portfolio_id);
  if (raw === "malformed") return { status: "unavailable", reason: "malformed_workspace" };
  if (raw !== "public") return { status: "revoked", reason: raw };

  const state = parsePersistedPortfolioUnknown(ws.state);
  if (!state) return { status: "unavailable", reason: "malformed_workspace" };
  const src = resolvePublicListingSource(state, row.portfolio_id);
  if (src.status === "revoked") return src;

  const transactions = toPublicListingTransactions(src.transactions, row.id);
  const holdings = publicListingHoldingsFromLedger(transactions);
  const name = src.portfolio.name || row.display_name;
  return {
    status: "live",
    name,
    holdings,
    transactions,
    sourceUpdatedAt: ws.updatedAt,
    version: publicListingVersion(name, transactions, holdings),
  };
}

export function latestTransactionDate(
  transactions: readonly PortfolioTransaction[],
): string | null {
  let max: string | null = null;
  for (const t of transactions) if (max == null || t.date > max) max = t.date;
  return max;
}

/** Later of listing row and owner workspace save — "last changed" for viewers. */
export function publicListingUpdatedAt(
  rowUpdatedAt: string | null,
  sourceUpdatedAt: string | null,
): string | null {
  if (!rowUpdatedAt) return sourceUpdatedAt;
  if (!sourceUpdatedAt) return rowUpdatedAt;
  return Date.parse(sourceUpdatedAt) > Date.parse(rowUpdatedAt) ? sourceUpdatedAt : rowUpdatedAt;
}

/**
 * Fingerprint of every served field except live marks: name, each allowlisted ledger field
 * (incl. names, logos, assetKind, sequence) and each fill-priced holding. Used as the ETag.
 */
export function publicListingVersion(
  name: string,
  transactions: readonly PublicListingTransaction[],
  holdings: readonly PublicListingHolding[],
): string {
  let h = 0x811c9dc5;
  const feed = (s: string) => {
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
  };
  feed(JSON.stringify(name));
  for (const t of transactions) feed(JSON.stringify(t, Object.keys(t).sort()));
  for (const x of holdings) feed(JSON.stringify(x, Object.keys(x).sort()));
  return `${transactions.length.toString(36)}-${(h >>> 0).toString(36)}`;
}
