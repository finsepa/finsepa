/**
 * Pure header presentation for US equities across market sessions.
 * Used by Phase 2.4.1 controlled-clock simulations (no DOM / no network).
 */

import { equityDailyChangeAbs, equityDailyChangePct } from "@/lib/market/live-quote-acceptance";
import type { StockExtendedHoursSession } from "@/lib/market/stock-extended-hours-header-types";
import { isLiveExtendedHoursPrint } from "@/lib/market/stock-extended-hours-pick";
import type { UsEquityMarketSession } from "@/lib/market/us-equity-market-session";

export type SessionHeaderPresentationInput = {
  wallSession: UsEquityMarketSession;
  /** Previous trading day's official close. */
  previousOfficialClose: number;
  /** Latest completed (or forming) official regular close. During RTH before close = null. */
  latestOfficialClose: number | null;
  /** Current regular-session live quote (RTH only). */
  regularLive: number | null;
  /** Extended-session quote when available. */
  extended: {
    price: number;
    timeSec: number;
    session: StockExtendedHoursSession;
  } | null;
  /** Unix seconds of the latest official regular close for EH validity. */
  officialCloseUnix: number;
};

export type SessionHeaderPresentation = {
  primaryPrice: number | null;
  primaryChangeAbs: number | null;
  primaryChangePct: number | null;
  primaryLoading: boolean;
  secondaryVisible: boolean;
  secondaryPrice: number | null;
  secondaryChangeAbs: number | null;
  secondaryChangePct: number | null;
  secondaryLabel: "Pre-market" | "After-hours" | "Overnight" | null;
  /** 1D chart should show completed RTH (not forming) outside regular. */
  chartShowsCompletedRegular: boolean;
};

function secondaryLabel(
  session: StockExtendedHoursSession,
): "Pre-market" | "After-hours" | "Overnight" {
  if (session === "pre") return "Pre-market";
  if (session === "overnight") return "Overnight";
  return "After-hours";
}

export function presentUsEquitySessionHeader(
  input: SessionHeaderPresentationInput,
): SessionHeaderPresentation {
  const {
    wallSession,
    previousOfficialClose,
    latestOfficialClose,
    regularLive,
    extended,
    officialCloseUnix,
  } = input;

  if (wallSession === "regular") {
    if (regularLive == null || !(regularLive > 0)) {
      return {
        primaryPrice: null,
        primaryChangeAbs: null,
        primaryChangePct: null,
        primaryLoading: true,
        secondaryVisible: false,
        secondaryPrice: null,
        secondaryChangeAbs: null,
        secondaryChangePct: null,
        secondaryLabel: null,
        chartShowsCompletedRegular: false,
      };
    }
    const prior = previousOfficialClose;
    return {
      primaryPrice: regularLive,
      primaryChangeAbs: equityDailyChangeAbs(regularLive, prior),
      primaryChangePct: equityDailyChangePct(regularLive, prior),
      primaryLoading: false,
      secondaryVisible: false,
      secondaryPrice: null,
      secondaryChangeAbs: null,
      secondaryChangePct: null,
      secondaryLabel: null,
      chartShowsCompletedRegular: false,
    };
  }

  const close = latestOfficialClose ?? previousOfficialClose;
  const primaryAbs = equityDailyChangeAbs(close, previousOfficialClose);
  const primaryPct = equityDailyChangePct(close, previousOfficialClose);

  let secondaryVisible = false;
  let secondaryPrice: number | null = null;
  let secondaryChangeAbs: number | null = null;
  let secondaryChangePct: number | null = null;
  let secondaryLabelOut: SessionHeaderPresentation["secondaryLabel"] = null;

  if (
    extended &&
    (wallSession === "pre" || wallSession === "post" || wallSession === "overnight") &&
    isLiveExtendedHoursPrint({
      session: extended.session,
      timeSec: extended.timeSec,
      calendarCloseTs: officialCloseUnix,
    })
  ) {
    secondaryVisible = true;
    secondaryPrice = extended.price;
    secondaryChangeAbs = equityDailyChangeAbs(extended.price, close);
    secondaryChangePct = equityDailyChangePct(extended.price, close);
    secondaryLabelOut = secondaryLabel(extended.session);
  }

  return {
    primaryPrice: close,
    primaryChangeAbs: primaryAbs,
    primaryChangePct: primaryPct,
    primaryLoading: false,
    secondaryVisible,
    secondaryPrice,
    secondaryChangeAbs,
    secondaryChangePct,
    secondaryLabel: secondaryLabelOut,
    chartShowsCompletedRegular: true,
  };
}
