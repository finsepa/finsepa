/**
 * The visible insight uses the latest scored close's figures; the version timeline is unchanged.
 *
 *   npx tsx --test lib/finsepa-rating/current-insight.test.ts
 *
 * Archive-backed; skips when `data/finsepa-rating/generated` is missing.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { buildInsights, buildRatingPayload, computeRating } from "./build";
import { RATING_CATEGORIES } from "./metrics";
import type { RatingCurrentOverlay, RatingManifest, RatingTickerRecord } from "./record";

const ROOT = path.resolve("data/finsepa-rating/generated");
const available = existsSync(path.join(ROOT, "manifest.json"));
const read = <T,>(...p: string[]) => JSON.parse(readFileSync(path.join(ROOT, ...p), "utf8")) as T;
const overlayFor = (t: string): RatingCurrentOverlay | null =>
  existsSync(path.join(ROOT, "current", `${t}.json`)) ? read<RatingCurrentOverlay>("current", `${t}.json`) : null;

for (const t of ["ADBE", "GOOGL", "AEP", "IDXX", "NFLX"]) {
  test(`${t}: current insight figures match the header and category cards`, { skip: !available }, () => {
    const manifest = read<RatingManifest>("manifest.json");
    const rec = read<RatingTickerRecord>("tickers", `${t}.json`);
    const overlay = overlayFor(t);
    const p = buildRatingPayload(rec, manifest, overlay);
    const cur = p.currentInsight!;
    const version = p.insights.at(-1)!;
    assert.ok(cur && p.current);

    assert.equal(cur.dates.close, p.asOf.scored);
    assert.equal(cur.score, p.current.score);
    assert.equal(cur.reason, version.reason);
    assert.equal(cur.reasonText, version.reasonText);
    assert.equal(cur.versionFrom, version.from);
    assert.ok(cur.details.some((d) => d.startsWith(`This version: ${version.reasonText} (`)));

    for (const c of RATING_CATEGORIES) {
      for (const m of cur.why.matchAll(new RegExp(`${c.label} \\((\\d+)\\)`, "g"))) {
        assert.equal(Number(m[1]), p.current.categories[c.id], `${t} ${c.label} in insight`);
      }
    }
    const displays = new Set(p.drivers.flatMap((d) => d.metrics.map((m) => m.display)));
    const body = cur.market ? cur.why.replace(cur.market, "") : cur.why;
    const figures = [...body.matchAll(/(-?\d[\d,.]*(?:×|%))(?! of covered)/g)].map((m) => m[1]!);
    assert.ok(figures.length > 0, `${t} insight cites figures`);
    for (const f of figures) {
      assert.ok(displays.has(f) || [...displays].some((d) => d.replace(/^-/, "") === f.replace(/^-/, "")), `${t} figure ${f} not on cards`);
    }
  });
}

test("timeline versions are unchanged (same trigger days and texts as buildInsights)", { skip: !available }, () => {
  const manifest = read<RatingManifest>("manifest.json");
  for (const t of ["ADBE", "GOOGL", "AEP"]) {
    const rec = read<RatingTickerRecord>("tickers", `${t}.json`);
    const overlay = overlayFor(t);
    const p = buildRatingPayload(rec, manifest, overlay);
    const computed = computeRating(rec, overlay);
    const from = Math.max(0, computed.dates.findIndex((d) => d >= p.series.d[0]!));
    assert.deepEqual(p.insights, buildInsights(rec, computed, from), t);
    assert.ok(p.insights.every((i) => i.versionFrom === undefined));
  }
});

test("ADBE: insight cites the latest P/B and Valuation, not the version day's", { skip: !available }, () => {
  const manifest = read<RatingManifest>("manifest.json");
  const p = buildRatingPayload(read<RatingTickerRecord>("tickers", "ADBE.json"), manifest, overlayFor("ADBE"));
  const pb = p.drivers.find((d) => d.id === "valuation")!.metrics.find((m) => m.key === "pb")!.display;
  if (p.currentInsight!.why.includes("P/B")) assert.ok(p.currentInsight!.why.includes(`P/B of ${pb}`), p.currentInsight!.why);
  if (p.currentInsight!.why.includes("Valuation (")) assert.ok(p.currentInsight!.why.includes(`Valuation (${p.current!.categories.valuation})`));
});
