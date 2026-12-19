"use client";

import { useMemo } from "react";

import { usePortfolioWorkspace } from "@/components/portfolio/portfolio-workspace-context";
import type { PortfolioHolding } from "@/components/portfolio/portfolio-types";
import { cn } from "@/lib/utils";
import { portfolioPendingMarksForSession, type PortfolioPendingMarks } from "@/lib/portfolio/portfolio-live-marks";
import { portfolioEquityTipOverlayEnabled } from "@/lib/portfolio/portfolio-mark-policy";

const sessionLabelFmt = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

export function formatPortfolioSessionLabel(ymd: string): string {
  const t = Date.parse(`${ymd}T12:00:00Z`);
  return Number.isFinite(t) ? sessionLabelFmt.format(t) : ymd;
}

/** Positions in `holdings` still priced from an earlier session than the one expected now. */
export type PortfolioPendingMarksView = PortfolioPendingMarks & {
  /** Regular session in progress — the expected mark is a live print, not a close. */
  liveSession: boolean;
};

export function usePortfolioPendingMarks(holdings: readonly PortfolioHolding[]): PortfolioPendingMarksView {
  const { holdingMarks, expectedEquitySessionYmd } = usePortfolioWorkspace();
  return useMemo(() => {
    // Public view carries no marks / session; nothing is flagged there.
    if (!expectedEquitySessionYmd) return { expectedSessionYmd: "", symbols: [], asOfYmd: null, liveSession: false };
    return {
      ...portfolioPendingMarksForSession(holdings, holdingMarks, expectedEquitySessionYmd),
      liveSession: portfolioEquityTipOverlayEnabled(new Date()),
    };
  }, [holdings, holdingMarks, expectedEquitySessionYmd]);
}

function symbolsLabel(symbols: readonly string[]): string {
  if (symbols.length <= 2) return symbols.join(", ");
  return `${symbols.slice(0, 2).join(", ")} +${symbols.length - 2}`;
}

/** Muted "last known" note under a value — never shown when every mark is on the expected session. */
export function PortfolioPendingMarksNote({
  pending,
  className,
}: {
  pending: PortfolioPendingMarksView;
  className?: string;
}) {
  if (!pending.symbols.length) return null;
  const asOf = pending.asOfYmd
    ? `${formatPortfolioSessionLabel(pending.asOfYmd)} close`
    : "last known price";
  return (
    <p
      className={cn("text-xs font-normal leading-4 text-fg-muted", className)}
      data-portfolio-pending-marks={pending.symbols.join(",")}
    >
      {symbolsLabel(pending.symbols)} at {asOf} ·{" "}
      {pending.liveSession
        ? "live price pending"
        : `${formatPortfolioSessionLabel(pending.expectedSessionYmd)} close pending`}
    </p>
  );
}
