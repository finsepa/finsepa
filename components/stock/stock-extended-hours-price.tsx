"use client";

import { LiveDigitFlashText } from "@/components/chart/live-digit-flash-text";
import { isPositivePriceChange } from "@/lib/chart/reconcile-price-change";
import { PostMarketEarningsIcon } from "@/components/stock/post-market-earnings-icon";
import { PreMarketEarningsIcon } from "@/components/stock/pre-market-earnings-icon";
import type { StockExtendedHoursHeader } from "@/lib/market/stock-extended-hours-header-types";
import { ChangePctParen } from "@/components/screener/change-pct";
import { formatSignedUsdAmountGrouped2dp, formatUsdPrice } from "@/lib/market/key-stats-basic-format";
import { cn } from "@/lib/utils";

const EXTENDED_HOURS_TIMING_ICON_PX = 14;

type Props = {
  quote: StockExtendedHoursHeader | null;
  loading?: boolean;
  /** e.g. ticker — resets digit flash when navigating between symbols. */
  resetKey?: string;
};

const extendedHoursShellClass =
  "min-w-0 max-md:border-0 max-md:pl-0 sm:min-w-[9rem] sm:border-l sm:border-stroke sm:pl-6";

const extendedPriceClass =
  "text-[22px] font-semibold leading-8 tabular-nums text-fg sm:text-[24px] sm:leading-8";

export function StockExtendedHoursPrice({ quote, loading = false, resetKey }: Props) {
  if (!quote && !loading) return null;

  if (loading && !quote) {
    return (
      <div className={extendedHoursShellClass} aria-busy aria-label="Loading extended session price">
        <div className="space-y-1.5">
          <div className="flex items-baseline gap-2.5">
            <div className="h-7 w-[5.5rem] animate-pulse rounded-md bg-skeleton" />
            <div className="h-5 w-[6.5rem] animate-pulse rounded-md bg-skeleton" />
          </div>
          <div className="h-4 w-[8.5rem] animate-pulse rounded-md bg-skeleton" />
        </div>
      </div>
    );
  }

  if (!quote) return null;

  // No distinct pre/AH print (tip frozen at close / missing) → still show the column at 0.00.
  const hasLiveExtendedPrint =
    quote.hasLiveExtendedPrint ?? Math.abs(quote.extendedPrice - quote.closePrice) >= 0.0001;
  const displayPrice = hasLiveExtendedPrint ? quote.extendedPrice : quote.closePrice;
  const changeAbs = hasLiveExtendedPrint ? quote.extendedChangeAbs : 0;
  const changePct = hasLiveExtendedPrint ? quote.extendedChangePct : 0;
  const flat = !hasLiveExtendedPrint || Math.abs(changePct) < 0.00005;
  const isPositive = isPositivePriceChange(changeAbs, changePct);
  const changeClass = flat ? "text-fg-muted" : isPositive ? "text-up" : "text-down";
  const priceText = formatUsdPrice(displayPrice);

  return (
    <div className={extendedHoursShellClass}>
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <LiveDigitFlashText
          value={displayPrice}
          text={priceText}
          resetKey={resetKey}
          className={extendedPriceClass}
        />
        <ChangePctParen
          absText={formatSignedUsdAmountGrouped2dp(changeAbs)}
          value={changePct}
          className={cn("text-[15px] font-medium tabular-nums", changeClass)}
        />
      </div>
      <p className="mt-0.5 flex items-center gap-1.5 text-[13px] leading-5 text-fg-muted">
        {quote.session === "pre" ? (
          <PreMarketEarningsIcon size={EXTENDED_HOURS_TIMING_ICON_PX} />
        ) : (
          <PostMarketEarningsIcon size={EXTENDED_HOURS_TIMING_ICON_PX} />
        )}
        <span>{quote.extendedTimestampLabel}</span>
      </p>
    </div>
  );
}
