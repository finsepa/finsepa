import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { PortfolioHolding } from "@/components/portfolio/portfolio-types";
import { getStockPerformance } from "@/lib/market/stock-performance";
import { applyLivePricesToHoldings } from "@/lib/portfolio/apply-live-prices-to-holdings";
import { quoteHoldingsToMarketServer } from "@/lib/portfolio/portfolio-live-quotes-server";
import {
  latestTransactionDate,
  PUBLIC_LISTING_ROW_SELECT,
  publicListingBookFromSources,
  publicListingUpdatedAt,
  type PublicListingBook,
  type PublicListingHolding,
  type PublicListingOwnerWorkspace,
  type PublicListingRow,
} from "@/lib/portfolio/public-listing-live-source";
import { publicListingCardMetricsFromBook } from "@/lib/portfolio/public-listing-metrics-server";
import { pickPublicHolding } from "@/lib/portfolio/public-listing-snapshot";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";

/** Thrown when current sharing cannot be verified — routes answer 503, never a stored copy. */
export class PublicListingSourceUnavailableError extends Error {
  constructor(reason: string) {
    super(`public listing source unavailable: ${reason}`);
  }
}

/**
 * Listing rows + owner workspaces via the service role. `public_portfolio_listings` SELECT is meant
 * to be owner-only (see migration 20261225090000), and `portfolio_workspace` RLS is owner-only,
 * so viewer reads must go through here. Missing key or any read error → unavailable (fail closed).
 */
export type PublicListingSourceDeps = { admin?: SupabaseClient | null };

function adminOrThrow(deps: PublicListingSourceDeps): SupabaseClient {
  const admin = deps.admin === undefined ? getSupabaseAdminClient() : deps.admin;
  if (!admin) throw new PublicListingSourceUnavailableError("service_role_missing");
  return admin;
}

export async function loadPublicListingRows(
  opts: { id?: string },
  deps: PublicListingSourceDeps = {},
): Promise<PublicListingRow[]> {
  const admin = adminOrThrow(deps);
  let q = admin.from("public_portfolio_listings").select(PUBLIC_LISTING_ROW_SELECT);
  q = opts.id ? q.eq("id", opts.id) : q.order("updated_at", { ascending: false });
  const { data, error } = await q;
  if (error) {
    console.error("[public-listing rows]", error.message);
    throw new PublicListingSourceUnavailableError("listing_read_error");
  }
  return (data ?? []) as PublicListingRow[];
}

/**
 * Owner workspaces for the given listing owners. Only the listed portfolio ever leaves the server —
 * {@link publicListingBookFromSources} picks it out of the blob.
 */
export async function loadListingOwnerWorkspaces(
  userIds: readonly string[],
  deps: PublicListingSourceDeps = {},
): Promise<Map<string, PublicListingOwnerWorkspace>> {
  const ids = [...new Set(userIds.filter(Boolean))];
  const out = new Map<string, PublicListingOwnerWorkspace>();
  if (!ids.length) return out;
  const admin = adminOrThrow(deps);
  const { data, error } = await admin
    .from("portfolio_workspace")
    .select("user_id, state, updated_at")
    .in("user_id", ids);
  if (error) {
    console.error("[public-listing workspaces]", error.message);
    throw new PublicListingSourceUnavailableError("workspace_read_error");
  }
  for (const row of data ?? []) {
    out.set(row.user_id as string, {
      state: row.state,
      updatedAt: typeof row.updated_at === "string" ? row.updated_at : null,
    });
  }
  return out;
}

/** Rows + verified books. Revoked rows are kept (caller decides 404 vs omit). */
export async function loadPublicListingBooks(
  opts: { id?: string },
  deps: PublicListingSourceDeps = {},
): Promise<Array<{ row: PublicListingRow; book: PublicListingBook }>> {
  const rows = await loadPublicListingRows(opts, deps);
  if (!rows.length) return [];
  const workspaces = await loadListingOwnerWorkspaces(
    rows.map((r) => r.user_id),
    deps,
  );
  return rows.map((row) => ({ row, book: publicListingBookFromSources(row, workspaces) }));
}

/** Weak ETag of the ledger/name fingerprint (live marks excluded). */
export function publicListingEtag(version: string): string {
  return `W/"pl-${version}"`;
}

export function requestMatchesEtag(request: Request, etag: string): boolean {
  const inm = request.headers.get("if-none-match");
  if (!inm) return false;
  return inm.split(",").some((t) => t.trim() === etag || t.trim() === "*");
}

/**
 * Marks holdings to market like the owner. Same-ticker ETFs of a crypto (`assetKind: "etf"`) are
 * priced from the equity close, never the coin.
 */
export async function quotePublicListingHoldings(
  holdings: PublicListingHolding[],
  deps: {
    quoteHoldings?: (h: PortfolioHolding[]) => Promise<PortfolioHolding[]>;
    equityPerformance?: (sym: string) => Promise<{ price?: number | null; priceDate?: string | null } | null>;
  } = {},
): Promise<PublicListingHolding[]> {
  if (!holdings.length) return holdings;
  const quoteHoldings = deps.quoteHoldings ?? quoteHoldingsToMarketServer;
  const equityPerformance = deps.equityPerformance ?? getStockPerformance;
  const etf = holdings.filter((h) => h.assetKind === "etf");
  const rest = holdings.filter((h) => h.assetKind !== "etf");
  const [quotedRest, etfPrices] = await Promise.all([
    rest.length ? quoteHoldings(rest) : Promise.resolve(rest),
    Promise.all(
      [...new Set(etf.map((h) => h.symbol.trim().toUpperCase()))].map(async (sym) => {
        try {
          const perf = await equityPerformance(sym);
          const px = perf?.price;
          return [sym, typeof px === "number" && Number.isFinite(px) && px > 0 ? px : null] as const;
        } catch {
          return [sym, null] as const;
        }
      }),
    ),
  ]);
  const quotedEtf = applyLivePricesToHoldings(etf, Object.fromEntries(etfPrices));
  const byId = new Map<string, PublicListingHolding>(
    [...quotedRest, ...quotedEtf].map((h) => [h.id, h]),
  );
  return holdings.map((h) => {
    const q = byId.get(h.id) ?? h;
    return pickPublicHolding(q, h.assetKind);
  });
}

/**
 * Served listing payload (directory row / detail). Built only from the verified live book plus the
 * owner display name/avatar; stored `metrics` (incl. any stored snapshot) are never passed through.
 */
export async function publicListingPayload(
  row: PublicListingRow,
  book: Extract<PublicListingBook, { status: "live" }>,
  opts: { includeSnapshotInMetrics: boolean },
) {
  const holdings = await quotePublicListingHoldings(book.holdings);
  const stored = row.metrics ?? {};
  const metrics = await publicListingCardMetricsFromBook(
    {
      ownerDisplayName: typeof stored.ownerDisplayName === "string" ? stored.ownerDisplayName : undefined,
      ownerAvatarUrl: typeof stored.ownerAvatarUrl === "string" ? stored.ownerAvatarUrl : undefined,
    },
    holdings,
    book.transactions,
    { cacheKey: `${row.id}:${book.version}`, includeSnapshot: opts.includeSnapshotInMetrics },
  );
  return {
    id: row.id,
    name: book.name,
    metrics,
    holdings,
    updatedAt: publicListingUpdatedAt(row.updated_at, book.sourceUpdatedAt),
    source: "live" as const,
    sourceUpdatedAt: book.sourceUpdatedAt,
    version: book.version,
    transactionsCount: book.transactions.length,
    latestTransactionDate: latestTransactionDate(book.transactions),
  };
}
