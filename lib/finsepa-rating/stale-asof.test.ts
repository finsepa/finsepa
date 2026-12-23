/**
 * Stale ratings expose the close they were actually scored on.
 *
 *   npx tsx --test lib/finsepa-rating/stale-asof.test.ts
 *
 * Archive-backed; skips when `data/finsepa-rating/generated` is missing.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { buildRatingPayload } from "./build";
import type { RatingCurrentOverlay, RatingManifest, RatingTickerRecord } from "./record";

const ROOT = path.resolve("data/finsepa-rating/generated");
const available = existsSync(path.join(ROOT, "manifest.json"));
const read = <T,>(...p: string[]) => JSON.parse(readFileSync(path.join(ROOT, ...p), "utf8")) as T;
const overlay = (closes: number[]): RatingCurrentOverlay => ({
  version: 1,
  ticker: "X",
  source: "eodhd_eod",
  refreshedAt: "2026-12-22T00:00:00.000Z",
  dates: ["2026-12-16", "2026-12-17", "2026-12-18", "2026-12-21"].slice(0, closes.length),
  closes,
});

test("AEP: newer closes than the last scored close -> stale with the real scored date", { skip: !available }, () => {
  const manifest = read<RatingManifest>("manifest.json");
  const rec = read<RatingTickerRecord>("tickers", "AEP.json");
  const last = rec.closes.at(-1)!;
  const p = buildRatingPayload(rec, manifest, { ...overlay([last, last, last, last]), ticker: "AEP" });
  assert.equal(p.asOf.close, "2026-12-21");
  assert.equal(p.asOf.stale, true);
  assert.equal(p.asOf.scored, "2026-10-29");
  assert.equal(p.asOf.fundamentalsMonth, "2026-09-30");
  const i = p.series.d.indexOf(p.asOf.scored!);
  assert.equal(p.series.s[i], p.current!.score);
  assert.ok(p.series.s.slice(i + 1).every((s) => s == null), "no scores after the scored close");
  assert.ok(p.insights.at(-1)!.from <= p.asOf.scored!, "latest insight is not dated after the scored close");
});

test("ADBE and GOOGL: fresh ratings are scored on the latest close", { skip: !available }, () => {
  const manifest = read<RatingManifest>("manifest.json");
  for (const t of ["ADBE", "GOOGL"]) {
    const rec = read<RatingTickerRecord>("tickers", `${t}.json`);
    const last = rec.closes.at(-1)!;
    const p = buildRatingPayload(rec, manifest, { ...overlay([last, last, last, last]), ticker: t });
    assert.equal(p.asOf.stale, false, t);
    assert.equal(p.asOf.scored, p.asOf.close, t);
    assert.equal(p.asOf.scored, "2026-12-21", t);
  }
});
