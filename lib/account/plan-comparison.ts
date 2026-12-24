/**
 * Free vs Pro feature bullets for `/account/plans` (Linear-style, no duplication).
 * Free: Free-tier limits only. Pro: Pro-only upgrades.
 * Limits must stay aligned with {@link lib/account/plan-entitlements}.
 */

export type PlanCardFeature =
  | string
  | {
      readonly title: string;
      readonly description: string;
    };

export const FREE_PLAN_CARD_FEATURES: readonly PlanCardFeature[] = [
  "1 manual portfolio",
  "1 watchlist",
  "Up to 15 holdings",
];

/** Pro-only upgrades. */
export const PRO_PLAN_CARD_FEATURES: readonly PlanCardFeature[] = [
  "Unlimited portfolios",
  "Unlimited watchlists",
  "Unlimited holdings",
  "Brokerage connections",
  "Combined portfolios",
  "Public shareable portfolios",
  "Portfolio insights and dividends",
  {
    title: "Stock ratings",
    description: "See ratings for covered stocks and get watchlist alerts.",
  },
  "Activities alerts",
  "Transcripts, Slides and Reports",
  "Priority support",
];
