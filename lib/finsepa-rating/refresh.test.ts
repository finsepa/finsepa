/**
 *   npx tsx --test lib/finsepa-rating/refresh.test.ts
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { acceptRefreshBars, newYorkClock, planOverlayUpdate } from "./refresh";
import { isSessionComplete, isUsEquitySession, latestCompletedSession, sessionsBetween } from "./sessions";

const base = { archiveLastDate: "2026-12-15", archiveLastClose: 100 };
const overlap = { date: "2026-12-15", close: 100 };
const at = (iso: string) => new Date(iso);

test("New York clock", () => {
  assert.deepEqual(newYorkClock(at("2026-12-21T21:00:00Z")), { ymd: "2026-12-21", minutes: 16 * 60 });
});

test("US sessions skip weekends and exchange holidays", () => {
  assert.equal(isUsEquitySession("2026-12-19"), false);
  assert.equal(isUsEquitySession("2026-12-20"), false);
  assert.equal(isUsEquitySession("2026-12-25"), false);
  assert.equal(isUsEquitySession("2026-11-26"), false);
  assert.equal(isUsEquitySession("2026-12-24"), true);
  assert.deepEqual(sessionsBetween("2026-12-15", "2026-12-21"), ["2026-12-16", "2026-12-17", "2026-12-18", "2026-12-21"]);
  assert.deepEqual(sessionsBetween("2026-12-23", "2026-12-28"), ["2026-12-24", "2026-12-28"]);
});

test("latest completed session waits for close + publication delay", () => {
  assert.equal(latestCompletedSession(at("2026-12-22T15:03:00Z")), "2026-12-21");
  assert.equal(latestCompletedSession(at("2026-12-22T23:59:00Z")), "2026-12-21");
  assert.equal(latestCompletedSession(at("2026-12-23T00:00:00Z")), "2026-12-22");
  assert.equal(latestCompletedSession(at("2026-12-20T12:00:00Z")), "2026-12-18");
  assert.equal(latestCompletedSession(at("2026-12-21T12:00:00Z")), "2026-12-18");
});

test("early close sessions complete three hours after the 13:00 close", () => {
  assert.equal(isSessionComplete("2026-12-24", at("2026-12-24T20:59:00Z")), false);
  assert.equal(isSessionComplete("2026-12-24", at("2026-12-24T21:00:00Z")), true);
  assert.equal(latestCompletedSession(at("2026-12-25T15:00:00Z")), "2026-12-24");
  assert.equal(latestCompletedSession(at("2026-11-28T12:00:00Z")), "2026-11-27");
});

test("accepts sessions after the archive through the latest completed session only", () => {
  const bars = [overlap, { date: "2026-12-16", close: 101 }, { date: "2026-12-17", close: 102 }, { date: "2026-12-18", close: 103 }];
  const before = acceptRefreshBars({ ...base, bars, now: at("2026-12-18T23:00:00Z") });
  assert.deepEqual(before.accepted.map((b) => b.date), ["2026-12-16", "2026-12-17"]);
  assert.deepEqual(before.notes, ["not_final_2026-12-18"]);
  assert.equal(before.target, "2026-12-17");
  const after = acceptRefreshBars({ ...base, bars, now: at("2026-12-19T00:00:00Z") });
  assert.deepEqual(after.accepted.map((b) => b.date), ["2026-12-16", "2026-12-17", "2026-12-18"]);
  assert.equal(after.rejected, null);
});

test("requires the overlap session and rejects an adjustment-basis change (split)", () => {
  const now = at("2026-12-22T15:00:00Z");
  assert.equal(acceptRefreshBars({ ...base, bars: [{ date: "2026-12-16", close: 101 }], now }).rejected, "no_overlap");
  const split = acceptRefreshBars({ ...base, bars: [{ date: "2026-12-15", close: 25 }, { date: "2026-12-16", close: 25.3 }], now });
  assert.equal(split.rejected, "basis_mismatch");
  assert.deepEqual(split.accepted, []);
  const unadjustedSplitDay = acceptRefreshBars({ ...base, bars: [overlap, { date: "2026-12-16", close: 25 }], now });
  assert.equal(unadjustedSplitDay.rejected, "jump_2026-12-16");
});

test("duplicates collapse when identical and reject when conflicting", () => {
  const now = at("2026-12-17T12:00:00Z");
  const same = acceptRefreshBars({ ...base, bars: [overlap, { date: "2026-12-16", close: 101 }, { date: "2026-12-16", close: 101 }], now });
  assert.deepEqual(same.accepted, [{ date: "2026-12-16", close: 101 }]);
  assert.deepEqual(same.notes, ["duplicate_collapsed_2026-12-16"]);
  const conflict = acceptRefreshBars({ ...base, bars: [overlap, { date: "2026-12-16", close: 101 }, { date: "2026-12-16", close: 99 }], now });
  assert.equal(conflict.rejected, "duplicate_conflict_2026-12-16");
  assert.deepEqual(conflict.accepted, []);
});

test("drops weekend/holiday bars and rejects interior gaps", () => {
  const now = at("2026-12-22T15:00:00Z");
  const weekend = acceptRefreshBars({
    ...base,
    bars: [overlap, { date: "2026-12-16", close: 101 }, { date: "2026-12-17", close: 101 }, { date: "2026-12-18", close: 102 }, { date: "2026-12-19", close: 102 }, { date: "2026-12-21", close: 103 }],
    now,
  });
  assert.deepEqual(weekend.accepted.map((b) => b.date), ["2026-12-16", "2026-12-17", "2026-12-18", "2026-12-21"]);
  assert.deepEqual(weekend.notes, ["non_session_2026-12-19"]);
  const gap = acceptRefreshBars({ ...base, bars: [overlap, { date: "2026-12-16", close: 101 }, { date: "2026-12-18", close: 102 }], now });
  assert.deepEqual(gap.accepted.map((b) => b.date), ["2026-12-16"]);
  assert.equal(gap.rejected, "gap_2026-12-17");
});

test("provider behind (or delisted) keeps what is valid and notes the missing session", () => {
  const now = at("2026-12-22T15:00:00Z");
  const behind = acceptRefreshBars({ ...base, bars: [overlap, { date: "2026-12-16", close: 101 }], now });
  assert.deepEqual(behind.accepted.map((b) => b.date), ["2026-12-16"]);
  assert.equal(behind.rejected, null);
  assert.deepEqual(behind.notes, ["provider_behind_2026-12-17"]);
  const delisted = acceptRefreshBars({ ...base, bars: [overlap], now });
  assert.deepEqual(delisted.accepted, []);
  assert.deepEqual(delisted.notes, ["provider_behind_2026-12-16"]);
});

test("never accepts future dates or bad closes", () => {
  const r = acceptRefreshBars({
    ...base,
    bars: [overlap, { date: "2026-12-16", close: 0 }, { date: "2026-12-30", close: 101 }],
    now: at("2026-12-22T15:00:00Z"),
  });
  assert.deepEqual(r.accepted, []);
  assert.equal(r.rejected, "bad_close_2026-12-16");
  assert.ok(r.notes.includes("not_final_2026-12-30"));
});

test("stops at an implausible jump", () => {
  const r = acceptRefreshBars({
    ...base,
    bars: [overlap, { date: "2026-12-16", close: 101 }, { date: "2026-12-17", close: 50 }, { date: "2026-12-18", close: 51 }],
    now: at("2026-12-22T15:00:00Z"),
  });
  assert.deepEqual(r.accepted.map((b) => b.date), ["2026-12-16"]);
  assert.equal(r.rejected, "jump_2026-12-17");
});

const stored = { dates: ["2026-12-16", "2026-12-17", "2026-12-18"], closes: [101, 102, 103] };
const dates = (p: { bars: { date: string }[] }) => p.bars.map((b) => b.date);

test("empty upstream response keeps the stored overlay", () => {
  const p = planOverlayUpdate(stored, []);
  assert.equal(p.action, "keep");
  assert.deepEqual(dates(p), stored.dates);
  assert.equal(p.note, "upstream_empty_kept_existing");
  assert.equal(planOverlayUpdate(null, []).action, "keep");
});

test("partial upstream response never shrinks the overlay", () => {
  const p = planOverlayUpdate(stored, [{ date: "2026-12-16", close: 101 }]);
  assert.equal(p.action, "keep");
  assert.deepEqual(dates(p), stored.dates);
  assert.equal(p.note, "upstream_partial_kept_existing");
});

test("gappy response keeps stored sessions and appends only newer ones", () => {
  const p = planOverlayUpdate(stored, [
    { date: "2026-12-16", close: 101 },
    { date: "2026-12-21", close: 104 },
  ]);
  assert.equal(p.action, "write");
  assert.deepEqual(dates(p), [...stored.dates, "2026-12-21"]);
  assert.deepEqual(p.bars.map((b) => b.close), [101, 102, 103, 104]);
  assert.equal(p.note, "upstream_gap_kept_existing");
});

test("full response appends new sessions or is a no-op when identical", () => {
  const full = stored.dates.map((date, i) => ({ date, close: stored.closes[i]! }));
  assert.equal(planOverlayUpdate(stored, full).action, "keep");
  const next = planOverlayUpdate(stored, [...full, { date: "2026-12-21", close: 104 }]);
  assert.equal(next.action, "write");
  assert.deepEqual(dates(next), [...stored.dates, "2026-12-21"]);
  assert.equal(next.note, null);
  assert.deepEqual(dates(planOverlayUpdate(null, full)), stored.dates);
});
