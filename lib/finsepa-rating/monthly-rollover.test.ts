/**
 * Month-end rollover planning and budgets: deadline-first order, archive rollover ahead of the
 * 35-day deadline, separate monthly allowance bounded by quota headroom, transient-gap retries.
 *   npx tsx --test lib/finsepa-rating/monthly-rollover.test.ts
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  PREVIEW_DAILY_CREDIT_CAP,
  PREVIEW_MONTHLY_DAILY_CREDIT_CAP,
  PREVIEW_MONTHLY_RUN_CREDIT_CAP,
  PREVIEW_RUN_CREDIT_CAP,
  emptyProviderManifest,
  gapBackoffMs,
  inGapBackoff,
  isMonthlyTarget,
  planPreviewTargets,
  previewRunBudgets,
  type RatingProviderEntry,
} from "./preview";
import { rolloverProgress } from "./rollover-progress";

const NOW = new Date("2027-01-01T15:00:00Z");
const entry = (lastMonth: string, origin: RatingProviderEntry["origin"]): RatingProviderEntry => ({
  generatedAt: "2026-12-01T00:00:00Z", through: lastMonth, lastMonth, reportCurrency: "USD", notes: [], origin, reports: 8, method: 2,
});

test("rollover plan: deadline first, index before extras, archive fallbacks prepared ahead, current archive untouched", () => {
  const manifest = emptyProviderManifest(NOW.toISOString());
  manifest.entries.XTRA = entry("2026-11-30", "extra");
  manifest.entries.IDX = entry("2026-11-30", "index");
  manifest.entries.OLD = entry("2026-10-30", "extra");
  manifest.entries.NEW = entry("2026-12-31", "extra");
  manifest.entries.FALL = entry("2026-11-30", "stale_fallback");
  const plan = planPreviewTargets({
    universe: [{ ticker: "ARCH", indexes: ["GSPC"] }],
    archive: new Set(["ARCH", "DONE", "FALL"]),
    manifest,
    requests: [],
    monthEnd: "2026-12-31",
    now: NOW,
    archiveLastMonth: { ARCH: "2026-11-30", DONE: "2026-12-31", FALL: "2026-11-30" },
  });
  assert.deepEqual(
    plan.map((p) => `${p.ticker}:${p.reason}`),
    ["OLD:new_month", "IDX:new_month", "ARCH:rollover", "FALL:new_month", "XTRA:new_month"],
  );
  assert.ok(plan.every(isMonthlyTarget));
  assert.equal(isMonthlyTarget({ ticker: "Q", origin: "request", reason: "missing" }), false);
});

test("without a newer month-end nothing is planned (no rollover churn mid-month)", () => {
  const manifest = emptyProviderManifest(NOW.toISOString());
  manifest.entries.A = entry("2026-11-30", "extra");
  const plan = planPreviewTargets({
    universe: [], archive: new Set(["ARCH"]), manifest, requests: [], monthEnd: "2026-11-30", now: NOW,
    archiveLastMonth: { ARCH: "2026-11-30" },
  });
  assert.deepEqual(plan, []);
});

test("budgets: monthly allowance separate from regular caps, both bounded by quota headroom", () => {
  assert.deepEqual(previewRunBudgets({ dayCredits: 0, monthlyCredits: 0, quotaLeft: 1e9 }), {
    regular: PREVIEW_RUN_CREDIT_CAP, monthly: PREVIEW_MONTHLY_RUN_CREDIT_CAP, total: PREVIEW_RUN_CREDIT_CAP + PREVIEW_MONTHLY_RUN_CREDIT_CAP,
  });
  const late = previewRunBudgets({ dayCredits: PREVIEW_DAILY_CREDIT_CAP, monthlyCredits: PREVIEW_MONTHLY_DAILY_CREDIT_CAP - 100, quotaLeft: 1e9 });
  assert.equal(late.regular, 0);
  assert.equal(late.monthly, 100);
  const tight = previewRunBudgets({ dayCredits: 0, monthlyCredits: 0, quotaLeft: 300 });
  assert.deepEqual(tight, { regular: 300, monthly: 300, total: 300 }, "quota left caps the run total");
  assert.deepEqual(previewRunBudgets({ dayCredits: 0, monthlyCredits: 0, quotaLeft: -5 }), { regular: 0, monthly: 0, total: 0 });
  assert.equal(previewRunBudgets({ dayCredits: 0, monthlyCredits: 0, quotaLeft: 1e9, maxCredits: 150 }).total, 150, "manual cap is a run total");
});

test("gap backoff: transient answers on existing records retry in hours; new listings and data gaps in days", () => {
  const H = 3_600_000;
  assert.equal(gapBackoffMs(1, "provider_fundamentals_empty", true), 2 * H);
  assert.equal(gapBackoffMs(3, "provider_prices_empty", true), 8 * H);
  assert.equal(gapBackoffMs(1, "provider_prices_empty", false), 24 * H, "new listing keeps daily backoff");
  assert.equal(gapBackoffMs(1, "insufficient_price_history", true), 24 * H);
  assert.equal(gapBackoffMs(30, "provider_fundamentals_empty", true), 7 * 24 * H);
  const gap = { error: "provider_fundamentals_empty", at: NOW.toISOString(), attempts: 1, origin: "extra" as const };
  assert.equal(inGapBackoff(gap, new Date(NOW.getTime() + H), true), true);
  assert.equal(inGapBackoff(gap, new Date(NOW.getTime() + 3 * H), true), false);
  assert.equal(inGapBackoff(gap, new Date(NOW.getTime() + 3 * H), false), true);
});

test("rollover completes at the last success after backoff retries, not when the plan first empties", () => {
  const d = (h: number) => new Date(Date.UTC(2027, 0, 1, h));
  const owed = ["A", "B", "C", "GAP"];
  const generatedAt = new Map([
    ["A", d(1)],
    ["B", d(2)],
  ]);
  // C failed (in backoff, plan empty) — not complete yet.
  let p = rolloverProgress({ owed, priorGaps: new Set(["GAP"]), generatedAt });
  assert.equal(p.completedAt, null);
  assert.deepEqual(p.pendingNew, ["C"]);
  // C's retry succeeds next day: completion is that success; the prior gap is reported apart.
  generatedAt.set("C", d(30));
  p = rolloverProgress({ owed, priorGaps: new Set(["GAP"]), generatedAt });
  assert.deepEqual(p.completedAt, d(30));
  assert.equal(p.completedIncludingPriorGapsAt, null);
  assert.deepEqual(p.pendingPriorGaps, ["GAP"]);
  generatedAt.set("GAP", d(50));
  assert.deepEqual(rolloverProgress({ owed, priorGaps: new Set(["GAP"]), generatedAt }).completedIncludingPriorGapsAt, d(50));
});
