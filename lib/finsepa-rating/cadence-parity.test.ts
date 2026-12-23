/**
 * Data parity: TypeScript cadence port vs. the archived prototype outputs (`events.csv`).
 *
 *   FINSEPA_RATING_CADENCE_ZIP=/path/Finsepa-Cadence.zip npx tsx --test lib/finsepa-rating/cadence-parity.test.ts
 *
 * Needs the imported data (`data/finsepa-rating/generated`). Skips when either is missing.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { classicScore, dailyRatings, type CadenceDay } from "./cadence";
import type { RatingTickerRecord } from "./record";

const ZIP = process.env.FINSEPA_RATING_CADENCE_ZIP ?? "/tmp/finratings.TkidWy/Finsepa-Cadence.zip";
const DATA = path.resolve("data/finsepa-rating/generated/tickers");
const available = existsSync(ZIP) && existsSync(DATA);

type Model = "daily" | "three" | "buffer" | "five";
const pick = (r: CadenceDay, m: Model) => (m === "daily" ? r.raw : r.confirmed[{ three: 0, buffer: 1, five: 2 }[m]]!);

test("cadence port reproduces archived 252-session start events", { skip: !available && "archive or data missing" }, () => {
  const csv = execFileSync("unzip", ["-p", ZIP, "events.csv"]).toString("utf8").trim().split("\n");
  const head = csv[0]!.split(",");
  const rows = csv.slice(1).map((l) => Object.fromEntries(l.split(",").map((v, i) => [head[i], v])));
  const cache = new Map<string, { rec: RatingTickerRecord; out: (CadenceDay | null)[] }>();
  const load = (k: string) => {
    let c = cache.get(k);
    if (!c) {
      const rec = JSON.parse(readFileSync(path.join(DATA, `${k}.json`), "utf8")) as RatingTickerRecord;
      c = { rec, out: dailyRatings(rec.dates, rec.closes, rec.months) };
      cache.set(k, c);
    }
    return c;
  };

  const expected = new Map<Model, Set<string>>();
  let checked = 0;
  for (const e of rows) {
    const model = e.model as Model | "monthly";
    if (model === "monthly") continue;
    const { rec, out } = load(e.k!);
    // Prototype rows are session days computed from the previous close.
    const i = rec.dates.indexOf(e.day!);
    assert.ok(i > 1, `${e.k} ${e.day} not in dates`);
    const cur = out[i - 1];
    const prev = out[i - 2];
    assert.ok(cur && prev, `${e.k} ${e.day} unrated`);
    assert.equal(cur.raw, Number(e.daily), `${e.k} ${e.day} raw`);
    assert.equal(cur.monthly, Number(e.monthly), `${e.k} ${e.day} monthly`);
    assert.ok(pick(cur, model) >= 70 && pick(prev, model) < 70, `${e.k} ${e.day} ${model} is not a green start`);
    const set = expected.get(model) ?? new Set();
    set.add(`${e.k}|${e.day}`);
    expected.set(model, set);
    checked++;
  }
  assert.ok(checked > 8000, `checked ${checked}`);

  // Reverse: every green start with a full 252-session outcome window must be an archived event.
  // The archive only scores months where the stock is in the historical sample (index membership).
  let reverse = 0;
  for (const [k, { rec, out }] of cache) {
    const member = new Set(rec.base.map(([m]) => m));
    for (let i = 2; i + 252 < rec.dates.length; i++) {
      const day = rec.dates[i]!;
      if (day < "2018-01-02" || day > "2025-11-28") continue;
      const cur = out[i - 1];
      const prev = out[i - 2];
      if (!cur || !prev || !member.has(cur.month) || !member.has(prev.month)) continue;
      reverse++;
      for (const model of ["daily", "three", "buffer", "five"] as Model[]) {
        if (pick(cur, model) >= 70 && pick(prev, model) < 70) {
          assert.ok(expected.get(model)?.has(`${k}|${day}`), `${k} ${day} ${model} start missing from archive`);
        }
      }
    }
  }
  assert.ok(reverse > 100_000, `reverse sessions ${reverse}`);
});

test("Classic score is the rounded average of five categories", () => {
  assert.equal(classicScore([75, 76, 99, 43, 41]), 67);
  assert.equal(classicScore([70, 70, 70, 70, 72]), 70);
  assert.equal(classicScore([54, 55, 55, 55, 55]), 55);
});
