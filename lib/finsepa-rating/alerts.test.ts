/**
 *   npx tsx --test lib/finsepa-rating/alerts.test.ts
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  detectRatingAlertEvents,
  evaluateRatingAlertTicker,
  latestFreshRatingAlertIndex,
  pickRatingAlertForPreferences,
  prepareRatingAlertDeliveries,
  previewAlertCandidates,
  previewAlertIndex,
  previewAlertSource,
  ratingAlertCandidates,
  ratingAlertNotificationRow,
} from "./alerts";
import { FREE_RATING_TICKERS } from "./access";
import type { RatingFullPayload, RatingSeries } from "./types";
import { RATING_ALERT_PREFERENCES_ALL_ON, type RatingAlertPreferences } from "@/lib/notifications/rating-alert-model";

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

const ALL_FOUR: Day[] = [
  { s: 68, o: 0, x: 0 },
  { s: 72, o: 1, x: 1, f: 1 },
];

test("picks the single highest-priority event per company per day", () => {
  const all = series(ALL_FOUR);
  const kinds = ratingAlertCandidates("META", all, 1).map((e) => e.kind);
  assert.deepEqual(kinds.sort(), ["buy_signal", "exceptional", "fundamentals_weakened", "opportunity_opened"]);
  const picked = detectRatingAlertEvents("META", all);
  assert.equal(picked.length, 1);
  assert.equal(picked[0]!.kind, "exceptional");
  assert.equal(picked[0]!.eventKey, "rating:META:2022-10-11");
  assert.equal(picked[0]!.score, 72);
  assert.equal(picked[0]!.previousScore, 68);
  assert.equal(picked[0]!.zone, "strong");
});

test("priority order below Exceptional", () => {
  const pick = (days: Day[]) => detectRatingAlertEvents("AAPL", series(days))[0]?.kind ?? null;
  assert.equal(pick([{ s: 68 }, { s: 72, o: 1 }]), "opportunity_opened");
  assert.equal(pick([{ s: 68, o: 1 }, { s: 72, f: 1 }]), "buy_signal");
  assert.equal(pick([{ s: 72, o: 1 }, { s: 68, f: 1 }]), "zone_changed");
  assert.equal(pick([{ s: 60, o: 1 }, { s: 58, f: 1 }]), "fundamentals_weakened");
  assert.equal(pick([{ s: 60, o: 1 }, { s: 58 }]), "opportunity_ended");
  assert.equal(pick([{ s: 60 }, { s: 64 }]), null);
  assert.equal(pick([{ s: null }, { s: 80 }]), null);
});

test("preferences filter before priority: disabled categories fall back to the next allowed kind", () => {
  const candidates = ratingAlertCandidates("AAPL", series(ALL_FOUR), 1);
  const pick = (buySignals: boolean, changes: boolean, opportunities: boolean, fundamentals: boolean) =>
    pickRatingAlertForPreferences(candidates, { buySignals, changes, opportunities, fundamentals })?.kind ?? null;
  assert.equal(pick(true, true, true, true), "exceptional");
  assert.equal(pick(true, true, false, true), "buy_signal");
  assert.equal(pick(true, false, false, true), "buy_signal");
  // Rating changes never carries an upgrade to Buy / Strong Buy.
  assert.equal(pick(false, true, false, true), "fundamentals_weakened");
  assert.equal(pick(false, true, false, false), null);
  assert.equal(pick(false, false, true, false), "exceptional");
  assert.equal(pick(false, false, false, false), null);

  const ended = ratingAlertCandidates("AAPL", series([{ s: 60, o: 1 }, { s: 58, f: 1 }]), 1);
  const on = { buySignals: true, changes: true };
  assert.equal(pickRatingAlertForPreferences(ended, { ...on, opportunities: true, fundamentals: false })?.kind, "opportunity_ended");
  assert.equal(pickRatingAlertForPreferences(ended, { ...on, opportunities: false, fundamentals: false }), null);
});

test("gate: Pro followers only — Free never alerts, including the Free sample tickers", () => {
  const events = new Map(
    [...FREE_RATING_TICKERS, "AAPL"].map((t) => [t, ratingAlertCandidates(t, series(ALL_FOUR), 1)] as const),
  );
  const followers = [...FREE_RATING_TICKERS, "AAPL"].flatMap((ticker) => [
    { userId: "free", ticker },
    { userId: "pro", ticker },
  ]);
  const out = prepareRatingAlertDeliveries({
    followers,
    isPro: (u) => u === "pro",
    isCovered: () => true,
    eventsByTicker: events,
  });
  assert.equal(out.filter((d) => d.userId === "free").length, 0);
  assert.deepEqual(out.map((d) => d.ticker).sort(), ["AAPL", "GOOGL", "META", "MSFT"]);
});

test("deliveries: watchlist followers only, covered only, one per user/ticker/day, per-user preferences", () => {
  const events = new Map([
    ["META", ratingAlertCandidates("META", series(ALL_FOUR), 1)],
    ["AAPL", ratingAlertCandidates("AAPL", series([{ s: 68 }, { s: 72 }]), 1)],
  ]);
  const followers = [
    { userId: "pro", ticker: "meta" },
    { userId: "pro", ticker: "META" },
    { userId: "pro", ticker: "AAPL" },
    { userId: "pro", ticker: "ZZZZ" },
    { userId: "pro-no-opps", ticker: "META" },
    { userId: "pro-no-changes", ticker: "AAPL" },
    { userId: "pro-no-buy", ticker: "AAPL" },
    { userId: "free", ticker: "AAPL" },
  ];
  const prefs: Record<string, RatingAlertPreferences> = {
    "pro-no-opps": { buySignals: true, changes: true, opportunities: false, fundamentals: true },
    "pro-no-changes": { buySignals: true, changes: false, opportunities: true, fundamentals: true },
    "pro-no-buy": { buySignals: false, changes: true, opportunities: true, fundamentals: true },
  };
  const run = (already?: Set<string>) =>
    prepareRatingAlertDeliveries({
      followers,
      isPro: (u) => u.startsWith("pro"),
      isCovered: (t) => t !== "ZZZZ",
      eventsByTicker: events,
      preferencesFor: (u) => prefs[u] ?? RATING_ALERT_PREFERENCES_ALL_ON,
      alreadyDelivered: already,
    });
  const first = run();
  assert.deepEqual(
    first.map((d) => `${d.dedupeKey}=${d.kind}`).sort(),
    [
      "pro-no-changes|rating:AAPL:2022-10-11=buy_signal",
      "pro-no-opps|rating:META:2022-10-11=buy_signal",
      "pro|rating:AAPL:2022-10-11=buy_signal",
      "pro|rating:META:2022-10-11=exceptional",
    ],
  );
  assert.equal(run(new Set(first.map((d) => d.dedupeKey))).length, 0);
});

function payload(over: Partial<Omit<RatingFullPayload, "asOf">> & { asOf?: Partial<RatingFullPayload["asOf"]> }): RatingFullPayload {
  const s = series([{ s: 68 }, { s: 72 }]);
  const last = s.d.at(-1)!;
  const { asOf, ...rest } = over;
  return {
    coverage: { kind: "archive" },
    series: s,
    ...rest,
    asOf: { close: last, closeSource: "provider", fundamentalsMonth: "2022-09-30", lastFiling: null, stale: false, scored: last, ...asOf },
  } as RatingFullPayload;
}

test("freshness: latest completed close only, archive's own score, never stale or backlog", () => {
  const latest = "2022-10-11";
  assert.equal(latestFreshRatingAlertIndex(payload({}), latest), 1);
  // Refresh behind (latest stored close is older) or an older close seen late: no alert.
  assert.equal(latestFreshRatingAlertIndex(payload({}), "2022-10-12"), null);
  assert.equal(latestFreshRatingAlertIndex(payload({ asOf: { stale: true } }), latest), null);
  assert.equal(latestFreshRatingAlertIndex(payload({ asOf: { scored: "2022-10-10" } }), latest), null);
  assert.equal(latestFreshRatingAlertIndex(payload({ coverage: { kind: "archive", previewFrom: "2022-09-30" } }), latest), null);
  assert.equal(
    latestFreshRatingAlertIndex(payload({ coverage: { kind: "supplement", importedAt: "", note: "", previewFrom: null } }), latest),
    null,
  );
  assert.equal(
    latestFreshRatingAlertIndex(
      payload({ coverage: { kind: "preview", generatedAt: "", reportCurrency: null, fxConverted: false, note: "" } }),
      latest,
    ),
    null,
  );
});

test("notification row: single kind, per user/ticker/day dedupe key, Rating tab href", () => {
  const [d] = prepareRatingAlertDeliveries({
    followers: [{ userId: "u1", ticker: "AAPL" }],
    isPro: () => true,
    isCovered: () => true,
    eventsByTicker: new Map([["AAPL", ratingAlertCandidates("AAPL", series([{ s: 68 }, { s: 72 }]), 1)]]),
  });
  const row = ratingAlertNotificationRow(d!, { name: "Apple Inc." });
  assert.equal(row.kind, "finsepa_rating");
  assert.equal(row.dedupe_key, "rating:AAPL:2022-10-11");
  assert.equal(row.href, "/stock/AAPL?tab=rating&ratingDate=2022-10-11");
  assert.equal(row.payload.headline, "upgraded to Buy (72)");
  assert.equal(row.payload.category, "buySignals");
  assert.equal(row.payload.companyName, "Apple Inc.");
});

// ── Preview / supplementary / stale-archive fallback (served payload) ──────────────────────────

const S = "2026-12-22";
const PREV = "2026-12-21";

function served(
  days: (Day & { d: string })[],
  coverage: RatingFullPayload["coverage"] = { kind: "preview", generatedAt: "", reportCurrency: null, fxConverted: false, note: "" },
  asOf: Partial<RatingFullPayload["asOf"]> = {},
): RatingFullPayload {
  const s = series(days);
  s.d = days.map((d) => d.d);
  const last = s.d.at(-1)!;
  return {
    ticker: "AMS",
    name: "Example Corp",
    coverage,
    series: s,
    current: {} as RatingFullPayload["current"],
    asOf: { close: last, closeSource: "provider", fundamentalsMonth: "2026-11-28", lastFiling: null, stale: false, scored: last, ...asOf },
  } as RatingFullPayload;
}

const ZONE_AND_FUND = [
  { d: "2026-12-18", s: 66 },
  { d: PREV, s: 68 },
  { d: S, s: 72, f: 1 as const },
];

test("served payloads: zone change and weaker fundamentals only — Opportunity / Exceptional stay genuine-archive", () => {
  const withFlags = served([
    { d: "2026-12-18", s: 66, o: 0, x: 0 },
    { d: PREV, s: 68, o: 0, x: 0 },
    { d: S, s: 72, o: 1, x: 1, f: 1 },
  ]);
  assert.deepEqual(previewAlertCandidates(withFlags, S, PREV).map((e) => e.kind).sort(), ["buy_signal", "fundamentals_weakened"]);
  assert.ok(previewAlertCandidates(withFlags, S, PREV).every((e) => e.source === "preview" && e.eventKey === `rating:AMS:${S}`));
  const onlyOpp = served([
    { d: PREV, s: 60, o: 1 },
    { d: S, s: 60, o: 0 },
  ]);
  assert.deepEqual(previewAlertCandidates(onlyOpp, S, PREV), []);
});

test("served payloads: two consecutive scored sessions through the latest completed close", () => {
  assert.equal(previewAlertIndex(served(ZONE_AND_FUND), S, PREV), 2);
  // Latest close not the latest completed session (refresh behind) or an older close: none.
  assert.equal(previewAlertIndex(served(ZONE_AND_FUND), "2026-12-23", S), null);
  // Gap: the previous stored close is not the previous exchange session.
  assert.equal(previewAlertIndex(served([{ d: "2026-12-18", s: 68 }, { d: S, s: 72 }]), S, PREV), null);
  // Previous close unscored.
  assert.equal(previewAlertIndex(served([{ d: "2026-12-18", s: 66 }, { d: PREV, s: null }, { d: S, s: 72 }]), S, PREV), null);
  // Stale, or the score belongs to an earlier close.
  assert.equal(previewAlertIndex(served(ZONE_AND_FUND, undefined, { stale: true }), S, PREV), null);
  assert.equal(previewAlertIndex(served(ZONE_AND_FUND, undefined, { scored: PREV }), S, PREV), null);
  assert.equal(previewAlertIndex({ ...served(ZONE_AND_FUND), current: null }, S, PREV), null);
});

test("served payloads: archive fallback and supplementary sources, never across the archive → Preview hand-over", () => {
  const fallback = (previewFrom: string) => served(ZONE_AND_FUND, { kind: "archive", previewFrom });
  assert.equal(previewAlertSource(fallback("2026-11-28")), "archive_fallback");
  assert.equal(previewAlertIndex(fallback("2026-11-28"), S, PREV), 2);
  assert.equal(previewAlertIndex(fallback(S), S, PREV), null, "hand-over on the latest close");
  assert.equal(previewAlertIndex(fallback(PREV), S, PREV), 2, "hand-over already happened on the previous close");
  const supp = (previewFrom: string | null) => served(ZONE_AND_FUND, { kind: "supplement", importedAt: "", note: "", previewFrom });
  assert.equal(previewAlertSource(supp(null)), "supplement");
  assert.equal(previewAlertIndex(supp(null), S, PREV), 2);
  assert.equal(previewAlertIndex(supp(S), S, PREV), null);
  // Genuine archive payloads never take the served path.
  assert.equal(previewAlertSource(served(ZONE_AND_FUND, { kind: "archive" })), null);
});

test("evaluate: fresh genuine archive keeps every kind and never reads the served payload; stale archive uses the fallback", () => {
  const archive = served(
    [
      { d: PREV, s: 68, o: 0, x: 0 },
      { d: S, s: 72, o: 1, x: 1, f: 1 },
    ],
    { kind: "archive" },
  );
  let servedReads = 0;
  const genuine = evaluateRatingAlertTicker({
    ticker: "AMS",
    archiveOnly: archive,
    served: () => (servedReads++, null),
    latestSession: S,
    previousSession: PREV,
  });
  assert.equal(genuine?.source, "archive");
  assert.deepEqual(genuine?.events.map((e) => e.kind).sort(), ["buy_signal", "exceptional", "fundamentals_weakened", "opportunity_opened"]);
  assert.equal(servedReads, 0);

  const fb = served(
    [
      { d: "2026-12-18", s: 66, o: 0, x: 0 },
      { d: PREV, s: 68, o: 0, x: 0 },
      { d: S, s: 72, o: 1, x: 1 },
    ],
    { kind: "archive", previewFrom: "2026-11-28" },
  );
  const stale = { ...archive, asOf: { ...archive.asOf, stale: true } };
  const viaFallback = evaluateRatingAlertTicker({ ticker: "AMS", archiveOnly: stale, served: () => fb, latestSession: S, previousSession: PREV });
  assert.equal(viaFallback?.source, "archive_fallback");
  assert.deepEqual(viaFallback?.events.map((e) => e.kind), ["buy_signal"]);
  // Fresh but quiet → counted (empty events); not fresh → null.
  assert.deepEqual(
    evaluateRatingAlertTicker({ ticker: "AMS", archiveOnly: null, served: () => served([{ d: PREV, s: 60 }, { d: S, s: 61 }]), latestSession: S, previousSession: PREV })?.events,
    [],
  );
  assert.equal(evaluateRatingAlertTicker({ ticker: "AMS", archiveOnly: stale, served: () => stale, latestSession: S, previousSession: PREV }), null);
});

test("served deliveries: Pro only, toggles before priority, one per user/ticker/day, source in the row", () => {
  const events = new Map([["AMS", previewAlertCandidates(served(ZONE_AND_FUND), S, PREV)]]);
  const out = prepareRatingAlertDeliveries({
    followers: [
      { userId: "pro", ticker: "AMS" },
      { userId: "pro", ticker: "ams" },
      { userId: "pro-no-changes", ticker: "AMS" },
      { userId: "pro-no-buy", ticker: "AMS" },
      { userId: "pro-opps-only", ticker: "AMS" },
      { userId: "free", ticker: "AMS" },
    ],
    isPro: (u) => u.startsWith("pro"),
    isCovered: () => true,
    eventsByTicker: events,
    preferencesFor: (u) =>
      u === "pro-no-changes"
        ? { buySignals: true, changes: false, opportunities: true, fundamentals: true }
        : u === "pro-no-buy"
          ? { buySignals: false, changes: true, opportunities: true, fundamentals: true }
          : u === "pro-opps-only"
            ? { buySignals: false, changes: false, opportunities: true, fundamentals: false }
            : RATING_ALERT_PREFERENCES_ALL_ON,
  });
  assert.deepEqual(out.map((d) => `${d.userId}:${d.kind}`), [
    "pro:buy_signal",
    "pro-no-changes:buy_signal",
    "pro-no-buy:fundamentals_weakened",
  ]);
  assert.equal(ratingAlertNotificationRow(out[0]!, { name: "Example Corp" }).payload.source, "preview");
});

test("evaluate: genuine archive also needs the previous exchange session scored (gap or unscored → no alert)", () => {
  const archive = (days: (Day & { d: string })[]) => served(days, { kind: "archive" });
  let servedReads = 0;
  const run = (a: RatingFullPayload) =>
    evaluateRatingAlertTicker({ ticker: "AMS", archiveOnly: a, served: () => (servedReads++, a), latestSession: S, previousSession: PREV });
  const flags = { o: 1 as const, x: 1 as const, f: 1 as const };
  // Gap: 2026-12-21 missing, the previous stored close is 2026-12-18.
  assert.equal(run(archive([{ d: "2026-12-18", s: 68, o: 0, x: 0 }, { d: S, s: 72, ...flags }])), null);
  // Previous session present but unscored.
  assert.equal(run(archive([{ d: "2026-12-18", s: 66 }, { d: PREV, s: null }, { d: S, s: 72, ...flags }])), null);
  assert.equal(servedReads, 0, "a fresh archive never falls back to the served path");
  // Consecutive and scored: every kind.
  assert.equal(run(archive([{ d: PREV, s: 68, o: 0, x: 0 }, { d: S, s: 72, ...flags }]))?.events.length, 4);
});

test("fundamentals_weakened copy stays factual when overall rating is flat or rising", () => {
  for (const [prev, cur] of [[65, 65], [65, 67], [60, 58]] as const) {
    const [e] = detectRatingAlertEvents("FICO", series([{ s: prev }, { s: cur, f: 1 }]));
    assert.ok(e);
    assert.equal(e.kind, "fundamentals_weakened");
    assert.equal(e.previousScore, prev);
    assert.equal(e.score, cur);
    assert.match(e.body, /Business, Growth or Financial Health/);
    assert.ok(e.body.includes(`Finsepa Rating is ${cur} (previously ${prev})`), e.body);
    assert.doesNotMatch(e.body, /lowered|fell|moved.*down/i);
  }
});

test("Buy & Strong Buy: only confirmed upgrades across 70 or 85, one event for a direct jump", () => {
  const zoneEvents = (prev: number, cur: number) =>
    ratingAlertCandidates("NVDA", series([{ s: prev }, { s: cur }]), 1).filter(
      (e) => e.kind === "buy_signal" || e.kind === "zone_changed",
    );
  const one = (prev: number, cur: number) => {
    const events = zoneEvents(prev, cur);
    assert.ok(events.length <= 1, `${prev}→${cur}: ${events.length} zone events`);
    return events[0] ? `${events[0].kind}:${events[0].zone}` : null;
  };
  assert.equal(one(68, 72), "buy_signal:strong");
  assert.equal(one(69, 70), "buy_signal:strong");
  assert.equal(one(50, 72), "buy_signal:strong");
  assert.equal(one(80, 86), "buy_signal:excellent");
  assert.equal(one(84, 85), "buy_signal:excellent");
  assert.equal(one(60, 88), "buy_signal:excellent", "direct Hold → Strong Buy jump");
  assert.equal(one(30, 90), "buy_signal:excellent");
  // Everything else stays on Rating changes.
  assert.equal(one(86, 80), "zone_changed:strong", "Strong Buy down to Buy");
  assert.equal(one(88, 60), "zone_changed:fair");
  assert.equal(one(72, 68), "zone_changed:fair");
  assert.equal(one(50, 60), "zone_changed:fair");
  assert.equal(one(30, 45), "zone_changed:weak");
  // No zone change: nothing.
  assert.equal(one(70, 84), null);
  assert.equal(one(85, 99), null);
  assert.equal(one(70, 70), null);

  const [jump] = zoneEvents(60, 88);
  assert.equal(jump!.title, "NVDA upgraded to Strong buy (88)");
  assert.equal(jump!.body, "Finsepa Rating moved from Hold to Strong buy after the 2022-10-11 close.");
  const [down] = zoneEvents(86, 80);
  assert.equal(down!.title, "NVDA rating is now Buy (80)");
});

test("Buy & Strong Buy and Rating changes are independent switches", () => {
  const up = ratingAlertCandidates("NVDA", series([{ s: 60 }, { s: 88 }]), 1);
  const down = ratingAlertCandidates("NVDA", series([{ s: 88 }, { s: 80 }]), 1);
  const pick = (c: typeof up, buySignals: boolean, changes: boolean) =>
    pickRatingAlertForPreferences(c, { buySignals, changes, opportunities: true, fundamentals: true })?.kind ?? null;
  for (const [buy, changes, upKind, downKind] of [
    [true, true, "buy_signal", "zone_changed"],
    [true, false, "buy_signal", null],
    [false, true, null, "zone_changed"],
    [false, false, null, null],
  ] as const) {
    assert.equal(pick(up, buy, changes), upKind, `up buy=${buy} changes=${changes}`);
    assert.equal(pick(down, buy, changes), downKind, `down buy=${buy} changes=${changes}`);
  }
  // Opportunity still outranks the upgrade once preferences are applied.
  const withOpp = ratingAlertCandidates("NVDA", series([{ s: 68 }, { s: 72, o: 1 }]), 1);
  assert.equal(pick(withOpp, true, true), "opportunity_opened");
  assert.equal(
    pickRatingAlertForPreferences(withOpp, { buySignals: true, changes: true, opportunities: false, fundamentals: true })?.kind,
    "buy_signal",
  );
});
