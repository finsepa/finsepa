/**
 * Bulk daily closes (one exchange-wide call per session) + per-ticker fallback, provider-behind
 * backoff and verified jump exemptions. Temp data dir, fake provider (no network).
 *   npx tsx --test lib/finsepa-rating/bulk-closes.test.ts
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import Module from "node:module";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

import { BULK_DIRECT_MAX_MOVE, bulkDayFromRows, bulkDayReady, bulkRefreshBars, bulkSessionsNeeded, type BulkCloseDay } from "./bulk-closes";
import { acceptRefreshBars, corroborateJump } from "./refresh";

const dir = mkdtempSync(path.join(os.tmpdir(), "finr-bulk-closes-"));
const NOW = new Date("2026-12-23T15:03:00Z"); // target 2026-12-22
const TICKERS = ["AAA", "BBB", "CCC", "DDD", "EEE", "FFF", "GGG", "HHH", "III", "JJJ"];

const day = (date: string, closes: Record<string, number>): BulkCloseDay => ({ version: 1, date, fetchedAt: NOW.toISOString(), listed: 9000, closes });

let runner: typeof import("./refresh-runner.server");

before(async () => {
  const load = (Module as unknown as { _load: (r: string, ...a: unknown[]) => unknown })._load;
  (Module as unknown as { _load: (r: string, ...a: unknown[]) => unknown })._load = (r, ...a) => (r === "server-only" ? {} : load(r, ...a));
  process.env.FINSEPA_RATING_DATA_DIR = dir;
  mkdirSync(path.join(dir, "tickers"), { recursive: true });
  mkdirSync(path.join(dir, "current"), { recursive: true });
  writeFileSync(path.join(dir, "manifest.json"), JSON.stringify({ tickers: TICKERS }));
  for (const t of TICKERS) {
    writeFileSync(path.join(dir, "tickers", `${t}.json`), JSON.stringify({ ticker: t, dates: ["2026-12-18", "2026-12-21"], closes: [99, 100] }));
  }
  runner = await import("./refresh-runner.server");
});

after(() => rmSync(dir, { recursive: true, force: true }));

const overlay = (t: string) => {
  const f = path.join(dir, "current", `${t}.json`);
  return existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")) as { dates: string[]; closes: number[] }) : null;
};

test("bulk rows keep only covered tickers' adjusted closes for the requested session", () => {
  const d = bulkDayFromRows(
    "2026-12-22",
    [
      { code: "AAA", date: "2026-12-22", close: 11, adjusted_close: 10.5, volume: 5 },
      { code: "brk-b", date: "2026-12-22", close: 1, adjusted_close: 1 },
      { code: "ZZZ", date: "2026-12-22", close: 3, adjusted_close: 3 },
      { code: "BBB", date: "2026-12-19", close: 3, adjusted_close: 3 },
      { code: "CCC", date: "2026-12-22", close: 0, adjusted_close: 0 },
    ],
    new Set(["AAA", "BRK-B", "BBB", "CCC"]),
    NOW,
  );
  assert.deepEqual(d.closes, { AAA: 10.5, "BRK-B": 1 });
  assert.equal(d.listed, 4);
  assert.equal(bulkDayReady(d, 4), false, "2 of 4 covered is below the 80% readiness bar");
  assert.equal(bulkDayReady(d, 2), true);
});

test("bulk bars: anchored on stored close; drift, large moves and missing days fall back", () => {
  const days = new Map([
    ["2026-12-21", day("2026-12-21", { AAA: 100, BBB: 110, CCC: 100, DDD: 100 })],
    ["2026-12-22", day("2026-12-22", { AAA: 101, BBB: 112, CCC: 150 })],
  ]);
  const base = { storedLast: "2026-12-21", storedLastClose: 100, target: "2026-12-22", days };
  assert.deepEqual(bulkRefreshBars({ ...base, ticker: "AAA" }), {
    status: "bars",
    bars: [
      { date: "2026-12-21", close: 100 },
      { date: "2026-12-22", close: 101 },
    ],
  });
  assert.deepEqual(bulkRefreshBars({ ...base, ticker: "BBB" }), { status: "fallback", date: "2026-12-21", reason: "basis_drift" });
  assert.deepEqual(bulkRefreshBars({ ...base, ticker: "CCC" }), { status: "fallback", date: "2026-12-22", reason: "large_move" });
  assert.deepEqual(bulkRefreshBars({ ...base, ticker: "DDD" }), { status: "absent", date: "2026-12-22" });
  assert.deepEqual(bulkRefreshBars({ ...base, ticker: "EEE" }), { status: "fallback", date: "2026-12-21", reason: "basis_unverified" });
  assert.deepEqual(bulkRefreshBars({ ...base, storedLast: "2026-12-18", ticker: "AAA" }), { status: "no_bulk_day", date: "2026-12-18" }, "anchor day required");
  const gap = new Map([...days, ["2026-12-17", day("2026-12-17", { AAA: 100 })]]);
  assert.deepEqual(bulkRefreshBars({ ...base, days: gap, storedLast: "2026-12-17", ticker: "AAA" }), { status: "no_bulk_day", date: "2026-12-18" });
  assert.ok(BULK_DIRECT_MAX_MOVE < 0.35, "bulk direct path is stricter than the refresh jump limit");
});

test("bulk sessions needed are bounded to the keep window", () => {
  assert.deepEqual(bulkSessionsNeeded(["2026-12-21", "2026-12-18"], "2026-12-22"), ["2026-12-18", "2026-12-21", "2026-12-22"]);
  assert.equal(bulkSessionsNeeded(["2026-10-01"], "2026-12-22").length, 7);
  assert.deepEqual(bulkSessionsNeeded([], "2026-12-22"), []);
});

test("verified jump exemption applies only to that session and matching close", () => {
  const bars = [
    { date: "2026-12-21", close: 100 },
    { date: "2026-12-22", close: 150 },
  ];
  const base = { archiveLastDate: "2026-12-21", archiveLastClose: 100, bars, now: NOW, through: "2026-12-22" };
  assert.equal(acceptRefreshBars(base).rejected, "jump_2026-12-22");
  const ok = acceptRefreshBars({ ...base, verifiedJumps: new Map([["2026-12-22", 150.2]]) });
  assert.equal(ok.rejected, null);
  assert.ok(ok.notes.includes("verified_jump_2026-12-22"));
  assert.equal(acceptRefreshBars({ ...base, verifiedJumps: new Map([["2026-12-22", 140]]) }).rejected, "jump_2026-12-22");
  assert.equal(acceptRefreshBars({ ...base, verifiedJumps: new Map([["2026-12-19", 150]]) }).rejected, "jump_2026-12-22");
});

test("jump corroboration needs no split, agreeing sources, confirming volume, no collapse", () => {
  const e = { splitsInWindow: 0, volumeRatio: 50, bulkClose: 0.7936, perTickerClose: 0.7936, close: 0.7936, prevClose: 0.586 };
  assert.equal(corroborateJump(e), null);
  assert.equal(corroborateJump({ ...e, splitsInWindow: 1 }), "split_in_window");
  assert.equal(corroborateJump({ ...e, bulkClose: null }), "no_bulk_close");
  assert.equal(corroborateJump({ ...e, bulkClose: 0.75 }), "sources_disagree");
  assert.equal(corroborateJump({ ...e, volumeRatio: 1.2 }), "volume_not_confirming");
  assert.equal(corroborateJump({ ...e, close: 0.01, bulkClose: 0.01, perTickerClose: 0.01, prevClose: 0.35 }), "collapse_unverifiable");
});

test("catch-up: one bulk call serves all tickers, bounded per-ticker fallback, behind backoff", async () => {
  const bulkCalls: string[] = [];
  const tickerCalls: string[] = [];
  const closes22: Record<string, number> = {};
  for (const t of TICKERS) closes22[t] = 101;
  delete closes22.III; // no trade yet
  closes22.HHH = 120; // >10% move → per-ticker fallback
  closes22.JJJ = 125;
  const rows = (date: string) =>
    Object.entries(date === "2026-12-22" ? closes22 : Object.fromEntries(TICKERS.map((t) => [t, 100]))).map(([code, c]) => ({ code, date, close: c, adjusted_close: c }));
  const fetchBulkRows = async (date: string, counter: { calls: number; credits: number }) => {
    bulkCalls.push(date);
    counter.calls++;
    counter.credits += 100;
    return rows(date);
  };
  const fetchBars = async (t: string) => {
    tickerCalls.push(t);
    return [
      { date: "2026-12-21", close: 100 },
      { date: "2026-12-22", close: t === "HHH" ? 120 : 125 },
    ];
  };
  const out = await runner.runRatingCatchUp({ trigger: "test", now: NOW, bulk: true, maxFallback: 1, fetchBulkRows, fetchBars });
  assert.equal(out.status, "ran");
  if (out.status !== "ran") return;
  assert.deepEqual(bulkCalls, ["2026-12-21", "2026-12-22"], "anchor session fetched once, then the new session");
  assert.equal(out.summary.bulkCredits, 200);
  assert.equal(out.summary.viaBulk, 7);
  assert.deepEqual(tickerCalls, ["HHH"], "fallback bounded to maxFallback=1");
  assert.deepEqual(overlay("AAA"), { ...overlay("AAA")!, dates: ["2026-12-22"], closes: [101] });
  assert.deepEqual(overlay("HHH")?.closes, [120], "fallback appended via per-ticker adjusted series");
  assert.equal(overlay("III"), null);
  assert.equal(overlay("JJJ"), null, "beyond fallback cap: untouched, retried next run");
  assert.match(out.results.find((r) => r.ticker === "JJJ")!.note!, /fallback_cap/);

  const state = runner.loadRefreshState();
  assert.equal(state.behind?.III?.polls, 1);
  assert.ok(existsSync(path.join(dir, "bulk-closes", "2026-12-22.json")));

  // 5 minutes later: III in backoff, JJJ retried via fallback, no second bulk call.
  const later = await runner.runRatingCatchUp({
    trigger: "test",
    now: new Date(NOW.getTime() + 5 * 60_000),
    bulk: true,
    maxFallback: 1,
    fetchBulkRows,
    fetchBars,
  });
  assert.equal(later.status, "ran");
  assert.deepEqual(bulkCalls, ["2026-12-21", "2026-12-22"], "bulk days reused from disk");
  assert.deepEqual(tickerCalls, ["HHH", "JJJ"]);
  if (later.status === "ran") assert.ok(!later.results.some((r) => r.ticker === "III"), "behind ticker backed off");
  assert.equal(runner.behindBackoffMs(1), 15 * 60_000);
  assert.equal(runner.behindBackoffMs(3), 60 * 60_000);
  assert.equal(runner.behindBackoffMs(20), 6 * 60 * 60_000);
});

test("low-coverage bulk day is not trusted and retried only after the bulk backoff", async () => {
  const state = { version: 1 as const, lastRun: null, errors: {} };
  let calls = 0;
  const fetchRows = async () => {
    calls++;
    return [{ code: "AAA", date: "2026-12-24", adjusted_close: 1 }];
  };
  const covered = new Set(TICKERS);
  const counter = { calls: 0, credits: 0 };
  const a = await runner.ensureBulkCloseDays({ sessions: ["2026-12-24"], covered, state, now: NOW, fetchRows, counter });
  assert.equal(a.has("2026-12-24"), false);
  await runner.ensureBulkCloseDays({ sessions: ["2026-12-24"], covered, state, now: new Date(NOW.getTime() + 60_000), fetchRows, counter });
  assert.equal(calls, 1, "within 30 min backoff");
  await runner.ensureBulkCloseDays({ sessions: ["2026-12-24"], covered, state, now: new Date(NOW.getTime() + 31 * 60_000), fetchRows, counter });
  assert.equal(calls, 2);
});
