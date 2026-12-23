/**
 *   npx tsx --test lib/finsepa-rating/alerts.test.ts
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { detectRatingAlertEvents, prepareRatingAlertDeliveries, ratingAlertCandidates } from "./alerts";
import type { RatingSeries } from "./types";

type Day = { s: number | null; o?: 0 | 1; x?: 0 | 1; f?: 0 | 1 };

function series(days: Day[]): RatingSeries {
  const s: RatingSeries = { d: [], c: [], s: [], r: [], b: [], g: [], h: [], p: [], t: [], o: [], x: [], f: [] };
  days.forEach((day, i) => {
    s.d.push(`2022-10-${String(i + 10).padStart(2, "0")}`);
    s.c.push(100);
    s.s.push(day.s);
    s.r.push(day.s);
    for (const k of ["b", "g", "h", "p", "t"] as const) s[k].push(day.s);
    s.o.push(day.o ?? 0);
    s.x.push(day.x ?? 0);
    s.f.push(day.f ?? 0);
  });
  return s;
}

test("picks the single highest-priority event per company per day", () => {
  const all = series([
    { s: 68, o: 0, x: 0 },
    { s: 72, o: 1, x: 1, f: 1 },
  ]);
  const kinds = ratingAlertCandidates("META", all, 1).map((e) => e.kind);
  assert.deepEqual(kinds.sort(), ["exceptional", "fundamentals_weakened", "opportunity_opened", "zone_changed"]);
  const picked = detectRatingAlertEvents("META", all);
  assert.equal(picked.length, 1);
  assert.equal(picked[0]!.kind, "exceptional");
  assert.equal(picked[0]!.eventKey, "rating:META:2022-10-11");
});

test("priority order below Exceptional", () => {
  const pick = (days: Day[]) => detectRatingAlertEvents("AAPL", series(days))[0]?.kind ?? null;
  assert.equal(pick([{ s: 68 }, { s: 72, o: 1 }]), "opportunity_opened");
  assert.equal(pick([{ s: 68, o: 1 }, { s: 72, f: 1 }]), "zone_changed");
  assert.equal(pick([{ s: 60, o: 1 }, { s: 58, f: 1 }]), "fundamentals_weakened");
  assert.equal(pick([{ s: 60, o: 1 }, { s: 58 }]), "opportunity_ended");
  assert.equal(pick([{ s: 60 }, { s: 64 }]), null);
  assert.equal(pick([{ s: null }, { s: 80 }]), null);
});

test("deliveries: watchlist followers only, plan-gated, deduped", () => {
  const events = new Map([
    ["META", detectRatingAlertEvents("META", series([{ s: 68 }, { s: 72 }]))],
    ["AAPL", detectRatingAlertEvents("AAPL", series([{ s: 68 }, { s: 72 }]))],
  ]);
  const followers = [
    { userId: "free", ticker: "meta" },
    { userId: "free", ticker: "META" },
    { userId: "free", ticker: "AAPL" },
    { userId: "pro", ticker: "AAPL" },
    { userId: "pro", ticker: "ZZZZ" },
  ];
  const run = (already?: Set<string>) =>
    prepareRatingAlertDeliveries({
      followers,
      isPro: (u) => u === "pro",
      isCovered: (t) => t !== "ZZZZ",
      eventsByTicker: events,
      alreadyDelivered: already,
    });
  const first = run();
  assert.deepEqual(
    first.map((d) => d.dedupeKey).sort(),
    ["free|rating:META:2022-10-11", "pro|rating:AAPL:2022-10-11"],
  );
  assert.equal(run(new Set(first.map((d) => d.dedupeKey))).length, 0);
});
