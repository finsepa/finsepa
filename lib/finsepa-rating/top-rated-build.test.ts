/**
 * Top rated scheduled rebuild: one build per completed session once closes caught up (or when the
 * summary is two sessions behind), resumable whole batches under a deadline, a new session restarts
 * the scan, and the Explore strip row split.
 *   npx tsx --test lib/finsepa-rating/top-rated-build.test.ts
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  isTopRatedBuildProgress,
  runTopRatedBuildStep,
  selectTopRated,
  topRatedBuildDecision,
  topRatedLaggardAllowance,
  type TopRatedBuildProgress,
} from "./top-rated";
import { splitTopRatedRows } from "./top-rated-rows";
import type { RatingFullPayload } from "./types";

const SESSION = "2026-12-23";

function payload(score: number | null, close = SESSION, scored: string | null = close, stale = false): RatingFullPayload {
  return {
    name: "Co",
    current: score == null ? null : { score },
    asOf: { close, scored, stale },
  } as unknown as RatingFullPayload;
}

test("build decision: up to date, waits for closes, builds when caught up or two sessions behind", () => {
  const total = 4280;
  assert.equal(topRatedLaggardAllowance(total), 86);
  assert.equal(topRatedLaggardAllowance(100), 25);
  assert.equal(topRatedBuildDecision({ summarySession: SESSION, target: SESSION, behind: 4000, total }), "up_to_date");
  assert.equal(topRatedBuildDecision({ summarySession: "2026-12-22", target: SESSION, behind: 86, total }), "build");
  assert.equal(topRatedBuildDecision({ summarySession: "2026-12-22", target: SESSION, behind: 87, total }), "waiting_for_closes");
  assert.equal(topRatedBuildDecision({ summarySession: "2026-12-19", target: SESSION, behind: 3000, total }), "build", "3 sessions behind");
  assert.equal(topRatedBuildDecision({ summarySession: null, target: SESSION, behind: 3000, total }), "build", "nothing published yet");
  // Christmas week: Dec 24 → Mon Dec 28 is one session apart, so closes are still awaited.
  assert.equal(topRatedBuildDecision({ summarySession: "2026-12-24", target: "2026-12-28", behind: 3000, total }), "waiting_for_closes");
});

test("build step: whole batches until the deadline, resumes from the cursor, publishes when done", async () => {
  const scores: Record<string, number | null> = { AAA: 90, BBB: 60, CCC: 75, DDD: null, EEE: 88 };
  let t = 0;
  const prepared: string[][] = [];
  const released: string[][] = [];
  const deps = {
    tickers: ["EEE", "AAA", "DDD", "CCC", "BBB"],
    session: SESSION,
    now: new Date("2026-12-23T22:35:00Z"),
    batchSize: 2,
    clock: () => t,
    prepare: async (b: readonly string[]) => {
      prepared.push([...b]);
    },
    release: (b: readonly string[]) => {
      released.push([...b]);
      t += 10;
    },
    payload: (k: string) => payload(scores[k] ?? null),
  };
  const first = await runTopRatedBuildStep({ ...deps, progress: null, deadlineAt: 15 });
  assert.deepEqual(prepared, [["AAA", "BBB"], ["CCC", "DDD"]], "no batch starts after the deadline");
  assert.deepEqual(released, prepared, "every prepared batch is released");
  assert.equal(first.summary, null);
  assert.equal(first.progress.cursor, "DDD");
  assert.equal(first.progress.scanned, 4);
  assert.deepEqual(Object.keys(first.progress.rows).sort(), ["AAA", "CCC"], "below Buy / unrated not stored");
  assert.ok(isTopRatedBuildProgress(JSON.parse(JSON.stringify(first.progress))));

  const second = await runTopRatedBuildStep({ ...deps, progress: first.progress, deadlineAt: 1_000 });
  assert.deepEqual(prepared.at(-1), ["EEE"]);
  assert.equal(second.processed, 1);
  assert.ok(second.summary);
  assert.equal(second.summary.session, SESSION);
  assert.deepEqual(selectTopRated(second.summary).map((i) => i.ticker), ["AAA", "EEE", "CCC"]);
  assert.equal(first.progress.rows.EEE, undefined, "resumed progress is copied, not mutated");
});

test("build step: progress from an older session restarts the scan; stale / unconfirmed payloads excluded", async () => {
  const old: TopRatedBuildProgress = {
    version: 1,
    session: "2026-12-22",
    startedAt: "2026-12-22T22:00:00Z",
    cursor: "ZZZ",
    scanned: 99,
    missing: 0,
    rows: { GONE: ["Gone", 95, "2026-12-22", "2026-12-22"] },
  };
  const payloads: Record<string, RatingFullPayload> = {
    AAA: payload(91),
    STALE: payload(92, SESSION, SESSION, true),
    UNCONF: payload(93, SESSION, "2026-12-22"),
  };
  const step = await runTopRatedBuildStep({
    tickers: Object.keys(payloads),
    progress: old,
    session: SESSION,
    now: new Date("2026-12-23T22:35:00Z"),
    deadlineAt: Number.POSITIVE_INFINITY,
    payload: (k) => payloads[k] ?? null,
  });
  assert.equal(step.progress.scanned, 3);
  assert.deepEqual(Object.keys(step.summary!.rows), ["AAA"]);
});

test("strip rows: 1–2 on one row, 3+ balanced with the extra on top, max 10 per row", () => {
  const n = (k: number) => Array.from({ length: k }, (_, i) => i);
  assert.deepEqual(splitTopRatedRows(n(2)), [[0, 1], []]);
  assert.deepEqual(splitTopRatedRows(n(3)), [[0, 1], [2]]);
  assert.deepEqual(splitTopRatedRows(n(7)).map((r) => r.length), [4, 3]);
  assert.deepEqual(splitTopRatedRows(n(20)).map((r) => r.length), [10, 10]);
  assert.deepEqual(splitTopRatedRows(n(25)).map((r) => r.length), [10, 10]);
});

test("guards: coverage before a build, publish refusals, refusal back-off", async () => {
  const { topRatedCoverageGuard, topRatedPublishGuard, topRatedRefusalActive } = await import("./top-rated");
  assert.equal(topRatedCoverageGuard({ manifestsPresent: false, covered: 4280, indexed: 4280 }), "no_coverage");
  assert.equal(topRatedCoverageGuard({ manifestsPresent: true, covered: 0, indexed: 4280 }), "no_coverage");
  assert.equal(topRatedCoverageGuard({ manifestsPresent: true, covered: 3000, indexed: 4280 }), "incomplete_coverage");
  assert.equal(topRatedCoverageGuard({ manifestsPresent: true, covered: 4200, indexed: 4280 }), null);
  const s = (rows: Record<string, [string, number, string, string]>) => ({ version: 1 as const, builtAt: "", minScore: 70, rows });
  const ok = s({ A: ["A", 90, SESSION, SESSION] });
  assert.equal(topRatedPublishGuard(ok, { total: 0, missing: 0, target: SESSION }), "no_coverage");
  assert.equal(topRatedPublishGuard(ok, { total: 4280, missing: 87, target: SESSION }), "missing_payloads");
  assert.equal(topRatedPublishGuard(s({}), { total: 4280, missing: 0, target: SESSION }), "empty");
  assert.equal(topRatedPublishGuard(ok, { total: 4280, missing: 86, target: SESSION }), null);
  assert.equal(topRatedPublishGuard(s({ A: ["A", 90, "2026-12-22", "2026-12-22"] }), { total: 10, missing: 0, target: SESSION }), null, "one session behind ok");
  assert.equal(topRatedPublishGuard(s({ A: ["A", 90, "2026-12-19", "2026-12-19"] }), { total: 10, missing: 0, target: SESSION }), "stale_scores");
  assert.equal(topRatedPublishGuard(s({ A: ["A", 90, "2026-12-24", "2026-12-24"] }), { total: 10, missing: 0, target: SESSION }), "stale_scores", "future date");
  const refused: TopRatedBuildProgress = { version: 1, session: SESSION, startedAt: "", cursor: null, scanned: 0, missing: 0, rows: {}, refused: { reason: "empty", at: "2026-12-23T22:00:00Z" } };
  assert.equal(topRatedRefusalActive(refused, SESSION, new Date("2026-12-23T23:00:00Z")), true);
  assert.equal(topRatedRefusalActive(refused, SESSION, new Date("2026-12-24T04:01:00Z")), false);
  assert.equal(topRatedRefusalActive(refused, "2026-12-24", new Date("2026-12-23T23:00:00Z")), false);
});
