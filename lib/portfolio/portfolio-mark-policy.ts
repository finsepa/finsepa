/**
 * Phase 2.5 — portfolio primary mark policy for US equities/ETFs.
 *
 * Regular session: latest valid shared tip (Tiingo) / realtime print.
 * Outside regular: latest applicable official regular close (never EH/overnight).
 * Crypto: continuous live path (handled by callers).
 *
 * Client-safe — no server-only imports.
 */

import { getUsEquityMarketSession } from "@/lib/market/us-equity-market-session";

export type PortfolioEquityMarkKind = "regular_live" | "official_close";

/** Primary portfolio valuation channel for the current US equity wall session. */
export function portfolioEquityMarkKind(now: Date = new Date()): PortfolioEquityMarkKind {
  return getUsEquityMarketSession(now) === "regular" ? "regular_live" : "official_close";
}

/** Tip overlay may update portfolio holdings only during regular session. */
export function portfolioEquityTipOverlayEnabled(now: Date = new Date()): boolean {
  return portfolioEquityMarkKind(now) === "regular_live";
}

/**
 * Resolve the USD mark to apply for a holding.
 * - regular_live: prefer live tip, else realtime, else official close
 * - official_close: prefer previousClose / official close; never use an EH print as primary
 */
export function resolvePortfolioEquityMarkUsd(args: {
  kind: PortfolioEquityMarkKind;
  livePrice?: number | null;
  previousClose?: number | null;
  officialClose?: number | null;
  lastKnownGood?: number | null;
}): number | null {
  const pos = (n: unknown): number | null =>
    typeof n === "number" && Number.isFinite(n) && n > 0 ? n : null;

  const live = pos(args.livePrice);
  const prev = pos(args.previousClose);
  const close = pos(args.officialClose) ?? prev;
  const lkg = pos(args.lastKnownGood);

  if (args.kind === "regular_live") {
    return live ?? close ?? lkg;
  }

  // Outside RTH: never paint EH as the portfolio mark.
  return close ?? lkg;
}
