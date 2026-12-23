"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ChevronLeft, Settings, X } from "@/lib/icons";

import { usePlanAccessOptional } from "@/components/account/plan-access-provider";
import { ProFeatureBadge } from "@/components/account/pro-feature-badge";
import { EarningsPreviewModal } from "@/components/earnings/earnings-preview-modal";
import {
  APP_PANEL_MODAL_EXIT_CLASS,
  AppPanelModalOverlay,
} from "@/components/ui/app-panel-modal-overlay";
import { AppPanelModalShell } from "@/components/ui/app-panel-modal-shell";
import { APP_MODAL_RULE_CLASS } from "@/components/ui/app-modal-shell";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import { NotificationsEmptyIllustration } from "@/components/portfolio-home/portfolio-empty-illustration";
import { EarningsNotificationCard } from "@/components/layout/earnings-notification-card";
import { SuperinvestorActivityNotificationCard } from "@/components/layout/superinvestor-activity-notification-card";
import { MarketAlertNotificationCard } from "@/components/layout/market-alert-notification-card";
import { RatingAlertNotificationCard } from "@/components/layout/rating-alert-notification-card";
import { isMarketAlertKind } from "@/lib/notifications/market-alerts-model";
import { isRatingAlertNotificationKind, ratingAlertHref } from "@/lib/notifications/rating-alert-model";
import { Spinner } from "@/components/ui/spinner";
import { PillSwitch } from "@/components/ui/pill-switch";
import {
  parseEarningsNotificationPayload,
  resolveNotificationTicker,
} from "@/lib/notifications/earnings-notification-model";
import {
  EARNINGS_REPORTS_KIND,
  EARNINGS_SLIDES_KIND,
} from "@/lib/notifications/earnings-docs-notify-model";
import { SUPERINVESTOR_ACTIVITY_KIND } from "@/lib/notifications/superinvestor-activity-model";
import type { NotificationItem, NotificationsClient } from "@/lib/notifications/use-notifications-client";
import { useNotificationPreferences } from "@/lib/notifications/use-notification-preferences";
import type { EarningsCalendarItem } from "@/lib/market/earnings-calendar-types";
import { PATH_ACCOUNT_PLANS } from "@/lib/auth/routes";
import { readScreenerCompanyIdentity } from "@/lib/screener/screener-company-identity-storage";
import { cn } from "@/lib/utils";

type PanelView = "list" | "settings";

const PANEL_TRANSITION_MS = 400;

const panelHeaderActionButtonClass =
  "inline-flex h-7 shrink-0 items-center justify-center rounded-full text-fg transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-fg/15 disabled:cursor-not-allowed disabled:opacity-40";

const NOTIFICATION_UNREAD_DOT_CLASS = "h-2 w-2 rounded-full bg-down";

const notificationDismissButtonClass =
  "inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-fg/15";

function notificationToEarningsPreviewItem(item: NotificationItem): EarningsCalendarItem {
  const payload = parseEarningsNotificationPayload(item.payload);
  const displayTicker = resolveNotificationTicker(item);
  const identity = readScreenerCompanyIdentity(displayTicker);
  const reportDate =
    payload?.reportDateYmd ?? (item.createdAt ? item.createdAt.slice(0, 10) : "");
  return {
    ticker: displayTicker,
    companyName: payload?.companyName ?? identity?.name ?? displayTicker,
    logoUrl: payload?.logoUrl ?? identity?.logoUrl ?? "",
    screenerRank: null,
    reportDate,
    timing: "unknown",
    timingLabel: "",
  };
}

function NotificationPillSwitch({
  pressed,
  onPressedChange,
  disabled,
  className,
  "aria-label": ariaLabel,
}: {
  pressed: boolean;
  onPressedChange: (next: boolean) => void;
  disabled?: boolean;
  className?: string;
  "aria-label": string;
}) {
  return (
    <PillSwitch
      pressed={pressed}
      onPressedChange={onPressedChange}
      disabled={disabled}
      className={className}
      aria-label={ariaLabel}
      stopPropagation
    />
  );
}

const settingsSectionTitleClass = "-mb-2 text-[12px] font-semibold uppercase leading-4 tracking-wide text-fg-muted";

function FreeAlertRow({
  title,
  description,
  pressed,
  onPressedChange,
  disabled,
}: {
  title: string;
  description: string;
  pressed: boolean;
  onPressedChange: (next: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-4 rounded-[12px] py-1">
      <div className="min-w-0">
        <p className="text-[14px] font-medium leading-5 text-fg">{title}</p>
        <p className="mt-0.5 text-[13px] leading-5 text-fg-muted">{description}</p>
      </div>
      <NotificationPillSwitch
        pressed={pressed}
        onPressedChange={onPressedChange}
        disabled={disabled}
        aria-label={`${title} notifications`}
      />
    </div>
  );
}

/** Same locked Pro treatment as the Activity rows: badge, row opens Plans, switch shown off. */
function ProAlertRow({
  title,
  description,
  lockedDescription,
  unlocked,
  pressed,
  onPressedChange,
  onUpgrade,
  disabled,
}: {
  title: string;
  description: string;
  lockedDescription: string;
  unlocked: boolean;
  pressed: boolean;
  onPressedChange: (next: boolean) => void;
  onUpgrade: () => void;
  disabled?: boolean;
}) {
  return (
    <div
      className={cn("flex items-center justify-between gap-4 rounded-[12px] py-1", !unlocked && "cursor-pointer")}
      onClick={!unlocked ? onUpgrade : undefined}
      onKeyDown={
        !unlocked
          ? (e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                onUpgrade();
              }
            }
          : undefined
      }
      role={!unlocked ? "button" : undefined}
      tabIndex={!unlocked ? 0 : undefined}
    >
      <div className="min-w-0">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <p className="text-[14px] font-medium leading-5 text-fg">{title}</p>
          {!unlocked ? <ProFeatureBadge /> : null}
        </div>
        <p className="mt-0.5 text-[13px] leading-5 text-fg-muted">{unlocked ? description : lockedDescription}</p>
      </div>
      <NotificationPillSwitch
        pressed={unlocked ? pressed : false}
        onPressedChange={(next) => {
          if (!unlocked) {
            onUpgrade();
            return;
          }
          onPressedChange(next);
        }}
        disabled={unlocked ? disabled : false}
        aria-label={unlocked ? `${title} notifications` : `${title} notifications (Pro)`}
      />
    </div>
  );
}

export function NotificationsPanelModal({
  open,
  onClose,
  client,
}: {
  open: boolean;
  onClose: () => void;
  client: NotificationsClient;
}) {
  const titleId = useId();
  const router = useRouter();
  const plan = usePlanAccessOptional();
  const canUseActivityAlerts = plan?.canUseActivityAlerts !== false;
  const canUseRatingAlerts = plan?.isPro === true;
  const [view, setView] = useState<PanelView>("list");
  const [previewItem, setPreviewItem] = useState<EarningsCalendarItem | null>(null);
  const [previewNotificationId, setPreviewNotificationId] = useState<string | null>(null);
  const [panelExiting, setPanelExiting] = useState(false);
  const transitionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const { items, loading, error, refresh, markRead, markAllRead, clearAll, removeNotification, unread } =
    client;
  const {
    earningsResultsEnabled,
    superinvestorActivityEnabled,
    slidesEnabled,
    reportsEnabled,
    marketHighLowEnabled,
    priceAlertsEnabled,
    ratingBuySignalsEnabled,
    ratingChangesEnabled,
    ratingOpportunitiesEnabled,
    ratingFundamentalsEnabled,
    loading: preferencesLoading,
    saving: preferencesSaving,
    setEarningsResults,
    setSuperinvestorActivity,
    setSlides,
    setReports,
    setMarketHighLow,
    setPriceAlerts,
    setRatingBuySignals,
    setRatingChanges,
    setRatingOpportunities,
    setRatingFundamentals,
    refresh: refreshPreferences,
  } = useNotificationPreferences({ enabled: open });

  const openUpgradePlans = useCallback(() => {
    onClose();
    router.push(PATH_ACCOUNT_PLANS);
  }, [onClose, router]);

  useEffect(() => {
    if (open) void refresh({ full: true });
  }, [open, refresh]);

  useEffect(() => {
    if (!open) setView("list");
  }, [open]);

  useEffect(() => {
    return () => {
      if (transitionTimerRef.current) clearTimeout(transitionTimerRef.current);
    };
  }, []);

  const overlayOpen = open || panelExiting || previewItem != null;
  const showPanel = open && (!previewItem || panelExiting);

  const closeEarningsPreview = useCallback(() => {
    if (previewNotificationId) void markRead(previewNotificationId);
    setPreviewItem(null);
    setPreviewNotificationId(null);
  }, [markRead, previewNotificationId]);

  const closeOverlay = useCallback(() => {
    if (previewItem) {
      closeEarningsPreview();
      return;
    }
    if (open) onClose();
  }, [closeEarningsPreview, open, onClose, previewItem]);

  const openEarningsPreview = useCallback(
    (item: NotificationItem) => {
      void markRead(item.id);
      setPreviewNotificationId(item.id);
      if (transitionTimerRef.current) clearTimeout(transitionTimerRef.current);

      setPanelExiting(true);
      setPreviewItem(notificationToEarningsPreviewItem(item));

      transitionTimerRef.current = setTimeout(() => {
        setPanelExiting(false);
        onClose();
        transitionTimerRef.current = null;
      }, PANEL_TRANSITION_MS);
    },
    [markRead, onClose],
  );

  const openNotification = useCallback(
    (item: NotificationItem) => {
      if (item.kind === SUPERINVESTOR_ACTIVITY_KIND) {
        void markRead(item.id);
        onClose();
        const href =
          typeof item.href === "string" && item.href.trim()
            ? item.href.trim()
            : `/superinvestors/${encodeURIComponent(item.ticker)}?tab=activity`;
        router.push(href);
        return;
      }
      if (isRatingAlertNotificationKind(item.kind)) {
        void markRead(item.id);
        onClose();
        const href =
          typeof item.href === "string" && item.href.trim()
            ? item.href.trim()
            : ratingAlertHref(item.ticker, typeof item.payload?.asOf === "string" ? item.payload.asOf : null);
        router.push(href);
        return;
      }
      if (isMarketAlertKind(item.kind)) {
        void markRead(item.id);
        onClose();
        const href =
          typeof item.href === "string" && item.href.trim()
            ? item.href.trim()
            : `/stock/${encodeURIComponent(item.ticker)}`;
        router.push(href);
        return;
      }
      if (
        item.kind === EARNINGS_SLIDES_KIND ||
        item.kind === EARNINGS_REPORTS_KIND ||
        item.payload?.docsKind === "slides" ||
        item.payload?.docsKind === "reports"
      ) {
        void markRead(item.id);
        onClose();
        const href =
          typeof item.href === "string" && item.href.trim()
            ? item.href.trim()
            : `/stock/${encodeURIComponent(item.ticker)}?tab=earnings`;
        router.push(href);
        return;
      }
      openEarningsPreview(item);
    },
    [markRead, onClose, openEarningsPreview, router],
  );

  useEffect(() => {
    if (view === "settings") void refreshPreferences();
  }, [view, refreshPreferences]);

  const hasUnread = unread > 0;
  const hasItems = items.length > 0;
  const inSettings = view === "settings";

  return (
    <AppPanelModalOverlay open={overlayOpen} onClose={closeOverlay} layout="layered">
      {showPanel ? (
        <div className="pointer-events-auto absolute inset-y-0 right-0 z-10 flex justify-end">
          <AppPanelModalShell
            titleId={titleId}
            title={inSettings ? "Notification settings" : "Notifications"}
            animateEnter={!panelExiting}
            className={panelExiting ? APP_PANEL_MODAL_EXIT_CLASS : undefined}
            headerLeading={
              inSettings ? (
                <button
                  type="button"
                  aria-label="Back to notifications"
                  onClick={() => setView("list")}
                  className={cn(panelHeaderActionButtonClass, "w-7")}
                >
                  <ChevronLeft className="h-4 w-4 shrink-0" strokeWidth={2} aria-hidden />
                </button>
              ) : null
            }
            onClose={onClose}
            headerActions={
              inSettings ? null : (
                <>
                  {hasItems ? (
                    <button
                      type="button"
                      onClick={() => void clearAll()}
                      className={cn(panelHeaderActionButtonClass, "px-2.5 text-[13px] font-medium")}
                    >
                      Clear all
                    </button>
                  ) : null}
                  <button
                    type="button"
                    aria-label="Notification settings"
                    onClick={() => setView("settings")}
                    className={cn(panelHeaderActionButtonClass, "w-7")}
                  >
                    <Settings className="h-4 w-4 shrink-0" strokeWidth={2} aria-hidden />
                  </button>
                </>
              )
            }
            bodyClassName={cn(
              "flex min-h-full flex-col",
              inSettings ? "px-5 pb-6 pt-6" : "p-2",
            )}
            headerClassName="gap-2"
            footer={
              !inSettings && hasUnread ? (
                <div className={`shrink-0 border-t px-2 py-3 ${APP_MODAL_RULE_CLASS}`}>
                  <button
                    type="button"
                    onClick={() => void markAllRead()}
                    className="text-[13px] font-medium text-accent hover:text-accent-hover"
                  >
                    Mark all as read
                  </button>
                </div>
              ) : null
            }
          >
            {inSettings ? (
              preferencesLoading ? (
                <div
                  className="flex min-h-0 flex-1 items-center justify-center py-12"
                  aria-busy="true"
                  aria-label="Loading notification settings"
                >
                  <Spinner className="size-6 text-fg-muted" />
                </div>
              ) : (
                <div className="flex min-h-0 flex-1 flex-col gap-5">
                  <p className={settingsSectionTitleClass}>Market</p>
                  <FreeAlertRow
                    title="High-Low prices"
                    description="All-time and 52-week high and low prices for companies you follow"
                    pressed={marketHighLowEnabled}
                    onPressedChange={(next) => void setMarketHighLow(next)}
                    disabled={preferencesSaving}
                  />
                  <FreeAlertRow
                    title="Price alerts"
                    description="Significant price changes for stocks you follow"
                    pressed={priceAlertsEnabled}
                    onPressedChange={(next) => void setPriceAlerts(next)}
                    disabled={preferencesSaving}
                  />

                  <p className={cn(settingsSectionTitleClass, "mt-3")}>Activity</p>
                  <div
                    className={cn(
                      "flex items-center justify-between gap-4 rounded-[12px] py-1",
                      !canUseActivityAlerts && "cursor-pointer",
                    )}
                    onClick={
                      !canUseActivityAlerts
                        ? () => {
                            openUpgradePlans();
                          }
                        : undefined
                    }
                    onKeyDown={
                      !canUseActivityAlerts
                        ? (e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              openUpgradePlans();
                            }
                          }
                        : undefined
                    }
                    role={!canUseActivityAlerts ? "button" : undefined}
                    tabIndex={!canUseActivityAlerts ? 0 : undefined}
                  >
                    <div className="min-w-0">
                      <div className="flex min-w-0 flex-wrap items-center gap-2">
                        <p className="text-[14px] font-medium leading-5 text-fg">Earning results</p>
                        {!canUseActivityAlerts ? (
                          <ProFeatureBadge />
                        ) : null}
                      </div>
                      <p className="mt-0.5 text-[13px] leading-5 text-fg-muted">
                        {canUseActivityAlerts
                          ? "Earnings result for companies you follow"
                          : "Earnings alerts for companies you follow — available on Pro"}
                      </p>
                    </div>
                    <NotificationPillSwitch
                      pressed={canUseActivityAlerts ? earningsResultsEnabled : false}
                      onPressedChange={(next) => {
                        if (!canUseActivityAlerts) {
                          openUpgradePlans();
                          return;
                        }
                        void setEarningsResults(next);
                      }}
                      disabled={canUseActivityAlerts ? preferencesSaving : false}
                      aria-label={
                        canUseActivityAlerts
                          ? "Earning results notifications"
                          : "Earning results notifications (Pro)"
                      }
                    />
                  </div>

                  <div
                    className={cn(
                      "flex items-center justify-between gap-4 rounded-[12px] py-1",
                      !canUseActivityAlerts && "cursor-pointer",
                    )}
                    onClick={
                      !canUseActivityAlerts
                        ? () => {
                            openUpgradePlans();
                          }
                        : undefined
                    }
                    onKeyDown={
                      !canUseActivityAlerts
                        ? (e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              openUpgradePlans();
                            }
                          }
                        : undefined
                    }
                    role={!canUseActivityAlerts ? "button" : undefined}
                    tabIndex={!canUseActivityAlerts ? 0 : undefined}
                  >
                    <div className="min-w-0">
                      <div className="flex min-w-0 flex-wrap items-center gap-2">
                        <p className="text-[14px] font-medium leading-5 text-fg">
                          Superinvestor activity
                        </p>
                        {!canUseActivityAlerts ? (
                          <ProFeatureBadge />
                        ) : null}
                      </div>
                      <p className="mt-0.5 text-[13px] leading-5 text-fg-muted">
                        {canUseActivityAlerts
                          ? "New 13F activity for managers you follow"
                          : "13F activity for managers you follow — available on Pro"}
                      </p>
                    </div>
                    <NotificationPillSwitch
                      pressed={canUseActivityAlerts ? superinvestorActivityEnabled : false}
                      onPressedChange={(next) => {
                        if (!canUseActivityAlerts) {
                          openUpgradePlans();
                          return;
                        }
                        void setSuperinvestorActivity(next);
                      }}
                      disabled={canUseActivityAlerts ? preferencesSaving : false}
                      aria-label={
                        canUseActivityAlerts
                          ? "Superinvestor activity notifications"
                          : "Superinvestor activity notifications (Pro)"
                      }
                    />
                  </div>

                  <div
                    className={cn(
                      "flex items-center justify-between gap-4 rounded-[12px] py-1",
                      !canUseActivityAlerts && "cursor-pointer",
                    )}
                    onClick={
                      !canUseActivityAlerts
                        ? () => {
                            openUpgradePlans();
                          }
                        : undefined
                    }
                    onKeyDown={
                      !canUseActivityAlerts
                        ? (e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              openUpgradePlans();
                            }
                          }
                        : undefined
                    }
                    role={!canUseActivityAlerts ? "button" : undefined}
                    tabIndex={!canUseActivityAlerts ? 0 : undefined}
                  >
                    <div className="min-w-0">
                      <div className="flex min-w-0 flex-wrap items-center gap-2">
                        <p className="text-[14px] font-medium leading-5 text-fg">Slides</p>
                        {!canUseActivityAlerts ? <ProFeatureBadge /> : null}
                      </div>
                      <p className="mt-0.5 text-[13px] leading-5 text-fg-muted">
                        {canUseActivityAlerts
                          ? "When earnings presentation decks are available"
                          : "Presentation decks for companies you follow — available on Pro"}
                      </p>
                    </div>
                    <NotificationPillSwitch
                      pressed={canUseActivityAlerts ? slidesEnabled : false}
                      onPressedChange={(next) => {
                        if (!canUseActivityAlerts) {
                          openUpgradePlans();
                          return;
                        }
                        void setSlides(next);
                      }}
                      disabled={canUseActivityAlerts ? preferencesSaving : false}
                      aria-label={
                        canUseActivityAlerts ? "Slides notifications" : "Slides notifications (Pro)"
                      }
                    />
                  </div>

                  <div
                    className={cn(
                      "flex items-center justify-between gap-4 rounded-[12px] py-1",
                      !canUseActivityAlerts && "cursor-pointer",
                    )}
                    onClick={
                      !canUseActivityAlerts
                        ? () => {
                            openUpgradePlans();
                          }
                        : undefined
                    }
                    onKeyDown={
                      !canUseActivityAlerts
                        ? (e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              openUpgradePlans();
                            }
                          }
                        : undefined
                    }
                    role={!canUseActivityAlerts ? "button" : undefined}
                    tabIndex={!canUseActivityAlerts ? 0 : undefined}
                  >
                    <div className="min-w-0">
                      <div className="flex min-w-0 flex-wrap items-center gap-2">
                        <p className="text-[14px] font-medium leading-5 text-fg">Reports</p>
                        {!canUseActivityAlerts ? <ProFeatureBadge /> : null}
                      </div>
                      <p className="mt-0.5 text-[13px] leading-5 text-fg-muted">
                        {canUseActivityAlerts
                          ? "When SEC 8-K or 10-Q/10-K filings are available"
                          : "SEC filings for companies you follow — available on Pro"}
                      </p>
                    </div>
                    <NotificationPillSwitch
                      pressed={canUseActivityAlerts ? reportsEnabled : false}
                      onPressedChange={(next) => {
                        if (!canUseActivityAlerts) {
                          openUpgradePlans();
                          return;
                        }
                        void setReports(next);
                      }}
                      disabled={canUseActivityAlerts ? preferencesSaving : false}
                      aria-label={
                        canUseActivityAlerts
                          ? "Reports notifications"
                          : "Reports notifications (Pro)"
                      }
                    />
                  </div>

                  <p className={cn(settingsSectionTitleClass, "mt-3")}>Rating</p>
                  <ProAlertRow
                    title="Buy & Strong Buy alerts"
                    description="When a company you follow is upgraded to Buy or Strong Buy"
                    lockedDescription="Buy and Strong Buy upgrades for companies you follow — available on Pro"
                    unlocked={canUseRatingAlerts}
                    pressed={ratingBuySignalsEnabled}
                    onPressedChange={(next) => void setRatingBuySignals(next)}
                    onUpgrade={openUpgradePlans}
                    disabled={preferencesSaving}
                  />
                  <ProAlertRow
                    title="Rating changes"
                    description="Other rating zone changes for companies you follow, including downgrades"
                    lockedDescription="Rating zone changes for companies you follow — available on Pro"
                    unlocked={canUseRatingAlerts}
                    pressed={ratingChangesEnabled}
                    onPressedChange={(next) => void setRatingChanges(next)}
                    onUpgrade={openUpgradePlans}
                    disabled={preferencesSaving}
                  />
                  <ProAlertRow
                    title="Opportunities"
                    description="When a company you follow becomes Exceptional or an Opportunity opens or ends"
                    lockedDescription="Opportunity signals for companies you follow — available on Pro"
                    unlocked={canUseRatingAlerts}
                    pressed={ratingOpportunitiesEnabled}
                    onPressedChange={(next) => void setRatingOpportunities(next)}
                    onUpgrade={openUpgradePlans}
                    disabled={preferencesSaving}
                  />
                  <ProAlertRow
                    title="Weaker fundamentals"
                    description="When a company you follow has a sharp decline in Business, Growth or Financial Health"
                    lockedDescription="Fundamentals alerts for companies you follow — available on Pro"
                    unlocked={canUseRatingAlerts}
                    pressed={ratingFundamentalsEnabled}
                    onPressedChange={(next) => void setRatingFundamentals(next)}
                    onUpgrade={openUpgradePlans}
                    disabled={preferencesSaving}
                  />
                </div>
              )
            ) : loading && items.length === 0 ? (
              <div
                className="flex min-h-0 flex-1 items-center justify-center py-12"
                aria-busy="true"
                aria-label="Loading notifications"
              >
                <Spinner className="size-6 text-fg-muted" />
              </div>
            ) : error && items.length === 0 ? (
              <p className="py-8 text-center text-[13px] text-fg-muted">{error}</p>
            ) : items.length === 0 ? (
              <Empty variant="plain" className="min-h-0 flex-1 justify-center py-12">
                <EmptyHeader>
                  <NotificationsEmptyIllustration className="mb-6" />
                  <EmptyTitle>No notifications yet</EmptyTitle>
                  <EmptyDescription className="max-w-[260px]">
                    Price moves, new highs and lows, rating changes, earnings, slides, SEC
                    reports, and followed superinvestors will appear here.
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              <ul className="flex min-h-0 flex-1 flex-col gap-1">
                {items.map((item) => (
                  <li key={item.id}>
                    <div className="group relative rounded-[12px] p-3 transition-colors hover:bg-surface-muted">
                      <button
                        type="button"
                        onClick={() => openNotification(item)}
                        className="w-full min-w-0 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-fg/15 focus-visible:ring-offset-2"
                      >
                        {item.kind === SUPERINVESTOR_ACTIVITY_KIND ? (
                          <SuperinvestorActivityNotificationCard item={item} />
                        ) : isRatingAlertNotificationKind(item.kind) ? (
                          <RatingAlertNotificationCard item={item} />
                        ) : isMarketAlertKind(item.kind) ? (
                          <MarketAlertNotificationCard item={item} />
                        ) : (
                          <EarningsNotificationCard item={item} />
                        )}
                      </button>
                      <div className="pointer-events-none absolute right-2 top-2 flex h-7 w-7 items-center justify-center">
                        {!item.readAt ? (
                          <span
                            className={cn(
                              NOTIFICATION_UNREAD_DOT_CLASS,
                              "transition-opacity group-hover:opacity-0 group-focus-within:opacity-0",
                            )}
                            aria-hidden
                          />
                        ) : null}
                      </div>
                      <button
                        type="button"
                        aria-label="Dismiss notification"
                        onClick={() => void removeNotification(item.id)}
                        className={cn(
                          notificationDismissButtonClass,
                          "absolute right-2 top-2 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100",
                        )}
                      >
                        <X className="h-4 w-4" strokeWidth={2} aria-hidden />
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </AppPanelModalShell>
        </div>
      ) : null}

      {previewItem ? (
        <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center overflow-y-auto p-4">
          <div className="pointer-events-auto my-auto w-full max-w-[min(960px,calc(100vw-2rem))] shrink-0">
            <EarningsPreviewModal
              item={previewItem}
              onClose={closeEarningsPreview}
              embedded
            />
          </div>
        </div>
      ) : null}
    </AppPanelModalOverlay>
  );
}
