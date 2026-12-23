/** Finsepa Rating plan gate — evaluated on the server before any rating data is loaded. */

import { normalizeRatingTicker } from "@/lib/finsepa-rating/record";

/** Free plan sees full ratings for exactly these stocks. */
export const FREE_RATING_TICKERS = ["GOOGL", "META", "MSFT"] as const;

export type RatingAccess = "full" | "locked" | "not_covered" | "unauthorized";

export function isFreeRatingTicker(ticker: string): boolean {
  return (FREE_RATING_TICKERS as readonly string[]).includes(normalizeRatingTicker(ticker));
}

export function decideRatingAccess(args: {
  signedIn: boolean;
  isPro: boolean;
  ticker: string;
  covered: boolean;
}): RatingAccess {
  if (!args.signedIn) return "unauthorized";
  if (!args.covered) return "not_covered";
  if (args.isPro || isFreeRatingTicker(args.ticker)) return "full";
  return "locked";
}
