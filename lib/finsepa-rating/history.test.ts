/**
 *   npx tsx --test lib/finsepa-rating/history.test.ts
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { handleRatingRequest, ratingLoadOptions, type RatingHandlerDeps } from "./handler";
import { isUsEquitySession } from "./sessions";
import {
  extendRatingSeries,
  needsRatingHistory,
  ratingRangeWindow,
  stitchProviderHistory,
  yearsBefore,
} from "./history";
import type { RatingFullPayload, RatingPriceHistory, RatingSeries } from "./types";

/** Weekday sessions between two dates (inclusive). */
function sessions(from: string, to: string): string[] {
  const out: string[] = [];
  const t = new Date(`${from}T00:00:00Z`);
  const end = new Date(`${to}T00:00:00Z`);
  while (t <= end) {
    const wd = t.getUTCDay();
    if (wd !== 0 && wd !== 6) out.push(t.toISOString().slice(0, 10));
    t.setUTCDate(t.getUTCDate() + 1);
  }
  return out;
}

function payloadFor(dates: string[], currentFromIndex: number | null = null): RatingFullPayload {
  const n = dates.length;
  const fill = <T,>(v: T) => new Array<T>(n).fill(v);
  const series: RatingSeries = {
    d: dates,
    c: dates.map((_, i) => 100 + i),
    s: fill<number | null>(70),
    r: fill<number | null>(71),
    b: fill<number | null>(60),
    g: fill<number | null>(61),
    h: fill<number | null>(62),
    p: fill<number | null>(63),
    t: fill<number | null>(64),
    o: fill<0 | 1>(1),
    x: fill<0 | 1>(0),
    f: fill<0 | 1>(0),
  };
  return {
    series,
    currentFromIndex,
    asOf: { close: dates.at(-1)! },
  } as unknown as RatingFullPayload;
}

test("yearsBefore: same calendar day, Feb 29 → Feb 28 in non-leap years", () => {
  assert.equal(yearsBefore("2026-12-15", 10), "2016-12-15");
  assert.equal(yearsBefore("2026-12-15", 20), "2006-12-15");
  assert.equal(yearsBefore("2028-02-29", 1), "2027-02-28");
  assert.equal(yearsBefore("2028-02-29", 4), "2024-02-29");
  assert.equal(yearsBefore("2028-02-29", 20), "2008-02-29");
  assert.equal(yearsBefore("2028-02-29", 10), "2018-02-28");
  assert.equal(yearsBefore("2024-02-29", -1), "2025-02-28");
});

test("ratingRangeWindow: 10Y and All (20Y) are date-based through the latest close", () => {
  const dates = sessions("2004-01-01", "2026-12-15");
  const at = (r: Parameters<typeof ratingRangeWindow>[1]) => {
    const w = ratingRangeWindow(dates, r);
    return { first: dates[w.start], last: dates[w.end - 1], from: w.from };
  };
  assert.deepEqual(at("10Y"), { first: "2016-12-15", last: "2026-12-15", from: "2016-12-15" });
  assert.deepEqual(at("ALL"), { first: "2006-12-15", last: "2026-12-15", from: "2006-12-15" });
  assert.deepEqual(at("5Y"), { first: "2021-12-15", last: "2026-12-15", from: "2021-12-15" });
  assert.deepEqual(at("1Y"), { first: "2025-12-15", last: "2026-12-15", from: "2025-12-15" });
  // A non-session boundary snaps to the next session (2016-12-17 is a Saturday).
  const sat = ratingRangeWindow(sessions("2004-01-01", "2026-12-17"), "10Y");
  assert.equal(sessions("2004-01-01", "2026-12-17")[sat.start], "2016-12-19");
});

test("ratingRangeWindow: leap-day latest close and shorter listings", () => {
  const leap = sessions("2000-01-03", "2028-02-29");
  const w = ratingRangeWindow(leap, "10Y");
  assert.equal(w.from, "2018-02-28");
  assert.equal(leap[w.start], "2018-02-28");
  assert.equal(leap[w.end - 1], "2028-02-29");
  // Listing shorter than the window: keep every available session.
  const short = sessions("2012-05-18", "2026-12-21");
  const all = ratingRangeWindow(short, "ALL");
  assert.equal(all.start, 0);
  assert.equal(all.end, short.length);
});

test("ratingRangeWindow: focus date centres non-All windows; All ignores it", () => {
  const dates = sessions("2006-01-02", "2026-12-15");
  const w = ratingRangeWindow(dates, "1Y", "2022-10-14");
  assert.ok(dates[w.start]! <= "2022-10-14" && dates[w.end - 1]! >= "2022-10-14");
  assert.ok(dates[w.end - 1]! < "2023-05-01");
  const all = ratingRangeWindow(dates, "ALL", "2022-10-14");
  assert.equal(dates[all.end - 1], "2026-12-15");
});

test("needsRatingHistory: only 10Y/All, only when the series starts after the window", () => {
  const p = payloadFor(sessions("2018-01-02", "2026-12-15"));
  assert.equal(needsRatingHistory(p, "5Y"), false);
  assert.equal(needsRatingHistory(p, "10Y"), true);
  assert.equal(needsRatingHistory(p, "ALL"), true);
  const long = payloadFor(sessions("2006-12-15", "2026-12-15"));
  assert.equal(needsRatingHistory(long, "ALL"), false);
});

test("stitchProviderHistory: rescales onto the archive basis and keeps only earlier real sessions", () => {
  const archiveDates = sessions("2016-12-15", "2017-02-28");
  const archiveCloses = archiveDates.map((_, i) => 10 + i * 0.1);
  const providerDates = sessions("2006-12-15", "2017-02-10");
  const k = 0.99;
  const archiveIdx = new Map(archiveDates.map((d, i) => [d, i]));
  const bars = providerDates.map((date, i) => ({
    date,
    close: archiveIdx.has(date) ? archiveCloses[archiveIdx.get(date)!]! / k : 5 + i * 0.001,
  }));
  const r = stitchProviderHistory({ archiveDates, archiveCloses, bars, from: "2006-12-15" });
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.ok(Math.abs(r.factor - k) < 1e-9);
  assert.equal(r.dates[0], "2006-12-15");
  assert.equal(r.dates.at(-1), "2016-12-14");
  assert.ok(r.dates.every((d) => providerDates.includes(d)), "no synthetic sessions");
  // Weekday fixture bars on exchange holidays are not sessions and are dropped.
  assert.equal(r.dates.length, providerDates.filter((d) => d < "2016-12-15" && isUsEquitySession(d)).length);
  assert.ok(r.dates.every((d) => isUsEquitySession(d)));
  assert.ok(Math.abs(r.closes[0]! - bars[0]!.close * k) < 1e-3);
});

test("stitchProviderHistory: refuses inconsistent basis or missing overlap; truncates at split-like jumps", () => {
  const archiveDates = sessions("2016-12-15", "2017-01-31");
  const archiveCloses = archiveDates.map(() => 10);
  const early = sessions("2015-01-02", "2016-12-14").map((date) => ({ date, close: 10 }));
  const noOverlap = stitchProviderHistory({ archiveDates, archiveCloses, bars: early, from: "2015-01-02" });
  assert.deepEqual(noOverlap, { ok: false, reason: "no_overlap" });

  const mixed = archiveDates.map((date, i) => ({ date, close: i % 2 ? 10 : 12 }));
  const mismatch = stitchProviderHistory({ archiveDates, archiveCloses, bars: [...early, ...mixed], from: "2015-01-02" });
  assert.deepEqual(mismatch, { ok: false, reason: "basis_mismatch" });

  const overlap = archiveDates.map((date) => ({ date, close: 10 }));
  const split = early.map((b) => (b.date < "2016-06-01" ? { ...b, close: 70 } : b));
  const r = stitchProviderHistory({ archiveDates, archiveCloses, bars: [...split, ...overlap], from: "2015-01-02" });
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.equal(r.dates[0], "2016-06-01");
  assert.equal(r.truncatedAt, "2016-05-31");
});

test("extendRatingSeries: prepends price-only sessions, unrated, no flags; shifts provider index", () => {
  const p = payloadFor(sessions("2018-01-02", "2018-03-30"), 40);
  const history: RatingPriceHistory = {
    d: ["2017-12-27", "2017-12-28", "2017-12-29", "2018-01-02"],
    c: [9, 9.5, 10, 999],
    requestedFrom: "1998-03-30",
    sources: [],
    providerNote: null,
  };
  const { payload, historyCount } = extendRatingSeries(p, history);
  assert.equal(historyCount, 3, "overlapping/later history sessions are ignored");
  const s = payload.series;
  assert.deepEqual(s.d.slice(0, 4), ["2017-12-27", "2017-12-28", "2017-12-29", "2018-01-02"]);
  assert.deepEqual(s.c.slice(0, 4), [9, 9.5, 10, 100]);
  for (const k of ["s", "r", "b", "g", "h", "p", "t"] as const) assert.deepEqual(s[k].slice(0, 3), [null, null, null]);
  for (const k of ["o", "x", "f"] as const) assert.deepEqual(s[k].slice(0, 3), [0, 0, 0]);
  assert.deepEqual(s.s.slice(3), p.series.s, "real ratings unchanged");
  assert.deepEqual(s.o.slice(3), p.series.o, "real Opportunity flags unchanged");
  assert.equal(payload.currentFromIndex, 43);
  assert.equal(extendRatingSeries(p, null).historyCount, 0);
});

test("history option reaches the loader only after the plan gate", async () => {
  assert.deepEqual(ratingLoadOptions("/api/stocks/NFLX/rating?history=1"), { history: true });
  assert.deepEqual(ratingLoadOptions("/api/stocks/NFLX/rating"), { history: false });
  const seen: { history: boolean }[] = [];
  const deps = (pro: boolean): RatingHandlerDeps => ({
    resolveViewer: async () => ({ userId: "u" }),
    resolveIsPro: async () => pro,
    isCovered: () => true,
    loadPayload: async (_t, opts) => {
      seen.push(opts);
      return { access: "full" } as unknown as RatingFullPayload;
    },
  });
  const locked = await handleRatingRequest("NFLX", deps(false), { history: true });
  assert.equal(locked.status, 403);
  assert.equal(seen.length, 0, "locked viewers never trigger a history load");
  const full = await handleRatingRequest("NFLX", deps(true), { history: true });
  assert.equal(full.status, 200);
  assert.deepEqual(seen, [{ history: true }]);
  assert.equal(full.headers.get("cache-control"), "private, no-store, max-age=0");
});
