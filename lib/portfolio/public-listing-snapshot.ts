import type { PortfolioHolding, PortfolioTransaction } from "@/components/portfolio/portfolio-types";

const MAX_SNAPSHOT_HOLDINGS = 150;
const MAX_SNAPSHOT_TRANSACTIONS = 4000;

export type PublicPortfolioListingSnapshot = {
  holdings: PortfolioHolding[];
  transactions: PortfolioTransaction[];
};

function isHoldingRow(v: unknown): v is PortfolioHolding {
  if (!v || typeof v !== "object") return false;
  const o = v as PortfolioHolding;
  return (
    typeof o.id === "string" &&
    typeof o.symbol === "string" &&
    typeof o.name === "string" &&
    typeof o.shares === "number" &&
    Number.isFinite(o.shares) &&
    typeof o.avgPrice === "number" &&
    Number.isFinite(o.avgPrice) &&
    typeof o.costBasis === "number" &&
    Number.isFinite(o.costBasis) &&
    typeof o.currentValue === "number" &&
    Number.isFinite(o.currentValue) &&
    typeof o.marketPrice === "number" &&
    Number.isFinite(o.marketPrice)
  );
}

function isTransactionRow(v: unknown): v is PortfolioTransaction {
  if (!v || typeof v !== "object") return false;
  const o = v as PortfolioTransaction;
  return (
    typeof o.id === "string" &&
    typeof o.portfolioId === "string" &&
    typeof o.kind === "string" &&
    typeof o.operation === "string" &&
    typeof o.symbol === "string" &&
    typeof o.name === "string" &&
    typeof o.date === "string" &&
    typeof o.shares === "number" &&
    Number.isFinite(o.shares) &&
    typeof o.price === "number" &&
    Number.isFinite(o.price) &&
    typeof o.fee === "number" &&
    Number.isFinite(o.fee) &&
    typeof o.sum === "number" &&
    Number.isFinite(o.sum)
  );
}

/**
 * Only fields a viewer may see. Everything else on a ledger row (notes, holdingId, createdAt,
 * source/provider, external* broker ids, import/sync stamps, currency) is never persisted or served.
 */
export const PUBLIC_TRANSACTION_KEYS = [
  "id",
  "kind",
  "operation",
  "symbol",
  "name",
  "logoUrl",
  "date",
  "shares",
  "price",
  "fee",
  "sum",
  "profitPct",
  "profitUsd",
  "sequence",
  "legacyAnomaly",
] as const;

export const PUBLIC_HOLDING_KEYS = [
  "id",
  "symbol",
  "name",
  "logoUrl",
  "shares",
  "avgPrice",
  "costBasis",
  "currentValue",
  "marketPrice",
] as const;

export type PublicAssetKind = "crypto" | "etf";

function pickPublicAssetKind(v: unknown): PublicAssetKind | undefined {
  return v === "crypto" || v === "etf" ? v : undefined;
}

/** Allowlisted copy of a ledger row; `portfolioId` is replaced by a listing-scoped id. */
export function pickPublicTransaction(
  t: PortfolioTransaction,
  portfolioId: string,
  assetKind?: unknown,
): PortfolioTransaction & { assetKind?: PublicAssetKind } {
  const out: Record<string, unknown> = {};
  for (const k of PUBLIC_TRANSACTION_KEYS) {
    if (t[k] !== undefined) out[k] = t[k];
  }
  if (typeof out.logoUrl !== "string") out.logoUrl = null;
  out.portfolioId = portfolioId;
  const kind = pickPublicAssetKind(assetKind);
  if (kind) out.assetKind = kind;
  return out as PortfolioTransaction & { assetKind?: PublicAssetKind };
}

export function pickPublicHolding(
  h: PortfolioHolding,
  assetKind?: unknown,
): PortfolioHolding & { assetKind?: PublicAssetKind } {
  const out: Record<string, unknown> = {};
  for (const k of PUBLIC_HOLDING_KEYS) {
    if (h[k] !== undefined) out[k] = h[k];
  }
  if (typeof out.logoUrl !== "string") out.logoUrl = null;
  const kind = pickPublicAssetKind(assetKind);
  if (kind) out.assetKind = kind;
  return out as PortfolioHolding & { assetKind?: PublicAssetKind };
}

/** Owner portfolio ids → `p0`, `p1`, … (combined sources stay distinct, ids never leave). */
function pseudonymizePortfolioIds(rows: PortfolioTransaction[]): PortfolioTransaction[] {
  const ids = new Map<string, string>();
  return rows.map((t) => {
    let pid = ids.get(t.portfolioId);
    if (!pid) {
      pid = `p${ids.size}`;
      ids.set(t.portfolioId, pid);
    }
    return pickPublicTransaction(t, pid, (t as { assetKind?: unknown }).assetKind);
  });
}

/** Over the cap, drop the oldest rows (not the newest); kept rows keep their relative order. */
export function capSnapshotTransactions<T extends { date: string }>(rows: T[]): T[] {
  if (rows.length <= MAX_SNAPSHOT_TRANSACTIONS) return rows;
  const keep = new Set(
    [...rows].sort((a, b) => b.date.localeCompare(a.date)).slice(0, MAX_SNAPSHOT_TRANSACTIONS),
  );
  return rows.filter((r) => keep.has(r));
}

export function buildPublicListingSnapshot(
  holdings: PortfolioHolding[],
  transactions: PortfolioTransaction[],
): PublicPortfolioListingSnapshot | undefined {
  if (holdings.length === 0 && transactions.length === 0) return undefined;
  return {
    holdings: holdings.slice(0, MAX_SNAPSHOT_HOLDINGS).map((h) => pickPublicHolding(h)),
    transactions: pseudonymizePortfolioIds(capSnapshotTransactions(transactions)),
  };
}

/** Persisted copy (`PUT /api/portfolios/listings`): allowlisted fields only. */
export function sanitizePublicListingSnapshot(input: unknown): PublicPortfolioListingSnapshot | undefined {
  if (!input || typeof input !== "object") return undefined;
  const o = input as { holdings?: unknown; transactions?: unknown };
  const holdings = Array.isArray(o.holdings) ?
      o.holdings
        .filter(isHoldingRow)
        .slice(0, MAX_SNAPSHOT_HOLDINGS)
        .map((h) => pickPublicHolding(h, (h as { assetKind?: unknown }).assetKind))
    : [];
  const transactions = Array.isArray(o.transactions) ?
      pseudonymizePortfolioIds(capSnapshotTransactions(o.transactions.filter(isTransactionRow)))
    : [];
  if (holdings.length === 0 && transactions.length === 0) return undefined;
  return { holdings, transactions };
}

export function parsePublicListingSnapshotFromMetrics(
  metrics: Record<string, unknown>,
): PublicPortfolioListingSnapshot | null {
  const snap = sanitizePublicListingSnapshot(metrics.snapshot);
  return snap ?? null;
}
