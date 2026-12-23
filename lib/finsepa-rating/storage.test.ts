/**
 * Production storage path against an in-memory fake of the Supabase Storage REST API: payloads read
 * from storage equal local payloads (archive, supplement, Preview), missing objects vs failures,
 * cross-instance lock, only written files are pushed, writer gate, and an end-to-end daily close
 * refresh that updates overlays, state and the index in storage. Uses a copy of local data for a
 * few tickers (skipped when the private data dir is absent). No network.
 *   npx tsx --test lib/finsepa-rating/storage.test.ts
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import Module from "node:module";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { gunzipSync } from "node:zlib";

const SRC = path.join(process.cwd(), "data/finsepa-rating/generated");
const HAVE_DATA = existsSync(path.join(SRC, "manifest.json"));
const ARCHIVE = ["MSFT", "GOOGL"];
const SUPPLEMENT = ["SHOP"];

type Obj = { body: Buffer; etag: string };
const objects = new Map<string, Obj>();
const calls: { method: string; key: string }[] = [];
let failGets = false;

function fakeFetch(input: string | URL | Request, init: RequestInit = {}): Promise<Response> {
  const url = new URL(String(input instanceof Request ? input.url : input));
  const method = (init.method ?? "GET").toUpperCase();
  const h = new Headers(init.headers);
  assert.equal(h.get("authorization"), "Bearer svc-key", "service role only");
  const m = url.pathname.match(/^\/storage\/v1\/object\/(list\/)?finsepa-rating\/?(.*)$/);
  if (!m) return Promise.resolve(new Response("no route", { status: 404 }));
  const key = decodeURIComponent(m[2] ?? "");
  calls.push({ method: m[1] ? "LIST" : method, key });
  if (m[1]) {
    const { prefix } = JSON.parse(String(init.body)) as { prefix: string };
    const names = [...objects.keys()].filter((k) => k.startsWith(prefix) && !k.slice(prefix.length).includes("/")).sort();
    return Promise.resolve(Response.json(names.map((k) => ({ name: k.slice(prefix.length), id: k }))));
  }
  if (method === "GET") {
    if (failGets) return Promise.resolve(new Response("boom", { status: 500 }));
    const o = objects.get(key);
    if (!o) return Promise.resolve(new Response(JSON.stringify({ statusCode: "404", error: "not_found" }), { status: 400 }));
    if (h.get("if-none-match") === o.etag) return Promise.resolve(new Response(null, { status: 304 }));
    return Promise.resolve(new Response(new Uint8Array(o.body), { status: 200, headers: { etag: o.etag } }));
  }
  if (method === "POST") {
    if (h.get("x-upsert") === "false" && objects.has(key)) {
      return Promise.resolve(new Response(JSON.stringify({ statusCode: "409", error: "Duplicate" }), { status: 400 }));
    }
    const body = Buffer.from(init.body as Uint8Array);
    objects.set(key, { body, etag: `"${createHash("sha1").update(body).digest("hex")}"` });
    return Promise.resolve(Response.json({ Key: key }));
  }
  if (method === "DELETE") {
    for (const p of (JSON.parse(String(init.body)) as { prefixes: string[] }).prefixes) objects.delete(p);
    return Promise.resolve(Response.json([]));
  }
  return Promise.resolve(new Response("bad", { status: 405 }));
}

const remoteJson = (rel: string) => JSON.parse(gunzipSync(objects.get(`v2/${rel}.gz`)!.body).toString("utf8"));

let tmp = "";
let src = "";
let store: typeof import("./object-store.server");
let jobs: typeof import("./storage-jobs.server");
let local: typeof import("./store.server");
let previewTicker = "";

/** Small copy of the local data dir: a few archive / supplement / Preview tickers. */
function buildSource(): void {
  const manifest = JSON.parse(readFileSync(path.join(SRC, "manifest.json"), "utf8"));
  writeFileSync(path.join(src, "manifest.json"), JSON.stringify({ ...manifest, tickers: ARCHIVE }));
  const pm = JSON.parse(readFileSync(path.join(SRC, "provider/manifest.json"), "utf8"));
  previewTicker = Object.keys(pm.entries).find((t) => !manifest.tickers.includes(t) && existsSync(path.join(SRC, "current", `${t}.json`)))!;
  const keep = new Set([previewTicker, ...SUPPLEMENT, ...ARCHIVE]);
  mkdirSync(path.join(src, "provider/tickers"), { recursive: true });
  mkdirSync(path.join(src, "supplement/tickers"), { recursive: true });
  writeFileSync(
    path.join(src, "provider/manifest.json"),
    JSON.stringify({ ...pm, entries: Object.fromEntries(Object.entries(pm.entries).filter(([t]) => keep.has(t))), gaps: {} }),
  );
  const sm = JSON.parse(readFileSync(path.join(SRC, "supplement/manifest.json"), "utf8"));
  writeFileSync(path.join(src, "supplement/manifest.json"), JSON.stringify({ ...sm, tickers: SUPPLEMENT }));
  for (const t of keep) {
    for (const d of ["tickers", "current", "provider/tickers", "supplement/tickers"]) {
      const f = path.join(SRC, d, `${t}.json`);
      if (existsSync(f)) {
        mkdirSync(path.join(src, d), { recursive: true });
        cpSync(f, path.join(src, d, `${t}.json`));
      }
    }
  }
}

before(async () => {
  if (!HAVE_DATA) return;
  const load = (Module as unknown as { _load: (r: string, ...a: unknown[]) => unknown })._load;
  (Module as unknown as { _load: (r: string, ...a: unknown[]) => unknown })._load = (r, ...a) => (r === "server-only" ? {} : load(r, ...a));
  tmp = mkdtempSync(path.join(os.tmpdir(), "finr-storage-"));
  src = path.join(tmp, "src");
  mkdirSync(src, { recursive: true });
  buildSource();
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.test",
    SUPABASE_SERVICE_ROLE_KEY: "svc-key",
    TMPDIR: path.join(tmp, "os-tmp"),
    FINSEPA_RATING_STORAGE: "local",
    FINSEPA_RATING_DATA_DIR: src,
  });
  mkdirSync(process.env.TMPDIR!, { recursive: true });
  globalThis.fetch = fakeFetch as typeof fetch;
  store = await import("./object-store.server");
  local = await import("./store.server");
  jobs = await import("./storage-jobs.server");
  // Seed: index built from the local copy, then every file uploaded (what storage-sync seed does).
  const tickers: Record<string, ReturnType<typeof local.tailToIndexRow>> = {};
  for (const t of local.listRatingTickers()) tickers[t] = local.tailToIndexRow(local.computeRatingTail(t)!);
  local.writeRatingIndex({ version: 1, builtAt: "", tickers });
  const rels: string[] = [];
  const walk = (d: string) => {
    for (const f of readdirSync(path.join(src, d), { withFileTypes: true })) {
      const rel = d ? `${d}/${f.name}` : f.name;
      if (f.isDirectory()) walk(rel);
      else if (rel.endsWith(".json")) rels.push(rel);
    }
  };
  walk("");
  await store.pushRatingFiles(rels, src);
});
after(() => tmp && rmSync(tmp, { recursive: true, force: true }));

const storageMode = () => {
  process.env.FINSEPA_RATING_STORAGE = "supabase";
  delete process.env.FINSEPA_RATING_DATA_DIR;
};
const localMode = () => {
  process.env.FINSEPA_RATING_STORAGE = "local";
  process.env.FINSEPA_RATING_DATA_DIR = src;
};

test("payloads served from private storage equal local payloads (archive, supplement, Preview)", { skip: !HAVE_DATA }, async () => {
  for (const t of [...ARCHIVE, ...SUPPLEMENT, previewTicker]) {
    localMode();
    const want = local.loadRatingPayload(t);
    assert.ok(want, t);
    storageMode();
    assert.equal(await jobs.isRatingCoveredFromStorage(t), true);
    const got = await jobs.loadRatingPayloadFromStorage(t, { history: false });
    assert.deepEqual(got, want, t);
  }
  storageMode();
  assert.equal(await jobs.isRatingCoveredFromStorage("NOPE"), false);
  // Within the TTL a second read makes no storage call.
  const n = calls.length;
  await jobs.loadRatingPayloadFromStorage("MSFT", { history: false });
  assert.equal(calls.length, n);
});

test("storage failures throw (never read as missing); missing objects are absent", { skip: !HAVE_DATA }, async () => {
  storageMode();
  await store.pullRatingObjects(["current/NOPE.json"], { fresh: true });
  assert.equal(existsSync(path.join(store.ratingMirrorDir(), "current/NOPE.json")), false);
  failGets = true;
  try {
    await assert.rejects(store.pullRatingObjects(["manifest.json"], { fresh: true }), /rating_storage_get_500/);
  } finally {
    failGets = false;
  }
});

test("cross-instance lock: held lock blocks, stale lock is replaced, release frees it", { skip: !HAVE_DATA }, async () => {
  const now = new Date("2026-12-23T00:00:00Z");
  const release = await store.acquireRatingStorageLock("t", 60_000, now);
  assert.ok(release);
  assert.equal(await store.acquireRatingStorageLock("t", 60_000, new Date(now.getTime() + 1000)), null);
  const second = await store.acquireRatingStorageLock("t", 60_000, new Date(now.getTime() + 61_000));
  assert.ok(second, "stale holder replaced");
  await second!();
  assert.equal(objects.has("v2/locks/t.json.gz"), false);
  await release!();
});

test("only files a job writes are pushed (pulled copies are not re-uploaded)", { skip: !HAVE_DATA }, async () => {
  storageMode();
  const start = Date.now();
  await store.pullRatingObjects(["manifest.json", "provider/manifest.json", `current/${previewTicker}.json`], { fresh: true });
  assert.deepEqual(await store.pushChangedRatingObjects(start), []);
  writeFileSync(path.join(store.ratingMirrorDir(), "refresh-state.json"), JSON.stringify({ version: 1, lastRun: null, errors: {} }));
  assert.deepEqual(await store.pushChangedRatingObjects(start), ["refresh-state.json"]);
});

test("refresh job: not the writer → no work; as writer, bulk closes update overlays, state and index in storage", { skip: !HAVE_DATA }, async () => {
  storageMode();
  const msft = remoteJson("current/MSFT.json") as { dates: string[]; closes: number[] };
  const lastStored = msft.dates.at(-1)!;
  const { addDaysYmd, isUsEquitySession, latestCompletedSession } = await import("./sessions");
  let next = addDaysYmd(lastStored, 1);
  while (!isUsEquitySession(next)) next = addDaysYmd(next, 1);
  // A time at which `next` is the latest completed session.
  let now = new Date(`${next}T23:59:00Z`);
  while (latestCompletedSession(now) < next) now = new Date(now.getTime() + 3_600_000);

  assert.deepEqual(await jobs.runStorageCloseRefresh(now), { status: "not_writer", writer: null });
  await store.putRatingObject("control/writer.json", JSON.stringify({ writer: "production", since: "" }));

  const covered = [...ARCHIVE, ...SUPPLEMENT, previewTicker];
  const lastOf = (t: string) => {
    const ov = objects.has(`v2/current/${t}.json.gz`) ? (remoteJson(`current/${t}.json`) as { dates: string[]; closes: number[] }) : null;
    const idx = (remoteJson("index/ratings.json") as { tickers: Record<string, [string, number]> }).tickers[t]!;
    return ov ? { date: ov.dates.at(-1)!, close: ov.closes.at(-1)! } : { date: idx[0], close: idx[1] };
  };
  const before = Object.fromEntries(covered.map((t) => [t, lastOf(t)]));
  const bulkDates: string[] = [];
  const fetchBulkRows = async (date: string, counter: { calls: number; credits: number }) => {
    counter.calls++;
    counter.credits += 100;
    bulkDates.push(date);
    return covered.map((t) => {
      const b = before[t]!;
      const close = date === next ? Math.round(b.close * 1.01 * 100) / 100 : b.close;
      return { code: t.replace(/-/g, "."), date, close, adjusted_close: close };
    });
  };
  const tickerCalls: string[] = [];
  const uploadsBefore = calls.filter((c) => c.method === "POST").length;
  const out = await jobs.runStorageCloseRefresh(now, {
    fetchBulkRows,
    fetchBars: async (t) => {
      tickerCalls.push(t);
      return null;
    },
  });
  assert.equal(out.status, "done");
  if (out.status !== "done") return;
  assert.equal(out.outcome.status, "ran");
  const updated = remoteJson("current/MSFT.json") as { dates: string[]; closes: number[] };
  assert.equal(updated.dates.at(-1), next);
  const index = remoteJson("index/ratings.json") as { tickers: Record<string, (string | number | null)[]> };
  assert.equal(index.tickers.MSFT![4], next, "index follows the overlay");
  assert.equal((remoteJson("refresh-state.json") as { lastRun: { target: string } }).lastRun.target, next);
  // Pushed: overlays written + state + index + bulk days — never the pulled manifests or records.
  const pushedKeys = calls.filter((c) => c.method === "POST").slice(uploadsBefore).map((c) => c.key);
  assert.ok(pushedKeys.every((k) => /^(v2\/(current\/|bulk-closes\/|refresh-state|index\/)|v2\/locks\/)/.test(k)), pushedKeys.join(","));
  assert.equal(objects.has("v2/locks/jobs.json.gz"), false, "lock released");
  // Second run: up to date, no provider call.
  const again = await jobs.runStorageCloseRefresh(now, { fetchBulkRows, fetchBars: async () => null });
  assert.equal(again.status === "done" && again.outcome.status, "up_to_date");
  assert.ok(bulkDates.length <= 2);
});
