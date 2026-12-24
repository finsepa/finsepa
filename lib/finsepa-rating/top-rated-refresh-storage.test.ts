/**
 * Top rated scheduled refresh against a fake private bucket (no network, no provider): publishes a
 * summary dated by the actual score dates for the latest completed session, writes only the summary
 * and its progress object (plus the shared jobs lock), and never replaces a valid summary when
 * coverage is missing / truncated, payloads are unreadable, or scores are out of date.
 *   npx tsx --test lib/finsepa-rating/top-rated-refresh-storage.test.ts
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import Module from "node:module";
import os from "node:os";
import path from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { gunzipSync, gzipSync } from "node:zlib";

import { latestCompletedSession } from "./sessions";
import type { TopRatedSummary } from "./top-rated";
import type { RatingFullPayload } from "./types";

const NOW = new Date("2026-12-24T04:00:00Z");
const TARGET = latestCompletedSession(NOW);
const PREV_SESSION = "2026-12-22";
const TICKERS = Array.from({ length: 40 }, (_, i) => `T${String(i).padStart(2, "0")}`);
const ALLOWED_WRITES = new Set(["index/top-rated.json", "index/top-rated-build.json", "locks/jobs.json"]);

const tmp = mkdtempSync(path.join(os.tmpdir(), "finr-top-rated-refresh-"));
after(() => rmSync(tmp, { recursive: true, force: true }));

let bucket = new Map<string, string>();
let writes: string[] = [];
let etagSeq = 0;
const realFetch = globalThis.fetch;

function previousSummary(): TopRatedSummary {
  return {
    version: 1,
    builtAt: "2026-12-22T23:00:00Z",
    minScore: 70,
    session: PREV_SESSION,
    asOf: PREV_SESSION,
    rows: { T01: ["Prev", 90, PREV_SESSION, PREV_SESSION] },
  };
}

function seed(opts: { archiveManifest?: boolean; manifestTickers?: string[]; summary?: TopRatedSummary | null } = {}) {
  bucket = new Map();
  writes = [];
  const put = (rel: string, v: unknown) => bucket.set(rel, JSON.stringify(v));
  put("control/writer.json", { writer: "production", since: "2026-12-01" });
  if (opts.archiveManifest !== false) put("manifest.json", { version: 1, tickers: opts.manifestTickers ?? TICKERS, importedAt: "", source: {}, calendar: {}, lastClose: TARGET, parity: {} });
  put("provider/manifest.json", { version: 1, entries: {} });
  put("supplement/manifest.json", { version: 1, tickers: [] });
  put("index/ratings.json", {
    version: 1,
    builtAt: "",
    tickers: Object.fromEntries(TICKERS.map((t) => [t, [PREV_SESSION, 1, "2026-11-30", 1, TARGET, 1]])),
  });
  if (opts.summary !== null) put("index/top-rated.json", opts.summary ?? previousSummary());
}

function relOf(url: URL): string | null {
  const m = url.pathname.match(/^\/storage\/v1\/object\/finsepa-rating\/v2\/(.+)\.gz$/);
  return m ? decodeURIComponent(m[1]!) : null;
}

before(() => {
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    assert.equal(url.host, "fake.supabase.test", "storage host only");
    const method = init?.method ?? "GET";
    if (method === "DELETE") {
      const { prefixes } = JSON.parse(String(init!.body)) as { prefixes: string[] };
      for (const p of prefixes) {
        const rel = p.replace(/^v2\//, "").replace(/\.gz$/, "");
        writes.push(`DELETE ${rel}`);
        bucket.delete(rel);
      }
      return new Response("[]", { status: 200 });
    }
    const rel = relOf(url);
    if (!rel) return new Response("[]", { status: 200 });
    if (method === "POST") {
      const headers = new Headers(init!.headers);
      if (headers.get("x-upsert") === "false" && bucket.has(rel)) return new Response('{"error":"Duplicate"}', { status: 400 });
      writes.push(`PUT ${rel}`);
      bucket.set(rel, gunzipSync(Buffer.from(init!.body as Uint8Array)).toString("utf8"));
      return new Response("{}", { status: 200 });
    }
    const body = bucket.get(rel);
    if (body == null) return new Response('{"statusCode":"404"}', { status: 400 });
    return new Response(new Uint8Array(gzipSync(Buffer.from(body))), { status: 200, headers: { etag: `"${++etagSeq}"` } });
  }) as typeof fetch;
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.test",
    SUPABASE_SERVICE_ROLE_KEY: "test-only-key",
    TMPDIR: path.join(tmp, "os-tmp"),
    FINSEPA_RATING_STORAGE: "supabase",
  });
  delete process.env.FINSEPA_RATING_DATA_DIR;
  mkdirSync(process.env.TMPDIR!, { recursive: true });
});
after(() => {
  globalThis.fetch = realFetch;
});
beforeEach(() => {
  rmSync(path.join(process.env.TMPDIR!, "finsepa-rating-mirror"), { recursive: true, force: true });
});

async function jobs() {
  const load = (Module as unknown as { _load: (r: string, ...a: unknown[]) => unknown })._load;
  (Module as unknown as { _load: (r: string, ...a: unknown[]) => unknown })._load = (r, ...a) => (r === "server-only" ? {} : load(r, ...a));
  return import("./storage-jobs.server");
}

function payload(score: number | null, scored = TARGET): RatingFullPayload {
  return { name: "Co", current: score == null ? null : { score }, asOf: { close: scored, scored, stale: false } } as unknown as RatingFullPayload;
}

const scoreFor = (t: string) => 60 + (Number(t.slice(1)) % 35);

function summaryInBucket(): TopRatedSummary {
  return JSON.parse(bucket.get("index/top-rated.json")!) as TopRatedSummary;
}

function assertOnlyAllowedWrites() {
  for (const w of writes) assert.ok(ALLOWED_WRITES.has(w.split(" ")[1]!), `unexpected write: ${w}`);
}

test("publishes for the latest completed session with the actual score dates; writes only summary/progress", async () => {
  assert.equal(TARGET, "2026-12-23");
  seed();
  const { runStorageTopRatedRefresh } = await jobs();
  const job = await runStorageTopRatedRefresh(NOW, Date.now() + 60_000, { payload: (t) => payload(scoreFor(t)) });
  assert.equal(job.status, "done");
  assert.ok(job.status === "done" && job.outcome.status === "published", JSON.stringify(job));
  const s = summaryInBucket();
  assert.equal(s.session, TARGET);
  assert.equal(s.asOf, TARGET);
  assert.ok(Object.values(s.rows).every((r) => r[2] === TARGET && r[3] === TARGET && r[1] >= 70));
  assert.equal(Object.keys(s.rows).length, TICKERS.filter((t) => scoreFor(t) >= 70).length);
  assertOnlyAllowedWrites();
  assert.ok(writes.includes("PUT index/top-rated.json"));
  assert.ok(!bucket.has("index/top-rated-build.json"), "progress removed after publishing");

  // Same session again: one small read, no lock, no writes.
  writes = [];
  const again = await runStorageTopRatedRefresh(NOW, Date.now() + 60_000, { payload: () => assert.fail("no scan when current") });
  assert.ok(again.status === "done" && again.outcome.status === "up_to_date");
  assert.deepEqual(writes, []);
});

test("deadline: progress object only, then resumes and publishes", async () => {
  seed();
  const { runStorageTopRatedRefresh } = await jobs();
  const first = await runStorageTopRatedRefresh(NOW, 0, { payload: (t) => payload(scoreFor(t)) });
  assert.ok(first.status === "done" && first.outcome.status === "progress");
  assert.deepEqual(writes.filter((w) => !w.includes("locks/")), ["PUT index/top-rated-build.json"]);
  assert.equal(summaryInBucket().session, PREV_SESSION, "published summary untouched mid-build");
  const second = await runStorageTopRatedRefresh(NOW, Date.now() + 60_000, { payload: (t) => payload(scoreFor(t)) });
  assert.ok(second.status === "done" && second.outcome.status === "published");
  assertOnlyAllowedWrites();
});

test("missing archive manifest: guarded, nothing scanned, summary untouched", async () => {
  seed({ archiveManifest: false });
  const before = bucket.get("index/top-rated.json");
  const { runStorageTopRatedRefresh } = await jobs();
  const job = await runStorageTopRatedRefresh(NOW, Date.now() + 60_000, { payload: () => assert.fail("must not scan") });
  assert.ok(job.status === "done" && job.outcome.status === "guarded" && job.outcome.reason === "no_coverage", JSON.stringify(job));
  assert.equal(bucket.get("index/top-rated.json"), before);
  assert.deepEqual(writes.filter((w) => !w.includes("locks/")), []);
});

test("truncated manifest (coverage far below the index): guarded", async () => {
  seed({ manifestTickers: TICKERS.slice(0, 10) });
  const before = bucket.get("index/top-rated.json");
  const { runStorageTopRatedRefresh } = await jobs();
  const job = await runStorageTopRatedRefresh(NOW, Date.now() + 60_000, { payload: () => assert.fail("must not scan") });
  assert.ok(job.status === "done" && job.outcome.status === "guarded" && job.outcome.reason === "incomplete_coverage");
  assert.equal(bucket.get("index/top-rated.json"), before);
});

test("unreadable payloads beyond the allowance: refused, summary untouched, retry backed off", async () => {
  seed();
  const before = bucket.get("index/top-rated.json");
  const { runStorageTopRatedRefresh } = await jobs();
  const job = await runStorageTopRatedRefresh(NOW, Date.now() + 60_000, {
    payload: (t) => (Number(t.slice(1)) < 30 ? null : payload(90)),
  });
  assert.ok(job.status === "done" && job.outcome.status === "guarded" && job.outcome.reason === "missing_payloads", JSON.stringify(job));
  assert.equal(bucket.get("index/top-rated.json"), before);
  assertOnlyAllowedWrites();
  const again = await runStorageTopRatedRefresh(new Date(NOW.getTime() + 3_600_000), Date.now() + 60_000, { payload: () => assert.fail("backed off") });
  assert.ok(again.status === "done" && again.outcome.status === "guarded");
});

test("empty result and out-of-date score dates: refused", async () => {
  const { runStorageTopRatedRefresh } = await jobs();
  seed();
  const before = bucket.get("index/top-rated.json");
  const empty = await runStorageTopRatedRefresh(NOW, Date.now() + 60_000, { payload: () => payload(50) });
  assert.ok(empty.status === "done" && empty.outcome.status === "guarded" && empty.outcome.reason === "empty");
  assert.equal(bucket.get("index/top-rated.json"), before);

  seed();
  const old = await runStorageTopRatedRefresh(NOW, Date.now() + 60_000, { payload: () => payload(90, "2026-12-18") });
  assert.ok(old.status === "done" && old.outcome.status === "guarded" && old.outcome.reason === "stale_scores");
  assert.equal(bucket.get("index/top-rated.json"), before);
});
