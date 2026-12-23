/**
 * Rating alerts cron runner in production storage mode, offline: private storage is an in-memory
 * fake of the Supabase Storage REST API and the admin client is an in-memory PostgREST fake that
 * caps unranged responses at 1000 rows. Covers watchlist pagination past 1000 rows, index-based
 * latest close (a warm instance's stale mirror is never trusted), fresh-close only, Pro gate,
 * per-user preferences, Preview / supplementary / stale-archive-fallback listings (zone changes and
 * weaker fundamentals only, API-identical objects pulled in bounded batches, nothing read for
 * listings without an eligible Pro follower), dry run (nothing written), and idempotent re-runs.
 * Skipped without the private data dir. No network.
 *   npx tsx --test lib/finsepa-rating/alerts-storage.test.ts
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import Module from "node:module";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

import type { SupabaseClient } from "@supabase/supabase-js";

const SRC = path.join(process.cwd(), "data/finsepa-rating/generated");
/**
 * At the 2026-12-22 close: archive AKAM and APP change zone, MSFT has no event, AEP's archived score
 * is stale (served from its Preview fallback, no event). Preview AMS, BOOM and DAN change zone;
 * supplementary SHOP has no event.
 */
const ARCHIVE = ["AKAM", "APP", "MSFT", "AEP"];
const PREVIEW = ["AMS", "BOOM", "DAN"];
const SUPPLEMENT = ["SHOP"];
const FALLBACK_PREVIEW = ["AEP", "SHOP"];
const HAVE_DATA = [...ARCHIVE.map((t) => `tickers/${t}.json`), ...PREVIEW.map((t) => `provider/tickers/${t}.json`), "supplement/tickers/SHOP.json"].every(
  (f) => existsSync(path.join(SRC, f)),
);
const SESSION = "2026-12-22";
const NOW = new Date("2026-12-23T03:00:00Z");

// ── Fake Supabase Storage ───────────────────────────────────────────────────────────────────
const objects = new Map<string, { body: Buffer; etag: string }>();
const storageGets: string[] = [];

function fakeFetch(input: string | URL | Request, init: RequestInit = {}): Promise<Response> {
  const url = new URL(String(input instanceof Request ? input.url : input));
  const method = (init.method ?? "GET").toUpperCase();
  const h = new Headers(init.headers);
  const m = url.pathname.match(/^\/storage\/v1\/object\/(list\/)?finsepa-rating\/?(.*)$/);
  if (!m || m[1]) return Promise.resolve(new Response("no route", { status: 404 }));
  const key = decodeURIComponent(m[2] ?? "");
  if (method === "GET") {
    storageGets.push(key);
    const o = objects.get(key);
    if (!o) return Promise.resolve(new Response(JSON.stringify({ statusCode: "404", error: "not_found" }), { status: 400 }));
    if (h.get("if-none-match") === o.etag) return Promise.resolve(new Response(null, { status: 304 }));
    return Promise.resolve(new Response(new Uint8Array(o.body), { status: 200, headers: { etag: o.etag } }));
  }
  if (method === "POST") {
    const body = Buffer.from(init.body as Uint8Array);
    objects.set(key, { body, etag: `"${createHash("sha1").update(body).digest("hex")}"` });
    return Promise.resolve(Response.json({ Key: key }));
  }
  return Promise.resolve(new Response("bad", { status: 405 }));
}

// ── Fake PostgREST admin client ────────────────────────────────────────────────────────────
type Row = Record<string, unknown>;
const POSTGREST_MAX_ROWS = 1000;

function fakeAdmin(tables: Record<string, Row[]>, log: { table: string; op: string; range?: [number, number] }[]) {
  class Query implements PromiseLike<{ data: Row[] | null; error: null }> {
    private filters: ((r: Row) => boolean)[] = [];
    private orderCol: string | null = null;
    private rangeArgs: [number, number] | null = null;
    private upsertRows: Row[] | null = null;
    private conflict: string[] = [];
    constructor(private table: string) {}
    select() {
      return this;
    }
    order(col: string) {
      this.orderCol = col;
      return this;
    }
    range(from: number, to: number) {
      this.rangeArgs = [from, to];
      return this;
    }
    in(col: string, values: unknown[]) {
      this.filters.push((r) => values.includes(r[col]));
      return this;
    }
    eq(col: string, value: unknown) {
      this.filters.push((r) => r[col] === value);
      return this;
    }
    or(expr: string) {
      const parts = expr.split(",").map((p) => p.split("."));
      this.filters.push((r) => parts.some(([col, op, v]) => op === "eq" && String(r[col!]) === v));
      return this;
    }
    upsert(rows: Row[], opts: { onConflict: string }) {
      this.upsertRows = rows;
      this.conflict = opts.onConflict.split(",");
      return this;
    }
    then<A, B>(ok?: ((v: { data: Row[] | null; error: null }) => A | PromiseLike<A>) | null, fail?: ((e: unknown) => B | PromiseLike<B>) | null) {
      return Promise.resolve(this.run()).then(ok, fail);
    }
    private run(): { data: Row[]; error: null } {
      const rows = (tables[this.table] ??= []);
      if (this.upsertRows) {
        log.push({ table: this.table, op: "upsert" });
        const key = (r: Row) => this.conflict.map((c) => String(r[c])).join("|");
        const existing = new Set(rows.map(key));
        const inserted: Row[] = [];
        for (const r of this.upsertRows) {
          if (existing.has(key(r))) continue;
          const row = { id: `n${rows.length + 1}`, ...r };
          rows.push(row);
          existing.add(key(r));
          inserted.push(row);
        }
        return { data: inserted, error: null };
      }
      log.push({ table: this.table, op: "select", range: this.rangeArgs ?? undefined });
      let out = rows.filter((r) => this.filters.every((f) => f(r)));
      if (this.orderCol) {
        const c = this.orderCol;
        out = [...out].sort((a, b) => String(a[c]).localeCompare(String(b[c])));
      }
      const [from, to] = this.rangeArgs ?? [0, POSTGREST_MAX_ROWS - 1];
      return { data: out.slice(from, Math.min(to + 1, from + POSTGREST_MAX_ROWS)), error: null };
    }
  }
  return { from: (table: string) => new Query(table) } as unknown as SupabaseClient;
}

const FILLER = 2_400;

function tables(): Record<string, Row[]> {
  const watchlist: Row[] = [];
  let id = 0;
  const add = (user_id: string, ticker: string) => watchlist.push({ id: `w${String(id++).padStart(6, "0")}`, user_id, ticker });
  // Followed rows sorted last by id, so they only arrive on the third page.
  for (let i = 0; i < FILLER; i++) add(`filler-${i}`, `ZZ${i}`);
  add("pro-1", "AKAM");
  add("pro-1", "akam"); // same stock in a second collection
  add("pro-1", "APP");
  add("pro-1", "MSFT");
  add("pro-1", "AEP");
  add("pro-1", "AMS");
  add("pro-1", "SHOP");
  add("pro-no-changes", "AKAM");
  add("pro-no-changes", "AMS");
  // Only Opportunities on: can fire for the archive listing, never for a Preview one.
  add("pro-opps-only", "AKAM");
  add("pro-opps-only", "DAN");
  add("free-1", "AKAM");
  add("free-1", "BOOM");
  return {
    watchlist,
    billing_subscriptions: [
      { user_id: "pro-1", plan_code: "pro_monthly", status: "active" },
      { user_id: "pro-no-changes", plan_code: "pro_yearly", status: "active" },
      { user_id: "pro-opps-only", plan_code: "pro_monthly", status: "trialing" },
      { user_id: "free-1", plan_code: "pro_monthly", status: "canceled" },
    ],
    user_notification_preferences: [
      { user_id: "pro-no-changes", rating_changes_enabled: false, rating_opportunities_enabled: true, rating_fundamentals_enabled: true },
      { user_id: "pro-opps-only", rating_changes_enabled: false, rating_opportunities_enabled: true, rating_fundamentals_enabled: false },
    ],
    user_notifications: [],
    device_push_tokens: [],
  };
}

let tmp = "";
let alerts: typeof import("./alerts.server");
let store: typeof import("./object-store.server");

before(async () => {
  if (!HAVE_DATA) return;
  const load = (Module as unknown as { _load: (r: string, ...a: unknown[]) => unknown })._load;
  (Module as unknown as { _load: (r: string, ...a: unknown[]) => unknown })._load = (r, ...a) => (r === "server-only" ? {} : load(r, ...a));
  tmp = mkdtempSync(path.join(os.tmpdir(), "finr-alerts-"));
  const src = path.join(tmp, "src");
  mkdirSync(path.join(src, "tickers"), { recursive: true });
  mkdirSync(path.join(src, "current"), { recursive: true });
  const manifest = JSON.parse(readFileSync(path.join(SRC, "manifest.json"), "utf8"));
  writeFileSync(path.join(src, "manifest.json"), JSON.stringify({ ...manifest, tickers: ARCHIVE }));
  const pm = JSON.parse(readFileSync(path.join(SRC, "provider/manifest.json"), "utf8"));
  const providerKeep = new Set([...PREVIEW, ...FALLBACK_PREVIEW]);
  mkdirSync(path.join(src, "provider"), { recursive: true });
  writeFileSync(
    path.join(src, "provider/manifest.json"),
    JSON.stringify({ ...pm, entries: Object.fromEntries(Object.entries(pm.entries).filter(([t]) => providerKeep.has(t))), gaps: {} }),
  );
  const sm = JSON.parse(readFileSync(path.join(SRC, "supplement/manifest.json"), "utf8"));
  mkdirSync(path.join(src, "supplement"), { recursive: true });
  writeFileSync(path.join(src, "supplement/manifest.json"), JSON.stringify({ ...sm, tickers: SUPPLEMENT }));
  for (const t of [...ARCHIVE, ...PREVIEW, ...SUPPLEMENT]) {
    for (const d of ["tickers", "current", "provider/tickers", "supplement/tickers"]) {
      const f = path.join(SRC, d, `${t}.json`);
      if (!existsSync(f) || (d === "provider/tickers" && !providerKeep.has(t))) continue;
      mkdirSync(path.join(src, d), { recursive: true });
      cpSync(f, path.join(src, d, `${t}.json`));
    }
  }
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.test",
    SUPABASE_SERVICE_ROLE_KEY: "svc-key",
    TMPDIR: path.join(tmp, "os-tmp"),
    FINSEPA_RATING_STORAGE: "local",
    FINSEPA_RATING_DATA_DIR: src,
  });
  delete process.env.APNS_KEY_ID;
  mkdirSync(process.env.TMPDIR!, { recursive: true });
  globalThis.fetch = fakeFetch as typeof fetch;
  store = await import("./object-store.server");
  const local = await import("./store.server");
  const index: Record<string, ReturnType<typeof local.tailToIndexRow>> = {};
  for (const t of local.listRatingTickers()) index[t] = local.tailToIndexRow(local.computeRatingTail(t)!);
  // APP's close refresh is behind in storage: the index (not the files) says its last close is older.
  index.APP = [...index.APP!];
  index.APP[0] = "2026-12-19";
  index.APP[4] = "2026-12-19";
  local.writeRatingIndex({ version: 1, builtAt: "", tickers: index });
  const rels = [
    "manifest.json",
    "provider/manifest.json",
    "supplement/manifest.json",
    "index/ratings.json",
    ...[...ARCHIVE, ...PREVIEW, ...SUPPLEMENT].flatMap((t) => [
      `tickers/${t}.json`,
      `current/${t}.json`,
      `provider/tickers/${t}.json`,
      `supplement/tickers/${t}.json`,
    ]),
  ];
  await store.pushRatingFiles(rels.filter((r) => existsSync(path.join(src, r))), src);

  process.env.FINSEPA_RATING_STORAGE = "supabase";
  delete process.env.FINSEPA_RATING_DATA_DIR;
  // A warm instance's older mirrored overlay for AKAM (one session behind) must not be used.
  const mirror = store.ratingMirrorDir();
  const ov = JSON.parse(readFileSync(path.join(src, "current/AKAM.json"), "utf8"));
  mkdirSync(path.join(mirror, "current"), { recursive: true });
  writeFileSync(path.join(mirror, "current/AKAM.json"), JSON.stringify({ ...ov, dates: ov.dates.slice(0, -1), closes: ov.closes.slice(0, -1) }));
  alerts = await import("./alerts.server");
});
after(() => tmp && rmSync(tmp, { recursive: true, force: true }));

const FOLLOWS = 13;

test("storage mode: paginated watchlist, index-based latest close, every source, gate + prefs before reads, dry run writes nothing", { skip: !HAVE_DATA }, async () => {
  const db = tables();
  const log: { table: string; op: string; range?: [number, number] }[] = [];
  storageGets.length = 0;
  const out = await alerts.runRatingAlerts(fakeAdmin(db, log), { dryRun: true, now: NOW });

  const watchPages = log.filter((l) => l.table === "watchlist");
  assert.deepEqual(watchPages.map((l) => l.range), [[0, 999], [1000, 1999], [2000, 2999]]);
  assert.equal(out.follows, FILLER + FOLLOWS);
  assert.equal(out.session, SESSION);
  assert.equal(out.followedCovered, FOLLOWS);
  assert.equal(out.proFollowers, 3);
  // free-1 (both rows) and pro-opps-only's Preview DAN are dropped before any rating read.
  assert.equal(out.eligibleFollows, FOLLOWS - 3);
  for (const t of ["BOOM", "DAN"]) {
    assert.ok(!storageGets.some((k) => k.includes(`/${t}.json`)), `${t} never read`);
  }
  // APP is behind per the index → skipped and never pulled.
  assert.ok(!storageGets.some((k) => k.includes("/APP.json")));
  assert.ok(storageGets.includes("v2/index/ratings.json.gz"));
  assert.equal(out.atLatestClose, 5);
  assert.deepEqual(out.freshBySource, { archive: 2, archive_fallback: 1, preview: 1, supplement: 1 });
  // API-identical objects: the fallback and supplementary listings' Preview records are read too.
  for (const rel of ["provider/tickers/AEP.json", "provider/tickers/SHOP.json", "supplement/tickers/SHOP.json", "provider/tickers/AMS.json", "current/AMS.json"]) {
    assert.ok(storageGets.includes(`v2/${rel}.gz`), rel);
  }
  assert.deepEqual(
    out.sampleEvents.map((e) => `${e.ticker}:${e.kind}:${e.source}:${e.eventKey}`).sort(),
    [`AKAM:zone_changed:archive:rating:AKAM:${SESSION}`, `AMS:zone_changed:preview:rating:AMS:${SESSION}`],
  );
  // pro-no-changes (Rating changes off) gets neither zone change; Free never; duplicates collapse.
  assert.equal(out.deliveries, 2);
  assert.deepEqual(out.bySource, { archive: 1, preview: 1 });
  assert.equal(out.notificationsCreated, 0);
  assert.equal(log.filter((l) => l.op === "upsert").length, 0);
  assert.equal(db.user_notifications!.length, 0);
});

test("storage mode send: one row per user/ticker/day, Rating tab href, source, idempotent re-run", { skip: !HAVE_DATA }, async () => {
  const db = tables();
  const log: { table: string; op: string }[] = [];
  const admin = fakeAdmin(db, log);
  const first = await alerts.runRatingAlerts(admin, { dryRun: false, now: NOW });
  assert.equal(first.notificationsCreated, 2);
  const rows = [...db.user_notifications!].sort((a, b) => String(a.ticker).localeCompare(String(b.ticker)));
  assert.deepEqual(
    rows.map((r) => [r.user_id, r.kind, r.ticker, r.dedupe_key, r.href, (r.payload as Record<string, unknown>).source]),
    [
      ["pro-1", "finsepa_rating", "AKAM", `rating:AKAM:${SESSION}`, `/stock/AKAM?tab=rating&ratingDate=${SESSION}`, "archive"],
      ["pro-1", "finsepa_rating", "AMS", `rating:AMS:${SESSION}`, `/stock/AMS?tab=rating&ratingDate=${SESSION}`, "preview"],
    ],
  );

  const again = await alerts.runRatingAlerts(admin, { dryRun: false, now: NOW });
  assert.equal(again.deliveries, 2);
  assert.equal(again.notificationsCreated, 0);
  assert.equal(db.user_notifications!.length, 2);
});

test("the runner evaluates exactly the payload the Rating API serves from storage", { skip: !HAVE_DATA }, async () => {
  const jobs = await import("./storage-jobs.server");
  const local = await import("./store.server");
  const { previewAlertSource } = await import("./alerts");
  await jobs.pullRatingAlertManifests();
  await jobs.pullRatingAlertObjects(["AEP", "SHOP", "AMS"]);
  const sources: Record<string, string | null> = {};
  for (const t of ["AEP", "SHOP", "AMS"]) {
    const evaluated = local.loadRatingPayload(t);
    const api = await jobs.loadRatingPayloadFromStorage(t, { history: false });
    assert.deepEqual(evaluated, api, t);
    sources[t] = evaluated ? previewAlertSource(evaluated) : null;
  }
  assert.deepEqual(sources, { AEP: "archive_fallback", SHOP: "supplement", AMS: "preview" });
});

test("storage pulls run in bounded batches of tickers", { skip: !HAVE_DATA }, async () => {
  const jobs = await import("./storage-jobs.server");
  storageGets.length = 0;
  await jobs.pullRatingAlertObjects(["AMS", "BOOM", "DAN"], 2);
  const firstDan = storageGets.findIndex((k) => k.includes("/DAN.json"));
  const lastOfFirstBatch = Math.max(...["AMS", "BOOM"].map((t) => storageGets.findLastIndex((k) => k.includes(`/${t}.json`))));
  assert.ok(firstDan > lastOfFirstBatch, "second batch starts after the first completes");
  assert.deepEqual(
    [...new Set(storageGets.filter((k) => k.includes("/DAN.json")))].sort(),
    ["v2/current/DAN.json.gz", "v2/provider/tickers/DAN.json.gz"],
  );
});

test("storage mode: next session before its close is refreshed → no alerts (no backlog of the prior close)", { skip: !HAVE_DATA }, async () => {
  const db = tables();
  const out = await alerts.runRatingAlerts(fakeAdmin(db, []), { dryRun: false, now: new Date("2026-12-24T03:00:00Z") });
  assert.equal(out.session, "2026-12-23");
  assert.equal(out.atLatestClose, 0);
  assert.equal(out.deliveries, 0);
  assert.equal(db.user_notifications!.length, 0);
});

test("storage mode: missing index fails closed", { skip: !HAVE_DATA }, async () => {
  const saved = objects.get("v2/index/ratings.json.gz");
  objects.delete("v2/index/ratings.json.gz");
  try {
    await assert.rejects(alerts.runRatingAlerts(fakeAdmin(tables(), []), { dryRun: false, now: NOW }), /rating_index_missing/);
  } finally {
    if (saved) objects.set("v2/index/ratings.json.gz", saved);
  }
});

test("storage mode: expanded canFire includes Buy & Strong Buy only and respects inherited opt-out", { skip: !HAVE_DATA }, async () => {
  const db: Record<string, Row[]> = {
    watchlist: [
      { id: "w1", user_id: "pro-buy-only", ticker: "BOOM" },
      { id: "w2", user_id: "pro-inherited-off", ticker: "DAN" },
    ],
    billing_subscriptions: [
      { user_id: "pro-buy-only", plan_code: "pro_monthly", status: "active" },
      { user_id: "pro-inherited-off", plan_code: "pro_monthly", status: "active" },
    ],
    user_notification_preferences: [
      {
        user_id: "pro-buy-only",
        rating_buy_signals_enabled: true,
        rating_changes_enabled: false,
        rating_opportunities_enabled: false,
        rating_fundamentals_enabled: false,
      },
      {
        user_id: "pro-inherited-off",
        rating_buy_signals_enabled: null,
        rating_changes_enabled: false,
        rating_opportunities_enabled: false,
        rating_fundamentals_enabled: false,
      },
    ],
    user_notifications: [],
    device_push_tokens: [],
  };
  storageGets.length = 0;
  const out = await alerts.runRatingAlerts(fakeAdmin(db, []), { dryRun: true, now: NOW });
  assert.equal(out.eligibleFollows, 1, "buy-only passes canFire for Preview; inherited-off does not");
  assert.ok(storageGets.some((k) => k.includes("/BOOM.json")), "BOOM pulled for buy-only follower");
  assert.ok(!storageGets.some((k) => k.includes("/DAN.json")), "DAN skipped for inherited-off follower");
});
