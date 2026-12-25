"use client";

import { Suspense, useCallback, useEffect, useRef, useState } from "react";

import { PortfolioPageView } from "@/components/portfolio/portfolio-page-view";
import { PortfolioPageLoadingShell } from "@/components/portfolio/portfolio-page-loading";
import { PortfoliosBreadcrumbs } from "@/components/portfolios/portfolios-breadcrumbs";
import { PublicPortfolioViewProvider } from "@/components/portfolio/public-portfolio-view-provider";
import type { PortfolioHolding, PortfolioTransaction } from "@/components/portfolio/portfolio-types";
import type { PublicPortfolioListingSnapshot } from "@/lib/portfolio/public-listing-snapshot";
import { PUBLIC_LISTINGS_CHANGED_EVENT } from "@/lib/portfolio/sync-public-listing-client";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Wallet } from "@/lib/icons";

type ListingDetail = {
  id: string;
  name: string;
  snapshot: PublicPortfolioListingSnapshot | null;
  /** Ledger fingerprint + marks — unchanged refreshes keep the current tree. */
  renderKey: string;
};

/** Open viewers re-check the owner's live book this often while the tab is visible. */
const LIVE_REFRESH_MS = 60_000;
/** Polls in between are conditional (304 when the ledger is unchanged); marks re-quote this often. */
const FULL_REFRESH_MS = 5 * 60_000;

function listingRenderKey(data: { name?: string; version?: string; snapshot?: PublicPortfolioListingSnapshot | null }) {
  const marks = (data.snapshot?.holdings ?? [])
    .map((h) => `${h.symbol}:${h.shares}:${h.marketPrice}`)
    .join("|");
  return `${data.name ?? ""}#${data.version ?? data.snapshot?.transactions.length ?? 0}#${marks}`;
}

function PublicPortfolioPageInner({ listingId }: { listingId: string }) {
  const [listing, setListing] = useState<ListingDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const inFlightRef = useRef(false);
  const etagRef = useRef<string | null>(null);
  const lastFullAtRef = useRef(0);

  const load = useCallback(
    async (opts?: { silent?: boolean }) => {
      const silent = opts?.silent === true;
      if (silent && inFlightRef.current) return;
      inFlightRef.current = true;
      if (!silent) {
        setLoading(true);
        setError(null);
      }
      try {
        const conditional =
          silent && etagRef.current != null && Date.now() - lastFullAtRef.current < FULL_REFRESH_MS;
        const res = await fetch(`/api/portfolios/listings/${encodeURIComponent(listingId)}`, {
          credentials: "include",
          cache: "no-store",
          headers: conditional && etagRef.current ? { "If-None-Match": etagRef.current } : undefined,
        });
        if (res.status === 304) return;
        if (!res.ok) {
          // Revoked (unpublished / Private / deleted) applies to an already-open viewer too.
          if (res.status === 404) {
            setError("This portfolio is no longer public or does not exist.");
            setListing(null);
            etagRef.current = null;
            return;
          }
          // 503 = sharing could not be verified right now; nothing stale is served.
          throw new Error(res.status === 503 ? "unavailable" : "Failed to load");
        }
        etagRef.current = res.headers.get("etag");
        lastFullAtRef.current = Date.now();
        const data = (await res.json()) as {
          id?: string;
          name?: string;
          version?: string;
          snapshot?: PublicPortfolioListingSnapshot | null;
        };
        const next: ListingDetail = {
          id: data.id ?? listingId,
          name: typeof data.name === "string" ? data.name : "Portfolio",
          snapshot: data.snapshot ?? null,
          renderKey: listingRenderKey(data),
        };
        setError(null);
        setListing((prev) => (prev && prev.renderKey === next.renderKey ? prev : next));
      } catch (e) {
        // A failed background refresh keeps the last good book on screen.
        if (!silent) {
          setError(
            e instanceof Error && e.message === "unavailable" ?
              "This portfolio is temporarily unavailable. Try again shortly."
            : "Could not load this portfolio. Try again later.",
          );
          setListing(null);
        }
      } finally {
        inFlightRef.current = false;
        if (!silent) setLoading(false);
      }
    },
    [listingId],
  );

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === "visible") void load({ silent: true });
    };
    const id = window.setInterval(refresh, LIVE_REFRESH_MS);
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("focus", refresh);
    window.addEventListener(PUBLIC_LISTINGS_CHANGED_EVENT, refresh);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("focus", refresh);
      window.removeEventListener(PUBLIC_LISTINGS_CHANGED_EVENT, refresh);
    };
  }, [load]);

  if (loading) {
    return <PortfolioPageLoadingShell showPortfoliosBreadcrumb />;
  }

  if (error || !listing) {
    return (
      <div className="relative flex min-h-full min-w-0 flex-col bg-surface">
        <PortfoliosBreadcrumbs />
        <div className="flex min-h-full flex-1 flex-col px-4 py-8 sm:px-9">
        <Empty variant="card" className="min-h-[min(50vh,400px)]">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Wallet className="h-6 w-6" strokeWidth={1.75} aria-hidden />
            </EmptyMedia>
            <EmptyTitle>Portfolio unavailable</EmptyTitle>
            <EmptyDescription>{error ?? "Portfolio not found."}</EmptyDescription>
          </EmptyHeader>
        </Empty>
        </div>
      </div>
    );
  }

  if (!listing.snapshot) {
    return (
      <div className="relative flex min-h-full min-w-0 flex-col bg-surface">
        <PortfoliosBreadcrumbs currentLabel={listing.name} />
        <div className="flex min-h-full flex-1 flex-col px-4 py-8 sm:px-9">
        <Empty variant="card" className="min-h-[min(50vh,400px)]">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Wallet className="h-6 w-6" strokeWidth={1.75} aria-hidden />
            </EmptyMedia>
            <EmptyTitle>Snapshot not available</EmptyTitle>
            <EmptyDescription>
              This listing was published before detailed snapshots were supported. The owner can re-save the
              portfolio as Public to refresh the community view.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
        </div>
      </div>
    );
  }

  const holdings: PortfolioHolding[] = listing.snapshot.holdings;
  const transactions: PortfolioTransaction[] = listing.snapshot.transactions;
  const tabBasePath = `/portfolios/${listing.id}`;

  return (
    <PublicPortfolioViewProvider
      portfolioName={listing.name}
      holdings={holdings}
      transactions={transactions}
    >
      <PortfolioPageView
        portfolioName={listing.name}
        holdings={holdings}
        transactions={transactions}
        readOnly
        showPortfoliosBreadcrumb
        tabBasePath={tabBasePath}
        publicListingId={listing.id}
      />
    </PublicPortfolioViewProvider>
  );
}

export function PublicPortfolioPageClient({ listingId }: { listingId: string }) {
  return (
    <Suspense fallback={<PortfolioPageLoadingShell />}>
      <PublicPortfolioPageInner listingId={listingId} />
    </Suspense>
  );
}
