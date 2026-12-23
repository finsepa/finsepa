import assert from "node:assert/strict";
import { test } from "node:test";

import { splitInsightPercentages } from "@/components/stock/rating/stock-rating-tab";
import type { RatingDriverCategory } from "@/lib/finsepa-rating/types";

const DRIVERS: RatingDriverCategory[] = [
  {
    id: "business",
    label: "Business",
    score: 90,
    zone: "excellent",
    cadence: "monthly",
    metrics: [{ key: "netMargin", label: "Net margin", display: "32.9%", detail: "", colorZone: "excellent", tone: "positive", hint: "" }],
  },
  {
    id: "growth",
    label: "Growth",
    score: 85,
    zone: "excellent",
    cadence: "monthly",
    metrics: [{ key: "revenueGrowth", label: "Revenue growth (YoY)", display: "27.3%", detail: "", colorZone: "strong", tone: "positive", hint: "" }],
  },
  {
    id: "valuation",
    label: "Valuation",
    score: 40,
    zone: "weak",
    cadence: "daily",
    metrics: [
      { key: "fcfYield", label: "FCF yield", display: "-18.0%", detail: "", colorZone: "poor", tone: "negative", hint: "" },
      { key: "pb", label: "P/B", display: "11.9×", detail: "", colorZone: "poor", tone: "negative", hint: "" },
      { key: "pe", label: "P/E", display: "40.1×", detail: "", colorZone: "poor", tone: "negative", hint: "" },
    ],
  },
];

test("colors inline metric %, × multiples, category scores, and rating band; preserves dates and market %", () => {
  const text =
    "Net margin is 32.9% (top 12% of covered stocks), but FCF yield is only -18.0%, P/B of 11.9× and P/E of 40.1×, which weighs on Valuation (40). Revenue growth (YoY) of 27.3% adds support. That leaves the Finsepa Rating at Buy (74) at the Dec 21, 2026 close. The S&P 500 was 15.2% below its 252-day high.";
  const parts = splitInsightPercentages(text, DRIVERS);
  assert.equal(parts.map((p) => p.text).join(""), text, "preserves copy verbatim");
  const colored = parts.filter((p) => p.colorZone).map(({ text: t, colorZone, metricKey }) => ({ t, colorZone, metricKey }));
  assert.deepEqual(colored, [
    { t: "32.9%", colorZone: "excellent", metricKey: "netMargin" },
    { t: "12%", colorZone: "excellent", metricKey: "netMargin" },
    { t: "-18.0%", colorZone: "poor", metricKey: "fcfYield" },
    { t: "11.9×", colorZone: "poor", metricKey: "pb" },
    { t: "40.1×", colorZone: "poor", metricKey: "pe" },
    { t: "40", colorZone: "weak", metricKey: "category" },
    { t: "27.3%", colorZone: "strong", metricKey: "revenueGrowth" },
    { t: "Buy (74)", colorZone: "strong", metricKey: "rating" },
  ]);

  const short = "Net margin is 20%, but FCF yield is only -2%.";
  const shortColored = splitInsightPercentages(short, DRIVERS)
    .filter((p) => p.colorZone)
    .map(({ text: t, colorZone, metricKey }) => ({ t, colorZone, metricKey }));
  assert.deepEqual(shortColored, [
    { t: "20%", colorZone: "excellent", metricKey: "netMargin" },
    { t: "-2%", colorZone: "poor", metricKey: "fcfYield" },
  ]);
});
