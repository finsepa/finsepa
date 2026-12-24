/**
 *   npx tsx --test components/account/billing-plans-page.test.tsx
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { renderToStaticMarkup } from "react-dom/server";

import { FeatureList } from "@/components/account/billing-plans-page";
import { FREE_PLAN_CARD_FEATURES, PRO_PLAN_CARD_FEATURES } from "@/lib/account/plan-comparison";

test("Plans Free feature list renders no Rating or alerts mentions", () => {
  const html = renderToStaticMarkup(<FeatureList features={FREE_PLAN_CARD_FEATURES} />);
  assert.match(html, /1 manual portfolio/);
  assert.match(html, /1 watchlist/);
  assert.match(html, /Up to 15 holdings/);
  assert.doesNotMatch(html, /rating|alert/i);
});

test("Plans Pro feature list renders one Stock ratings row with secondary description", () => {
  const html = renderToStaticMarkup(<FeatureList features={PRO_PLAN_CARD_FEATURES} />);
  assert.match(html, />Stock ratings</);
  assert.match(html, />See ratings for covered stocks and get watchlist alerts\.</);
  assert.doesNotMatch(html, />Watchlist rating alerts</);
  assert.equal((html.match(/Stock ratings/g) ?? []).length, 1);
});
