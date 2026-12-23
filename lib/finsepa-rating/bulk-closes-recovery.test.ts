/**
 * Bulk close edge cases: an empty or not-ready bulk day keeps per-ticker calls under the fallback
 * cap and still reports the bulk credits spent; a ticker absent from a cached (immutable) bulk day
 * recovers through one bounded per-ticker EOD call after its backoff. Temp data dir, no network.
 *   npx tsx --test lib/finsepa-rating/bulk-closes-recovery.test.ts
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import Module from "node:module";
import os from "node:os";
import path from "node:path";
import { after, before, beforeEach, test } from "node:test";

const NOW = new Date("2026-12-23T15:03:00Z"); // target 2026-12-22
const TICKERS = Array.from({ length: 10 }, (_, i) => `T${String.fromCharCode(65 + i)}`);
const MIN = 60_000;
const at = (min: number) => new Date(NOW.getTime() + min * MIN);

let dir = "";
const dirs: string[] = [];
let runner: typeof import("./refresh-runner.server");

function freshDir() {
  dir = mkdtempSync(path.join(os.tmpdir(), "finr-bulk-recovery-"));
  dirs.push(dir);
  process.env.FINSEPA_RATING_DATA_DIR = dir;
  mkdirSync(path.join(dir, "tickers"), { recursive: true });
  mkdirSync(path.join(dir, "current"), { recursive: true });
  writeFileSync(path.join(dir, "manifest.json"), JSON.stringify({ tickers: TICKERS }));
  for (const t of TICKERS) {
    writeFileSync(path.join(dir, "tickers", `${t}.json`), JSON.stringify({ ticker: t, dates: ["2026-12-18", "2026-12-21"], closes: [99, 100] }));
  }
}

before(async () => {
  const load = (Module as unknown as { _load: (r: string, ...a: unknown[]) => unknown })._load;
  (Module as unknown as { _load: (r: string, ...a: unknown[]) => unknown })._load = (r, ...a) => (r === "server-only" ? {} : load(r, ...a));
  freshDir();
  runner = await import("./refresh-runner.server");
});
beforeEach(freshDir);
after(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const overlay = (t: string) => {
  const f = path.join(dir, "current", `${t}.json`);
  return existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")) as { dates: string[]; closes: number[] }) : null;
};

type Counter = { calls: number; credits: number };
const bulkFetcher = (rowsFor: (date: string) => Record<string, unknown>[] | null) => {
  const calls: string[] = [];
  const fn = async (date: string, counter: Counter) => {
    calls.push(date);
    counter.calls++;
    counter.credits += 100;
    return rowsFor(date);
  };
  return { calls, fn };
};
const tickerFetcher = (barsFor: (t: string) => { date: string; close: number }[] | null) => {
  const calls: string[] = [];
  const fn = async (t: string) => {
    calls.push(t);
    return barsFor(t);
  };
  return { calls, fn };
};
const rows = (date: string, tickers: readonly string[], close = 101) => tickers.map((code) => ({ code, date, close, adjusted_close: close }));

for (const [label, rowsFor] of [
  ["empty", () => []],
  ["failed", () => null],
  ["not ready (below coverage)", (d: string) => rows(d, TICKERS.slice(0, 2))],
] as const) {
  test(`bulk ${label}: per-ticker calls stay under the fallback cap and bulk credits are reported`, async () => {
    const bulk = bulkFetcher(rowsFor);
    const eod = tickerFetcher(() => [
      { date: "2026-12-21", close: 100 },
      { date: "2026-12-22", close: 101 },
    ]);
    const out = await runner.runRatingCatchUp({ trigger: "test", now: NOW, bulk: true, maxFallback: 3, fetchBulkRows: bulk.fn, fetchBars: eod.fn });
    assert.equal(out.status, "ran");
    if (out.status !== "ran") return;
    assert.deepEqual(bulk.calls, ["2026-12-21", "2026-12-22"]);
    assert.equal(out.summary.bulkCalls, 2);
    assert.equal(out.summary.bulkCredits, 200, "credits of untrusted bulk responses are still reported");
    assert.equal(out.summary.bulkDays, 0);
    assert.equal(eod.calls.length, 3, "fallback cap, not maxCalls, bounds per-ticker calls");
    assert.equal(out.summary.fallbackCalls, 3);
    assert.equal(out.results.filter((r) => /fallback_cap/.test(r.note ?? "")).length, 7);
    const log = readFileSync(path.join(dir, "refresh-log.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(log.at(-1).bulkCredits, 200, "spend is in the run log");

    // Within the bulk retry window: no new bulk call, still capped.
    const again = await runner.runRatingCatchUp({ trigger: "test", now: at(5), bulk: true, maxFallback: 3, fetchBulkRows: bulk.fn, fetchBars: eod.fn });
    assert.equal(again.status, "ran");
    if (again.status !== "ran") return;
    assert.equal(bulk.calls.length, 2);
    assert.equal(again.summary.bulkCredits, 0);
    assert.equal(eod.calls.length, 6);
  });
}

test("ticker absent from a cached bulk day recovers via one per-ticker EOD call after backoff", async () => {
  const present = TICKERS.filter((t) => t !== "TJ");
  const bulk = bulkFetcher((d) => (d === "2026-12-22" ? rows(d, present) : rows(d, TICKERS, 100)));
  let tjHasBar = false;
  const eod = tickerFetcher((t) =>
    t === "TJ"
      ? [{ date: "2026-12-21", close: 100 }, ...(tjHasBar ? [{ date: "2026-12-22", close: 100.5 }] : [])]
      : null,
  );
  const run = (min: number, maxFallback = 3) =>
    runner.runRatingCatchUp({ trigger: "test", now: at(min), bulk: true, maxFallback, fetchBulkRows: bulk.fn, fetchBars: eod.fn });

  const first = await run(0);
  assert.equal(first.status, "ran");
  assert.deepEqual(eod.calls, [], "first miss: back off, no call");
  assert.equal(runner.loadRefreshState().behind?.TJ?.polls, 1);

  const early = await run(5);
  assert.equal(early.status, "up_to_date", "TJ still in backoff; everyone else current");
  assert.deepEqual(eod.calls, []);

  // Backoff over, provider still has no 12-22 bar: one call, longer backoff.
  const retry = await run(16);
  assert.equal(retry.status, "ran");
  assert.deepEqual(eod.calls, ["TJ"]);
  assert.equal(bulk.calls.length, 2, "cached bulk days reused, no new bulk credits");
  assert.equal(runner.loadRefreshState().behind?.TJ?.polls, 2);
  assert.equal((await run(16 + 20)).status, "up_to_date", "30 min backoff after the second miss");

  // Fallback cap still applies to these retries.
  const capped = await run(16 + 31, 0);
  assert.equal(capped.status, "ran");
  assert.deepEqual(eod.calls, ["TJ"]);
  if (capped.status === "ran") assert.match(capped.results.find((r) => r.ticker === "TJ")!.note!, /fallback_cap/);

  tjHasBar = true;
  const recovered = await run(16 + 32);
  assert.equal(recovered.status, "ran");
  assert.deepEqual(eod.calls, ["TJ", "TJ"]);
  assert.deepEqual(overlay("TJ")?.dates, ["2026-12-22"]);
  assert.deepEqual(overlay("TJ")?.closes, [100.5]);
  assert.equal(runner.loadRefreshState().behind?.TJ, undefined);
  assert.equal((await run(16 + 33)).status, "up_to_date");
});
