/**
 * Top rated stocks: ranking (Strong Buy first, Buy fill to 20, score then ticker), latest valid
 * confirmed score only (stale / unrated / unconfirmed / obsolete / uncovered excluded), the plan
 * gate (401, Free samples only, Pro all; plan before data), and the compact batch read (local file;
 * storage pulls only the manifests, close index and summary — no per-stock objects, no vendor).
 *   npx tsx --test lib/finsepa-rating/top-rated.test.ts
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import Module from "node:module";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { gzipSync } from "node:zlib";

import {
  isSummaryRowObsolete,
  selectTopRated,
  summarizeRatingPayload,
  TOP_RATED_LIMIT,
  type TopRatedSummary,
  type TopRatedSummaryRow,
} from "./top-rated";
import { handleTopRatedRequest, type TopRatedHandlerDeps, type TopRatedResponse } from "./top-rated-handler";
import type { RatingFullPayload } from "./types";

const CLOSE = "2026-12-22";
const row = (score: number, name = "Co", scored = CLOSE, close = CLOSE): TopRatedSummaryRow => [name, score, scored, close];
const summary = (rows: Record<string, TopRatedSummaryRow>): TopRatedSummary => ({ version: 1, builtAt: "2026-12-23T00:00:00Z", minScore: 70, rows });

test("Strong Buy first, then Buy fills up to 20; score desc then ticker; ranks 1..n", () => {
  const rows: Record<string, TopRatedSummaryRow> = {};
  for (let i = 0; i < 6; i++) rows[`S${i}`] = row(85 + (i % 3));
  for (let i = 0; i < 30; i++) rows[`B${String(i).padStart(2, "0")}`] = row(70 + (i % 15));
  rows.LOW = row(69);
  rows.ZZZ = row(93);
  rows.AAA = row(93);
  const items = selectTopRated(summary(rows));
  assert.equal(items.length, TOP_RATED_LIMIT);
  assert.deepEqual(items.map((i) => i.rank), Array.from({ length: 20 }, (_, i) => i + 1));
  assert.deepEqual(items.slice(0, 2).map((i) => i.ticker), ["AAA", "ZZZ"], "tie broken by ticker");
  const strong = items.filter((i) => i.score >= 85);
  assert.equal(strong.length, 8, "every Strong Buy before any Buy");
  assert.ok(items.slice(0, 8).every((i) => i.zone === "excellent"));
  assert.ok(items.slice(8).every((i) => i.zone === "strong" && i.score >= 70 && i.score < 85));
  for (let i = 1; i < items.length; i++) {
    const a = items[i - 1]!;
    const b = items[i]!;
    assert.ok(a.score > b.score || (a.score === b.score && a.ticker < b.ticker), `${a.ticker} before ${b.ticker}`);
  }
  assert.ok(!items.some((i) => i.ticker === "LOW"));
});

test("fewer than 20 qualifying: all of them, no Hold/Sell padding", () => {
  const items = selectTopRated(summary({ A: row(90), B: row(72), C: row(55), D: row(10) }));
  assert.deepEqual(items.map((i) => [i.rank, i.ticker, i.score]), [[1, "A", 90], [2, "B", 72]]);
  assert.deepEqual(selectTopRated(null), []);
  assert.deepEqual(selectTopRated(summary({})), []);
});

test("latest valid confirmed score only: invalid, unconfirmed, uncovered and obsolete rows are excluded", () => {
  const s = summary({
    OK: row(88),
    UNCONF: row(95, "x", "2026-12-19", CLOSE),
    FRACT: ["x", 90.5, CLOSE, CLOSE] as TopRatedSummaryRow,
    BADDATE: row(91, "x", "12/22/2026", "12/22/2026"),
    GONE: row(97),
    OLD: row(96),
    ONELAG: row(80),
  });
  const latest: Record<string, string> = { OK: CLOSE, OLD: "2026-12-29", ONELAG: "2026-12-23" };
  const items = selectTopRated(s, { isCovered: (t) => t !== "GONE", latestClose: (t) => latest[t] ?? null });
  assert.deepEqual(items.map((i) => i.ticker), ["OK", "ONELAG"]);
  assert.equal(isSummaryRowObsolete(row(90), "2026-12-23"), false, "one newer session tolerated");
  assert.equal(isSummaryRowObsolete(row(90), "2026-12-24"), true, "two newer sessions = obsolete");
  assert.equal(isSummaryRowObsolete(row(90), null), false);
});

const payload = (over: Partial<RatingFullPayload> & { score?: number | null; stale?: boolean; scored?: string | null }): RatingFullPayload =>
  ({
    access: "full",
    ticker: "X",
    name: "X Corp",
    asOf: { close: CLOSE, closeSource: "provider", fundamentalsMonth: "2026-11-28", lastFiling: null, stale: over.stale ?? false, scored: over.scored === undefined ? CLOSE : over.scored },
    current: over.score === null ? null : ({ score: over.score ?? 88 } as RatingFullPayload["current"]),
  }) as RatingFullPayload;

test("summary rows come from the displayed confirmed score at the latest close", () => {
  assert.deepEqual(summarizeRatingPayload(payload({})), ["X Corp", 88, CLOSE, CLOSE]);
  assert.equal(summarizeRatingPayload(payload({ score: null })), null, "unrated");
  assert.equal(summarizeRatingPayload(payload({ stale: true })), null, "stale / obsolete");
  assert.equal(summarizeRatingPayload(payload({ scored: "2026-12-19" })), null, "not scored at latest close");
  assert.equal(summarizeRatingPayload(payload({ score: 69 })), null, "below Buy");
  assert.equal(summarizeRatingPayload(null), null);
});

const GATE_SUMMARY = summary({ MSFT: row(86, "Microsoft"), AAPL: row(90, "Apple"), GOOGL: row(71, "Alphabet"), META: row(60, "Meta") });

function deps(opts: { viewer?: boolean; pro?: boolean; fail?: boolean }) {
  const order: string[] = [];
  const d: TopRatedHandlerDeps = {
    resolveViewer: async () => {
      order.push("viewer");
      return opts.viewer === false ? null : { userId: "u1" };
    },
    resolveIsPro: async () => {
      order.push("plan");
      return !!opts.pro;
    },
    loadSummary: async () => {
      order.push("data");
      if (opts.fail) throw new Error("rating_storage_get_500");
      return { summary: GATE_SUMMARY };
    },
  };
  return { d, order };
}

function assertPrivate(res: Response) {
  assert.equal(res.headers.get("cache-control"), "private, no-store, max-age=0");
  assert.match(res.headers.get("vary") ?? "", /Authorization/);
}

test("signed out: 401, no rating data read", async () => {
  const { d, order } = deps({ viewer: false });
  const res = await handleTopRatedRequest(d);
  assert.equal(res.status, 401);
  assertPrivate(res);
  assert.deepEqual(order, ["viewer"]);
});

test("Pro: every covered stock; Free: sample tickers only (ranked among themselves); plan before data", async () => {
  const pro = deps({ pro: true });
  const proRes = await handleTopRatedRequest(pro.d);
  assert.equal(proRes.status, 200);
  assertPrivate(proRes);
  const proBody = (await proRes.json()) as TopRatedResponse;
  assert.equal(proBody.access, "full");
  assert.deepEqual(proBody.items.map((i) => i.ticker), ["AAPL", "MSFT", "GOOGL"]);
  assert.equal(proBody.asOf, CLOSE);
  assert.deepEqual(pro.order, ["viewer", "plan", "data"]);

  const free = deps({ pro: false });
  const freeBody = (await (await handleTopRatedRequest(free.d)).json()) as TopRatedResponse;
  assert.equal(freeBody.access, "free");
  assert.deepEqual(freeBody.items.map((i) => [i.rank, i.ticker]), [[1, "MSFT"], [2, "GOOGL"]]);
  assert.ok(!JSON.stringify(freeBody).includes("AAPL"), "no locked ticker leaks to Free");
  assert.deepEqual(free.order, ["viewer", "plan", "data"]);
});

test("storage failure: 503 without data", async () => {
  const res = await handleTopRatedRequest(deps({ pro: true, fail: true }).d);
  assert.equal(res.status, 503);
  assert.deepEqual(Object.keys(await res.json()), ["error"]);
});

// ── Compact batch read (local file and private storage) ──────────────────────────────────────

const tmp = mkdtempSync(path.join(os.tmpdir(), "finr-top-rated-"));
after(() => rmSync(tmp, { recursive: true, force: true }));

function seedDataDir(dir: string): Record<string, string> {
  const files: Record<string, string> = {
    "manifest.json": JSON.stringify({ version: 1, tickers: ["AAPL", "MSFT", "OLD"], importedAt: "", source: {}, calendar: {}, lastClose: CLOSE, parity: {} }),
    "provider/manifest.json": JSON.stringify({ version: 1, entries: {} }),
    "supplement/manifest.json": JSON.stringify({ version: 1, tickers: [] }),
    "index/ratings.json": JSON.stringify({
      version: 1,
      builtAt: "",
      tickers: { AAPL: [CLOSE, 1, "2026-11-30", 1, null, null], MSFT: ["2026-11-30", 1, "2026-11-30", 1, CLOSE, 1], OLD: ["2026-11-30", 1, "2026-11-30", 1, "2026-12-30", 1] },
    }),
    "index/top-rated.json": JSON.stringify(summary({ AAPL: row(90, "Apple"), MSFT: row(86, "Microsoft"), OLD: row(99, "Old"), UNCOVERED: row(98, "Gone") })),
  };
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    writeFileSync(path.join(dir, rel), body);
  }
  return files;
}

async function loadServer() {
  const load = (Module as unknown as { _load: (r: string, ...a: unknown[]) => unknown })._load;
  (Module as unknown as { _load: (r: string, ...a: unknown[]) => unknown })._load = (r, ...a) => (r === "server-only" ? {} : load(r, ...a));
  return import("./top-rated.server");
}

test("local: one compact file read, covered + latest-close filters, zero network", async () => {
  const dir = path.join(tmp, "local");
  seedDataDir(dir);
  Object.assign(process.env, { FINSEPA_RATING_STORAGE: "local", FINSEPA_RATING_DATA_DIR: dir });
  const realFetch = globalThis.fetch;
  let fetches = 0;
  globalThis.fetch = (async () => {
    fetches++;
    throw new Error("no network");
  }) as typeof fetch;
  try {
    const server = await loadServer();
    const loaded = await server.loadTopRatedSummaryForApi();
    const items = selectTopRated(loaded.summary, { isCovered: loaded.isCovered, latestClose: loaded.latestClose });
    assert.deepEqual(items.map((i) => i.ticker), ["AAPL", "MSFT"], "uncovered and obsolete dropped");
    assert.equal(fetches, 0);
    assert.ok(readFileSync(server.topRatedSummaryFile(), "utf8").length < 1000);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("storage: pulls only manifests, close index and summary (no per-stock objects, no vendor host)", async () => {
  const src = path.join(tmp, "src");
  const files = seedDataDir(src);
  const calls: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    calls.push(url.host + url.pathname);
    const m = url.pathname.match(/^\/storage\/v1\/object\/finsepa-rating\/v2\/(.+)\.gz$/);
    const rel = m ? decodeURIComponent(m[1]!) : null;
    if (url.host !== "fake.supabase.test" || !rel || !(rel in files)) return new Response('{"statusCode":"404"}', { status: 400 });
    return new Response(new Uint8Array(gzipSync(Buffer.from(files[rel]!))), { status: 200, headers: { etag: `"${rel}"` } });
  }) as typeof fetch;
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.test",
    SUPABASE_SERVICE_ROLE_KEY: "test-only-key",
    TMPDIR: path.join(tmp, "os-tmp"),
    FINSEPA_RATING_STORAGE: "supabase",
  });
  delete process.env.FINSEPA_RATING_DATA_DIR;
  mkdirSync(process.env.TMPDIR!, { recursive: true });
  try {
    const server = await loadServer();
    const loaded = await server.loadTopRatedSummaryForApi();
    const items = selectTopRated(loaded.summary, { isCovered: loaded.isCovered, latestClose: loaded.latestClose });
    assert.deepEqual(items.map((i) => i.ticker), ["AAPL", "MSFT"]);
    assert.ok(calls.length > 0 && calls.length <= server.TOP_RATED_STORAGE_OBJECTS.length, `one batch: ${calls.length}`);
    assert.ok(calls.every((c) => c.startsWith("fake.supabase.test/storage/v1/object/finsepa-rating/v2/")), "storage host only");
    assert.ok(!calls.some((c) => /\/v2\/(tickers|current|history|provider\/tickers|supplement\/tickers)\//.test(c)), "no per-stock objects");
    // Warm instance inside the mirror TTL: no further reads.
    await server.loadTopRatedSummaryForApi();
    assert.equal(calls.length, server.TOP_RATED_STORAGE_OBJECTS.length);
  } finally {
    globalThis.fetch = realFetch;
  }
});
