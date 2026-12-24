"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { CompanyLogo } from "@/components/screener/company-logo";
import { LogoSkeleton, TextSkeleton } from "@/components/markets/skeleton";
import {
  fetchTopRated,
  onTopRatedReset,
  peekTopRated,
  topRatedGeneration,
} from "@/lib/finsepa-rating/top-rated-client";
import type { TopRatedItem } from "@/lib/finsepa-rating/top-rated";
import { splitTopRatedRows } from "@/lib/finsepa-rating/top-rated-rows";
import { ratingZoneFor } from "@/lib/finsepa-rating/zones";
import { logoDevStockLogoUrl } from "@/lib/screener/company-logo-url";
import { cn } from "@/lib/utils";

const TITLE_CLASS = "mb-3 text-[14px] font-semibold leading-5 text-fg-muted";

const CAPSULE_CLASS =
  "inline-flex h-10 shrink-0 items-center gap-2 rounded-full border border-stroke bg-surface pl-1.5 pr-3.5 transition-colors";

function TopRatedCapsule({ item }: { item: TopRatedItem }) {
  const zone = ratingZoneFor(item.score);
  return (
    <Link
      href={`/stock/${encodeURIComponent(item.ticker)}`}
      prefetch={false}
      className={cn(CAPSULE_CLASS, "group hover:bg-surface-muted/60")}
      title={`${item.name} · Finsepa Rating ${item.score}${zone ? ` (${zone.label})` : ""}`}
      aria-label={`${item.ticker}, Finsepa Rating ${item.score}${zone ? `, ${zone.label}` : ""}`}
    >
      <CompanyLogo
        name={item.name || item.ticker}
        logoUrl={logoDevStockLogoUrl(item.ticker) ?? ""}
        symbol={item.ticker}
        size="28"
        className="rounded-full"
      />
      <span className="text-[14px] font-semibold leading-5 text-fg group-hover:underline group-hover:underline-offset-2">
        {item.ticker}
      </span>
      <span className="text-[14px] font-semibold leading-5 tabular-nums" style={{ color: zone?.color }}>
        {item.score}
      </span>
    </Link>
  );
}

function TopRatedSkeleton() {
  return (
    <div className="flex w-max flex-col gap-2" aria-hidden>
      {[0, 1].map((r) => (
        <div key={r} className="flex gap-2">
          {Array.from({ length: 6 }, (_, i) => (
            <div key={i} className={cn(CAPSULE_CLASS, "w-[7.5rem]")}>
              <LogoSkeleton sizeClass="h-7 w-7" />
              <TextSkeleton wClass="w-14" />
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

/**
 * Markets → Stocks "Top Ratings": up to 20 covered stocks by Finsepa Rating (Strong Buy first) from
 * `/api/stocks/top-rated`, which applies the plan gate (Free: sample tickers only). Hidden when
 * nothing qualifies, signed out or unavailable.
 */
export function TopRatedStocksStrip() {
  const [items, setItems] = useState<TopRatedItem[] | null>(() => peekTopRated()?.items ?? null);
  const [failed, setFailed] = useState(false);

  const [loadKey, setLoadKey] = useState(0);

  // Account change: drop what this view shows (another account's plan) and load again.
  useEffect(
    () =>
      onTopRatedReset(() => {
        setItems(null);
        setFailed(false);
        setLoadKey((k) => k + 1);
      }),
    [],
  );

  useEffect(() => {
    let cancelled = false;
    const gen = topRatedGeneration();
    void fetchTopRated().then((r) => {
      if (cancelled || r.kind === "superseded" || gen !== topRatedGeneration()) return;
      if (r.kind === "ok") setItems(r.data.items);
      else setFailed(true);
    });
    return () => {
      cancelled = true;
    };
  }, [loadKey]);

  if (failed || (items && items.length === 0)) return null;
  const [top, bottom] = items ? splitTopRatedRows(items) : [[], []];

  return (
    <section className="mb-5 min-w-0 max-md:mb-4" aria-label="Top Ratings">
      <h2 className={TITLE_CLASS}>Top Ratings</h2>
      <div className="-mr-4 pr-4 mobile-scroll-x md:mr-0 md:pr-0">
        {items ? (
          <div className="flex w-max flex-col gap-2">
            {[top, bottom].map((row, r) =>
              row.length ? (
                <div key={r} className="flex gap-2">
                  {row.map((item) => (
                    <TopRatedCapsule key={item.ticker} item={item} />
                  ))}
                </div>
              ) : null,
            )}
          </div>
        ) : (
          <TopRatedSkeleton />
        )}
      </div>
    </section>
  );
}
