"use client";

import { StockRatingTab } from "@/components/stock/rating/stock-rating-tab";
import { StockDetailTabNav } from "@/components/stock/stock-detail-tab-nav";
import { ASSET_PAGE_SHELL_CLASS } from "@/components/design-system/card-surface-styles";
import type { RatingHarnessTier } from "@/lib/finsepa-rating/dev-harness";
import { cn } from "@/lib/utils";

export function RatingHarnessClient({
  ticker,
  name,
  tier,
  dark,
  focusDate,
}: {
  ticker: string;
  name: string;
  tier: RatingHarnessTier;
  dark: boolean;
  focusDate: string | null;
}) {
  const qs = (t: string) => `/dev/finsepa-rating?ticker=${t}&tier=${tier}${dark ? "&theme=dark" : ""}`;
  return (
    <div className={cn(dark && "dark", "min-h-screen bg-panel text-fg")}>
      <div className={cn(ASSET_PAGE_SHELL_CLASS, "mx-auto max-w-[1280px]")}>
        <div className="space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <span className="inline-flex size-10 items-center justify-center rounded-full bg-surface-muted text-[13px] font-semibold">
                {ticker.slice(0, 2)}
              </span>
              <div>
                <p className="text-[20px] font-semibold leading-7">{name}</p>
                <p className="text-[13px] leading-5 text-fg-muted">{ticker} · Local Rating harness</p>
              </div>
            </div>
            <span className="rounded-md bg-surface-muted px-2 py-1 text-[11px] font-medium text-fg-muted">
              Simulated plan: {tier === "pro" ? "Pro" : tier === "free" ? "Free" : "Signed out"}
            </span>
          </div>
          <StockDetailTabNav activeTab="rating" onTabChange={() => {}} sticky={false} embedded />
        </div>
        <StockRatingTab
          ticker={ticker}
          isActive
          endpoint={`/api/dev/finsepa-rating/${ticker}?tier=${tier}`}
          focusDate={focusDate}
          sampleHref={qs}
        />
      </div>
    </div>
  );
}
