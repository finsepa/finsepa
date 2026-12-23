/**
 * Refresh runner against a temp data dir and a fake provider (no network).
 *   npx tsx --test lib/finsepa-rating/refresh-runner.test.ts
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import Module from "node:module";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

type Bars = { date: string; close: number }[];

const dir = mkdtempSync(path.join(os.tmpdir(), "finr-refresh-"));
const NOW = new Date("2026-12-22T15:03:00Z");
const archive = (closes: number[]) => ({
  dates: ["2026-12-11", "2026-12-14", "2026-12-15"],
  closes,
});
const good: Bars = [
  { date: "2026-12-12", close: 99 },
  { date: "2026-12-15", close: 100 },
  { date: "2026-12-16", close: 101 },
  { date: "2026-12-17", close: 102 },
  { date: "2026-12-18", close: 103 },
  { date: "2026-12-19", close: 103 },
  { date: "2026-12-21", close: 104 },
];

let runner: typeof import("./refresh-runner.server");
let server: typeof import("./refresh.server");

before(async () => {
  const load = (Module as unknown as { _load: (r: string, ...a: unknown[]) => unknown })._load;
  (Module as unknown as { _load: (r: string, ...a: unknown[]) => unknown })._load = (r, ...a) => (r === "server-only" ? {} : load(r, ...a));
  process.env.FINSEPA_RATING_DATA_DIR = dir;
  const tickers = ["AAA", "BBB", "CCC", "DDD"];
  mkdirSync(path.join(dir, "tickers"), { recursive: true });
  mkdirSync(path.join(dir, "current"), { recursive: true });
  writeFileSync(path.join(dir, "manifest.json"), JSON.stringify({ tickers }));
  for (const t of tickers) writeFileSync(path.join(dir, "tickers", `${t}.json`), JSON.stringify({ ticker: t, ...archive([98, 99, 100]) }));
  writeFileSync(
    path.join(dir, "current", "DDD.json"),
    JSON.stringify({ version: 1, ticker: "DDD", source: "eodhd_eod", refreshedAt: "x", dates: ["2026-12-16"], closes: [101] }),
  );
  server = await import("./refresh.server");
  runner = await import("./refresh-runner.server");
});

after(() => rmSync(dir, { recursive: true, force: true }));

const overlay = (t: string) => {
  const f = path.join(dir, "current", `${t}.json`);
  return existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")) as { dates: string[]; closes: number[] }) : null;
};

test("refresh writes valid sessions, keeps data on provider errors, skips current tickers", async () => {
  let calls = 0;
  const { summary, results } = await server.refreshRatingCloses({
    now: NOW,
    sleep: async () => {},
    fetchBars: async (t) => {
      calls++;
      if (t === "AAA") return good;
      if (t === "BBB") return good.map((b) => ({ ...b, close: b.close / 4 })); // split after archive cut
      if (t === "CCC") return null; // delisted / provider down
      return null;
    },
  });
  assert.equal(summary.target, "2026-12-21");
  assert.deepEqual(overlay("AAA")?.dates, ["2026-12-16", "2026-12-17", "2026-12-18", "2026-12-21"]);
  assert.equal(overlay("BBB"), null);
  assert.equal(results.find((r) => r.ticker === "BBB")?.note, "basis_mismatch,no_new_sessions");
  assert.equal(overlay("CCC"), null);
  assert.deepEqual(overlay("DDD")?.dates, ["2026-12-16"], "existing overlay kept when provider fails");
  assert.equal(results.find((r) => r.ticker === "CCC")?.note, "provider_empty");
  assert.equal(calls, 1 + 1 + 2 + 2, "one retry per empty response");
});

test("runner is idempotent and backs off failing tickers for the same target", async () => {
  rmSync(path.join(dir, "refresh-state.json"), { force: true });
  const first = await runner.runRatingCatchUp({ trigger: "test", now: NOW, tickers: ["AAA"] });
  assert.equal(first.status, "up_to_date");

  const state = runner.loadRefreshState();
  state.errors.BBB = { target: "2026-12-21", at: NOW.toISOString(), note: "basis_mismatch" };
  writeFileSync(path.join(dir, "refresh-state.json"), JSON.stringify(state));
  const behind = runner.tickersBehind("2026-12-21", runner.loadRefreshState(), NOW);
  assert.deepEqual(behind, ["CCC", "DDD"]);
  const later = runner.tickersBehind("2026-12-21", runner.loadRefreshState(), new Date(NOW.getTime() + runner.ERROR_RETRY_MS + 1));
  assert.deepEqual(later, ["BBB", "CCC", "DDD"]);
});

test("runner refuses to run while another process holds the lock", async () => {
  writeFileSync(path.join(dir, ".refresh.lock"), JSON.stringify({ pid: 1, at: NOW.toISOString() }));
  assert.deepEqual(await runner.runRatingCatchUp({ trigger: "test", now: NOW }), { status: "locked" });
  const stale = new Date(NOW.getTime() + 21 * 60_000);
  const out = await runner.runRatingCatchUp({ trigger: "test", now: stale, tickers: ["AAA"] });
  assert.equal(out.status, "up_to_date");
  assert.equal(existsSync(path.join(dir, ".refresh.lock")), false);
});

test("max call cap stops the run without touching remaining tickers", async () => {
  let calls = 0;
  const { summary } = await server.refreshRatingCloses({
    now: NOW,
    tickers: ["BBB", "CCC"],
    maxCalls: 1,
    concurrency: 1,
    sleep: async () => {},
    fetchBars: async () => {
      calls++;
      return null;
    },
  });
  assert.equal(calls, 1);
  assert.equal(summary.aborted, "max_calls");
  assert.equal(summary.skipped, 2);
});
