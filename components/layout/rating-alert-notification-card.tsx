"use client";

import { CompanyLogo } from "@/components/screener/company-logo";
import { RATING_ZONES } from "@/lib/finsepa-rating/zones";
import { formatNotificationTimestamp, resolveNotificationTicker } from "@/lib/notifications/earnings-notification-model";
import type { NotificationItem } from "@/lib/notifications/use-notifications-client";
import { readScreenerCompanyIdentity } from "@/lib/screener/screener-company-identity-storage";
import { cn } from "@/lib/utils";

const tickerTextClass = "font-sans text-[14px] font-medium leading-[20px] tracking-normal text-fg";
const metaTextClass = "font-sans text-[14px] font-normal leading-[20px] tracking-normal text-fg-muted";

function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

/** Finsepa Rating alerts: zone changes, Opportunity / Exceptional and weaker fundamentals. */
export function RatingAlertNotificationCard({ item, className }: { item: NotificationItem; className?: string }) {
  const payload = item.payload ?? {};
  const ticker = str(payload.symbol) ?? resolveNotificationTicker(item);
  const identity = readScreenerCompanyIdentity(ticker);
  const companyName = str(payload.companyName) ?? identity?.name ?? ticker;
  const logoUrl = str(payload.logoUrl) ?? identity?.logoUrl ?? "";
  const headline = str(payload.headline) ?? item.title;
  const score = num(payload.score);
  const zone = RATING_ZONES.find((z) => z.id === payload.zone) ?? null;

  return (
    <div className={cn("min-w-0", className)}>
      <div className="flex items-start gap-2 pr-7">
        <CompanyLogo name={companyName} logoUrl={logoUrl} symbol={ticker} size="40" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-1">
            <span className={cn(tickerTextClass, "underline-offset-2 group-hover:underline")}>{ticker}</span>
            <span className={metaTextClass}>{headline}</span>
          </div>
          <p className={metaTextClass}>{formatNotificationTimestamp(item.createdAt)}</p>
        </div>
      </div>

      <div className="mt-3 ml-12 flex w-[calc(100%-3rem)] flex-col gap-0.5 rounded-[12px] bg-surface-muted px-4 py-2">
        <p className="font-sans text-[14px] font-semibold leading-[20px] text-fg">{companyName}</p>
        {score != null && zone ? (
          <p className="flex flex-wrap items-center gap-1.5 font-sans text-[14px] leading-[20px] text-fg">
            <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: zone.color }} aria-hidden />
            <span>Finsepa Rating {score}</span>
            <span className="text-fg-muted">· {zone.label}</span>
          </p>
        ) : null}
        {item.body ? <p className="font-sans text-[13px] leading-5 text-fg-muted">{item.body}</p> : null}
      </div>
    </div>
  );
}
