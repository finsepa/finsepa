/**
 *   npx tsx --test lib/notifications/notification-preferences-api.test.ts
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { parsePreferencesPatch, preferencesPatchDenial, preferencesResponse } from "./notification-preferences-api";
import type { NotificationPreferences } from "./notification-preferences-store";
import {
  buySignalsPinForPatch,
  effectiveBuySignals,
  isRatingAlertNotificationKind,
  ratingAlertHref,
  ratingAlertNotificationHref,
} from "./rating-alert-model";

const ALL_ON: NotificationPreferences = {
  earningsResultsEnabled: true,
  superinvestorActivityEnabled: true,
  slidesEnabled: true,
  reportsEnabled: true,
  marketHighLowEnabled: true,
  priceAlertsEnabled: true,
  ratingBuySignalsEnabled: true,
  ratingChangesEnabled: true,
  ratingOpportunitiesEnabled: true,
  ratingFundamentalsEnabled: true,
};
const PRO = { canUseActivityAlerts: true, canUseRatingAlerts: true };
const FREE = { canUseActivityAlerts: false, canUseRatingAlerts: false };

test("partial patch: only known boolean fields are kept", () => {
  assert.deepEqual(parsePreferencesPatch({ ratingOpportunitiesEnabled: false }), { ratingOpportunitiesEnabled: false });
  assert.deepEqual(
    parsePreferencesPatch({ ratingChangesEnabled: "false", ratingFundamentalsEnabled: true, bogus: false, user_id: "x" }),
    { ratingFundamentalsEnabled: true },
  );
  assert.deepEqual(parsePreferencesPatch(null), {});
  assert.deepEqual(parsePreferencesPatch("ratingChangesEnabled"), {});
});

test("Pro defaults: every Rating toggle on", () => {
  const out = preferencesResponse(ALL_ON, PRO);
  assert.equal(out.ratingBuySignalsEnabled, true);
  assert.equal(out.ratingChangesEnabled, true);
  assert.equal(out.ratingOpportunitiesEnabled, true);
  assert.equal(out.ratingFundamentalsEnabled, true);
  assert.equal(out.canUseRatingAlerts, true);
});

test("Free: Rating toggles always read off and cannot be changed (stored values ignored)", () => {
  const out = preferencesResponse(ALL_ON, FREE);
  assert.equal(out.ratingBuySignalsEnabled, false);
  assert.equal(out.ratingChangesEnabled, false);
  assert.equal(out.ratingOpportunitiesEnabled, false);
  assert.equal(out.ratingFundamentalsEnabled, false);
  assert.equal(out.canUseRatingAlerts, false);
  // Market stays free.
  assert.equal(out.marketHighLowEnabled, true);

  for (const field of [
    "ratingBuySignalsEnabled",
    "ratingChangesEnabled",
    "ratingOpportunitiesEnabled",
    "ratingFundamentalsEnabled",
  ] as const) {
    for (const value of [true, false]) {
      assert.equal(preferencesPatchDenial({ [field]: value }, FREE)?.code, "RATING_ALERTS_PRO_REQUIRED");
    }
  }
  // A mixed patch is refused whole, so a Free user's free toggle doesn't sneak a Rating value through.
  assert.equal(preferencesPatchDenial({ priceAlertsEnabled: false, ratingBuySignalsEnabled: true }, FREE)?.code, "RATING_ALERTS_PRO_REQUIRED");
  assert.equal(preferencesPatchDenial({ priceAlertsEnabled: false, ratingChangesEnabled: true }, FREE)?.code, "RATING_ALERTS_PRO_REQUIRED");
  assert.equal(preferencesPatchDenial({ priceAlertsEnabled: false }, FREE), null);
});

test("Pro: each Rating toggle changes independently", () => {
  assert.equal(preferencesPatchDenial({ ratingBuySignalsEnabled: false }, PRO), null);
  assert.equal(preferencesPatchDenial({ ratingChangesEnabled: false }, PRO), null);
  const out = preferencesResponse({ ...ALL_ON, ratingBuySignalsEnabled: false, ratingOpportunitiesEnabled: false }, PRO);
  assert.deepEqual(
    [out.ratingBuySignalsEnabled, out.ratingChangesEnabled, out.ratingOpportunitiesEnabled, out.ratingFundamentalsEnabled],
    [false, true, false, true],
  );
});

test("Buy & Strong Buy inheritance: unset inherits prior Rating changes opt-out, pins on Rating changes patch", () => {
  assert.equal(effectiveBuySignals(null, undefined), true);
  assert.equal(effectiveBuySignals(null, true), true);
  assert.equal(effectiveBuySignals(null, false), false);
  assert.equal(effectiveBuySignals(true, false), true);
  assert.equal(effectiveBuySignals(false, true), false);

  // Turning Rating changes off while Buy & Strong Buy is unset pins Buy & Strong Buy to true (its pre-patch value).
  assert.equal(buySignalsPinForPatch(null, { ratingChangesEnabled: false }), true);
  assert.equal(buySignalsPinForPatch({ buySignals: null, ratingChanges: true }, { ratingChangesEnabled: false }), true);
  // Turning Rating changes back on while Buy & Strong Buy is unset pins Buy & Strong Buy to false (its inherited opt-out).
  assert.equal(buySignalsPinForPatch({ buySignals: null, ratingChanges: false }, { ratingChangesEnabled: true }), false);
  // Already explicit, or patching Buy & Strong Buy directly: no pin needed.
  assert.equal(buySignalsPinForPatch({ buySignals: true, ratingChanges: false }, { ratingChangesEnabled: true }), null);
  assert.equal(buySignalsPinForPatch({ buySignals: null, ratingChanges: false }, { ratingChangesEnabled: true, ratingBuySignalsEnabled: true }), null);
});

test("gate keys are independent: Activity gate does not unlock Rating", () => {
  const mixed = { canUseActivityAlerts: true, canUseRatingAlerts: false };
  assert.equal(preferencesPatchDenial({ ratingChangesEnabled: true }, mixed)?.code, "RATING_ALERTS_PRO_REQUIRED");
  assert.equal(preferencesPatchDenial({ earningsResultsEnabled: false }, mixed), null);
});

test("rating notification routing: Rating tab deep link, stored href only when it's an in-app stock page", () => {
  assert.equal(isRatingAlertNotificationKind("finsepa_rating"), true);
  assert.equal(isRatingAlertNotificationKind("price_alert"), false);
  assert.equal(ratingAlertHref("AAPL", "2026-12-22"), "/stock/AAPL?tab=rating&ratingDate=2026-12-22");
  assert.equal(ratingAlertHref("BRK.B", null), "/stock/BRK.B?tab=rating");
  assert.equal(ratingAlertHref("AAPL", "12/22/2026"), "/stock/AAPL?tab=rating");
  const stored = "/stock/AAPL?tab=rating&ratingDate=2026-12-22";
  assert.equal(ratingAlertNotificationHref({ ticker: "AAPL", href: stored }), stored);
  for (const href of ["https://evil.example/stock/AAPL?tab=rating", "//evil.example/x", "/account/plans", "", null, "  "]) {
    assert.equal(
      ratingAlertNotificationHref({ ticker: "AAPL", href, payload: { asOf: "2026-12-22" } }),
      "/stock/AAPL?tab=rating&ratingDate=2026-12-22",
      String(href),
    );
  }
  assert.equal(ratingAlertNotificationHref({ ticker: "AAPL", href: null, payload: { asOf: 20261222 } }), "/stock/AAPL?tab=rating");
});
