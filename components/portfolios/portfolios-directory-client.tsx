"use client";

import type { ReactNode } from "react";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ChevronRight, Grid01, LayoutList, Wallet } from "@/lib/icons";
import { format, parseISO } from "date-fns";

import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { CompanyLogo } from "@/components/screener/company-logo";
import { ChangePctParen } from "@/components/screener/change-pct";
import { UserAvatar } from "@/components/user/user-avatar";
import { displayLogoUrlForPortfolioSymbol } from "@/lib/portfolio/portfolio-asset-display-logo";
import {
  PortfoliosDirectorySkeleton,
  PortfoliosDirectoryTableSkeleton,
  PublicPortfolioCardSkeleton,
} from "@/components/portfolios/portfolios-directory-skeleton";
import { PortfolioOwnerName } from "@/components/portfolios/portfolio-owner-name";
import { PortfoliosDirectoryTable } from "@/components/portfolios/portfolios-directory-table";
import { fetchPublicPortfolioListingsCoalesced } from "@/lib/portfolio/client-request-coalesce";
import { PUBLIC_LISTINGS_CHANGED_EVENT } from "@/lib/portfolio/sync-public-listing-client";
import { SegmentedControl } from "@/components/design-system";
import { MOBILE_PANEL_CARD_CLASS } from "@/components/design-system/card-surface-styles";
import { topbarSquircleIconClass } from "@/components/design-system/topbar-control-classes";
import { cn } from "@/lib/utils";

type PortfoliosDirectoryView = "cards" | "list";

const usd = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

export type PublicListingRow = {
  id: string;
  name: string;
  metrics: Record<string, unknown>;
  /** False while card scalars are missing and no snapshot is available to recompute. */
  metricsReady?: boolean;
  updatedAt: string | null;
};

function metricNum(m: Record<string, unknown>, key: string): number | null {
  const v = m[key];
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function metricStr(m: Record<string, unknown>, key: string): string | null {
  const v = m[key];
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

function metricStringArray(m: Record<string, unknown>, key: string): string[] {
  const v = m[key];
  if (!Array.isArray(v)) return [];
  return v.filter((x): x is string => typeof x === "string").map((s) => s.trim()).filter(Boolean);
}

function fmtUsd(n: number | null): string {
  if (n == null) return "—";
  return usd.format(n);
}

function athReturnClass(n: number | null): string {
  if (n == null || !Number.isFinite(n)) return "text-fg";
  if (Math.abs(n) < 0.0005) return "text-fg";
  return n >= 0 ? "text-up" : "text-down";
}

function initialsFromOwnerName(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0]![0]! + parts[parts.length - 1]![0]!).toUpperCase();
  if (parts.length === 1 && parts[0]!.length >= 2) return parts[0]!.slice(0, 2).toUpperCase();
  return name.slice(0, 2).toUpperCase() || "?";
}

function StatCell({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-[4px]">
      <p className="text-xs font-medium leading-5 tracking-normal text-fg-muted">{label}</p>
      <div className="text-sm font-medium leading-5 tracking-normal text-fg">{children}</div>
    </div>
  );
}

/** Community directory card — layout aligned with Figma (avatar, portfolio title, owner, TWR, stats row). */
function PublicPortfolioBlock({ listing }: { listing: PublicListingRow }) {
  const m = listing.metrics;
  const value = metricNum(m, "valueUsd");
  const twr =
    metricNum(m, "timeWeightedReturnPct") ??
    metricNum(m, "returnsAthPct") ??
    metricNum(m, "totalProfitPct");
  const holdingCount = metricNum(m, "holdingCount");
  const ownerName = metricStr(m, "ownerDisplayName") ?? "Member";
  const ownerAvatar = metricStr(m, "ownerAvatarUrl");
  const topSyms = metricStringArray(m, "topSymbols").slice(0, 5);

  const updatedLabel =
    listing.updatedAt && !Number.isNaN(Date.parse(listing.updatedAt)) ?
      format(parseISO(listing.updatedAt), "MMM d, yyyy")
    : "—";

  return (
    <Link
      href={`/portfolios/${listing.id}`}
      className={cn(
        MOBILE_PANEL_CARD_CLASS,
        "group mb-5 block p-5 transition-colors hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-fg/15 focus-visible:ring-offset-2",
      )}
      aria-label={`View public portfolio ${listing.name} by ${ownerName}`}
    >
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <UserAvatar
            imageSrc={
              ownerAvatar && (ownerAvatar.startsWith("http") || ownerAvatar.startsWith("/")) ?
                ownerAvatar
              : null
            }
            initials={initialsFromOwnerName(ownerName)}
            size="portfolios"
          />
          <div className="flex min-w-0 flex-col gap-[4px]">
            <h2
              className="truncate text-xl font-semibold leading-7 tracking-normal text-fg"
              title={listing.name}
            >
              {listing.name}
            </h2>
            <PortfolioOwnerName
              name={ownerName}
              className="text-sm font-normal leading-6 tracking-normal text-fg-muted"
            />
          </div>
        </div>

        <div className="flex shrink-0 flex-col items-end gap-[4px] text-right">
          {twr == null || !Number.isFinite(twr) ? (
            <p className="text-base font-semibold leading-6 tabular-nums tracking-normal text-fg">—</p>
          ) : (
            <ChangePctParen
              value={twr}
              caretSize={14}
              className={cn(
                "text-base font-semibold leading-6 tracking-normal",
                athReturnClass(twr),
              )}
            />
          )}
          <p className="text-sm font-normal leading-6 tracking-normal text-fg-muted">
            Time-weighted return
          </p>
        </div>
      </div>

      <div className="mt-5 flex flex-col gap-4 md:flex-row md:items-center md:gap-4">
        <div className="min-w-0 flex-1 grid grid-cols-2 gap-x-6 gap-y-4 md:grid-cols-4">
          <StatCell label="Value">
            <span className="tabular-nums">{fmtUsd(value)}</span>
          </StatCell>
          <StatCell label="No. of Holdings">
            <span className="tabular-nums">
              {holdingCount != null ? `${Math.round(holdingCount)} assets` : "—"}
            </span>
          </StatCell>
          <StatCell label="Last updates">
            <span className="tabular-nums">{updatedLabel}</span>
          </StatCell>
          <div className="flex min-w-0 flex-col gap-[4px] md:col-span-1">
            <p className="text-xs font-medium leading-5 tracking-normal text-fg-muted">Top 5 Holdings</p>
            <div className="flex items-center">
              {topSyms.length === 0 ? (
                <span className="text-sm font-medium leading-5 tracking-normal text-fg-subtle">—</span>
              ) : (
                <div className="flex flex-row items-center">
                  {topSyms.map((sym, i) => (
                    <div
                      key={`${sym}-${i}`}
                      className="-ml-1 first:ml-0"
                      style={{ zIndex: topSyms.length - i }}
                    >
                      <div className="overflow-hidden rounded-full ring-2 ring-stroke-subtle">
                        <CompanyLogo
                          name={sym}
                          logoUrl={displayLogoUrlForPortfolioSymbol(sym)}
                          symbol={sym}
                          size="xs"
                        />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="flex shrink-0 justify-end md:justify-center">
          <div className={cn(topbarSquircleIconClass, "group-hover:bg-surface-muted")} aria-hidden>
            <ChevronRight className="h-4 w-4" strokeWidth={2} />
          </div>
        </div>
      </div>
    </Link>
  );
}

function PortfoliosViewToggle({
  view,
  onChange,
}: {
  view: PortfoliosDirectoryView;
  onChange: (view: PortfoliosDirectoryView) => void;
}) {
  return (
    <SegmentedControl
      aria-label="Portfolios directory view"
      value={view}
      onChange={onChange}
      options={[
        {
          value: "cards",
          "aria-label": "Card view",
          label: <Grid01 className="h-5 w-5" strokeWidth={1.75} aria-hidden />,
        },
        {
          value: "list",
          "aria-label": "List view",
          label: <LayoutList className="h-5 w-5" strokeWidth={1.75} aria-hidden />,
        },
      ]}
    />
  );
}

export function PortfoliosDirectoryClient() {
  const pathname = usePathname();
  const [view, setView] = useState<PortfoliosDirectoryView>("cards");
  const [listings, setListings] = useState<PublicListingRow[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    setLoading(true);
    try {
      const res = await fetchPublicPortfolioListingsCoalesced();
      if (!res.ok) {
        if (res.status === 401) {
          setListings([]);
          return;
        }
        throw new Error("Failed to load portfolios");
      }
      const data = (await res.json()) as { listings?: PublicListingRow[] };
      setListings(Array.isArray(data.listings) ? data.listings : []);
    } catch {
      setError("Could not load community portfolios.");
      setListings([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, pathname]);

  useEffect(() => {
    const onListingsChanged = () => void load();
    window.addEventListener(PUBLIC_LISTINGS_CHANGED_EVENT, onListingsChanged);
    const onVisible = () => {
      if (document.visibilityState === "visible") void load();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener(PUBLIC_LISTINGS_CHANGED_EVENT, onListingsChanged);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [load]);

  if (loading && listings === null) {
    return (
      <div className="flex min-w-0 flex-col">
        <div className="mb-6 flex min-w-0 items-center justify-between gap-4 sm:mb-8">
          <h1 className="text-2xl font-semibold tracking-tight text-fg">Portfolios</h1>
          <PortfoliosViewToggle view={view} onChange={setView} />
        </div>
        <PortfoliosDirectorySkeleton cards={5} variant={view === "list" ? "table" : "cards"} />
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex min-w-0 flex-col">
        <div className="mb-6 flex min-w-0 items-center justify-between gap-4 sm:mb-8">
          <h1 className="text-2xl font-semibold tracking-tight text-fg">Portfolios</h1>
          <PortfoliosViewToggle view={view} onChange={setView} />
        </div>
        <div className={cn(MOBILE_PANEL_CARD_CLASS, "px-6 py-12 text-center text-sm text-fg-muted")}>
          {error}
        </div>
      </div>
    );
  }

  if ((listings ?? []).length === 0) {
    return (
      <div className="flex min-w-0 flex-col">
        <div className="mb-6 flex min-w-0 items-center justify-between gap-4 sm:mb-8">
          <h1 className="text-2xl font-semibold tracking-tight text-fg">Portfolios</h1>
          <PortfoliosViewToggle view={view} onChange={setView} />
        </div>
        <Empty variant="card" className="min-h-[min(50vh,420px)] w-full">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <Wallet className="h-6 w-6" strokeWidth={1.75} aria-hidden />
          </EmptyMedia>
          <EmptyTitle>No public portfolios yet</EmptyTitle>
          <EmptyDescription className="max-w-md">
            When someone sets a portfolio to Public, it will appear here for everyone signed in. Open one of your
            portfolios from Home, edit it, choose Public, and save — your snapshot updates automatically.
          </EmptyDescription>
        </EmptyHeader>
        <Link
          href="/home"
          className="mt-8 text-sm font-medium text-accent transition-colors hover:text-accent-hover hover:underline"
        >
          Go to Home
        </Link>
      </Empty>
      </div>
    );
  }

  const rows = listings ?? [];
  const readyRows = rows.filter((row) => row.metricsReady !== false);
  const pendingRows = rows.filter((row) => row.metricsReady === false);

  return (
    <div className="flex min-w-0 flex-col">
      <div className="mb-6 flex min-w-0 items-center justify-between gap-4 sm:mb-8">
        <h1 className="text-2xl font-semibold tracking-tight text-fg">Portfolios</h1>
        <PortfoliosViewToggle view={view} onChange={setView} />
      </div>

      {view === "list" ? (
        <>
          {readyRows.length > 0 ? <PortfoliosDirectoryTable listings={readyRows} /> : null}
          {pendingRows.length > 0 ? <PortfoliosDirectoryTableSkeleton rows={pendingRows.length} /> : null}
        </>
      ) : (
        <div className="flex min-w-0 flex-col">
          {rows.map((row) =>
            row.metricsReady === false ? (
              <PublicPortfolioCardSkeleton key={row.id} />
            ) : (
              <PublicPortfolioBlock key={row.id} listing={row} />
            ),
          )}
        </div>
      )}
    </div>
  );
}
