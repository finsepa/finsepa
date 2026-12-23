/**
 * Preview coverage: universe merge, generation planning, request queue, handler access and store precedence.
 *   npx tsx --test lib/finsepa-rating/preview.test.ts
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import Module from "node:module";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { handleRatingCoverageRequest, handleRatingRequest, type RatingHandlerDeps } from "./handler";
import {
  PREVIEW_REQUESTS_PER_DAY,
  emptyProviderManifest,
  emptyRequestQueue,
  enqueueRatingRequest,
  planPreviewTargets,
  type RatingProviderManifest,
} from "./preview";
import { latestMonthEndSession } from "./sessions";
import { mergeUniverse, type IndexComponent } from "./universe";

const NOW = new Date("2026-12-22T15:00:00Z");
const comps = (codes: string[]): IndexComponent[] => codes.map((code) => ({ code, name: code, exchange: "NYSE" }));
const fill = (n: number, prefix: string) => Array.from({ length: n }, (_, i) => `${prefix}${i}`);

test("universe: dedups share-class spellings, adds RACE, keeps previous members for failed or implausible indexes", () => {
  const first = mergeUniverse(null, { GSPC: comps([...fill(499, "S"), "BRK.B", "AAPL"]), NDX: comps([...fill(99, "N"), "AAPL"]), DJI: comps([...fill(29, "D"), "BRK-B"]) }, NOW);
  const tickers = first.universe.members.map((m) => m.ticker);
  assert.equal(tickers.filter((t) => t === "BRK-B").length, 1);
  assert.equal(tickers.filter((t) => t === "AAPL").length, 1);
  assert.deepEqual(first.universe.members.find((m) => m.ticker === "AAPL")!.indexes.sort(), ["GSPC", "NDX"]);
  assert.ok(first.universe.members.find((m) => m.ticker === "RACE")!.indexes.includes("EXTRA"));

  const partial = mergeUniverse(first.universe, { GSPC: comps(fill(40, "X")), NDX: null, DJI: comps(fill(30, "Z")) }, NOW);
  assert.deepEqual(partial.kept.sort(), ["GSPC", "NDX"]);
  assert.deepEqual(partial.updated, ["DJI"]);
  const after = new Set(partial.universe.members.map((m) => m.ticker));
  assert.ok(after.has("S0") && after.has("N0") && after.has("Z0") && !after.has("X0"));
});

test("latest month-end session is the last US trading day of the month", () => {
  assert.equal(latestMonthEndSession("2026-12-21"), "2026-11-30");
  assert.equal(latestMonthEndSession("2026-11-15"), "2026-10-30");
  assert.equal(latestMonthEndSession("2026-12-31"), "2026-12-31");
});

test("plan: missing members first, then requests, then out-of-date previews; never archive tickers; failures back off", () => {
  const manifest: RatingProviderManifest = {
    ...emptyProviderManifest(NOW.toISOString()),
    entries: {
      OLD: { generatedAt: "", through: "2026-11-20", lastMonth: "2026-10-30", reportCurrency: "USD", notes: [], origin: "index" },
      NEW: { generatedAt: "", through: "2026-12-21", lastMonth: "2026-11-30", reportCurrency: "USD", notes: [], origin: "index" },
    },
    gaps: {
      FAIL: { error: "provider_prices_empty", at: "2026-12-22T10:00:00Z", attempts: 1, origin: "index" },
      RETRY: { error: "provider_prices_empty", at: "2026-12-20T10:00:00Z", attempts: 1, origin: "index" },
    },
  };
  const plan = planPreviewTargets({
    universe: [
      { ticker: "AAPL", indexes: ["GSPC"] },
      { ticker: "RACE", indexes: ["EXTRA"] },
      { ticker: "FAIL", indexes: ["GSPC"] },
      { ticker: "RETRY", indexes: ["GSPC"] },
      { ticker: "OLD", indexes: ["GSPC"] },
      { ticker: "NEW", indexes: ["NDX"] },
    ],
    archive: new Set(["AAPL"]),
    manifest,
    requests: [{ ticker: "SOFI" }, { ticker: "AAPL" }],
    monthEnd: "2026-11-30",
    now: NOW,
  });
  assert.deepEqual(
    plan.map((p) => `${p.ticker}:${p.origin}:${p.reason}`),
    ["RACE:extra:missing", "RETRY:index:missing", "SOFI:request:missing", "OLD:index:new_month"],
  );
});

test("request queue is deduplicated and bounded per day", () => {
  let q = emptyRequestQueue("2026-12-22");
  let r = enqueueRatingRequest(q, "SOFI", NOW, "2026-12-22");
  assert.equal(r.result, "queued");
  q = r.queue;
  assert.equal(enqueueRatingRequest(q, "SOFI", NOW, "2026-12-22").result, "already_queued");
  for (let i = 1; i < PREVIEW_REQUESTS_PER_DAY; i++) q = enqueueRatingRequest(q, `T${i}`, NOW, "2026-12-22").queue;
  assert.equal(enqueueRatingRequest(q, "ONEMORE", NOW, "2026-12-22").result, "daily_limit");
  r = enqueueRatingRequest(q, "ONEMORE", NOW, "2026-12-23");
  assert.equal(r.result, "queued", "counter resets the next day");
});

function deps(opts: { viewer?: boolean; pro?: boolean; covered?: string[]; requests?: boolean }) {
  const enqueued: string[] = [];
  const d: RatingHandlerDeps = {
    resolveViewer: async () => (opts.viewer === false ? null : { userId: "u1" }),
    resolveIsPro: async () => !!opts.pro,
    isCovered: (t) => (opts.covered ?? []).includes(t),
    loadPayload: async () => null,
    previewRequests:
      opts.requests === false
        ? undefined
        : {
            status: (t) => (enqueued.includes(t) ? "queued" : null),
            enqueue: (t) => {
              enqueued.push(t);
              return "queued";
            },
          },
  };
  return { d, enqueued };
}

test("on-demand request: Pro only, same-origin, private, no provider call in the handler", async () => {
  const anon = await handleRatingCoverageRequest("SOFI", deps({ viewer: false }).d);
  assert.equal(anon.status, 401);
  const free = deps({ pro: false });
  assert.equal((await handleRatingCoverageRequest("SOFI", free.d)).status, 403);
  assert.deepEqual(free.enqueued, []);
  assert.equal((await handleRatingCoverageRequest("../x", deps({ pro: true }).d)).status, 400);
  assert.equal((await handleRatingCoverageRequest("SOFI", deps({ pro: true, requests: false }).d)).status, 404);

  const pro = deps({ pro: true });
  const res = await handleRatingCoverageRequest("sofi", pro.d, new Headers({ host: "localhost:3000", origin: "http://localhost:3000" }));
  assert.equal(res.status, 202);
  assert.equal(res.headers.get("cache-control"), "private, no-store, max-age=0");
  assert.deepEqual(await res.json(), { ticker: "SOFI", status: "queued" });
  assert.deepEqual(pro.enqueued, ["SOFI"]);

  const cross = await handleRatingCoverageRequest("SOFI", pro.d, new Headers({ host: "localhost:3000", origin: "https://evil.example" }));
  assert.equal(cross.status, 403);
  const covered = await handleRatingCoverageRequest("RACE", deps({ pro: true, covered: ["RACE"] }).d);
  assert.deepEqual(await covered.json(), { ticker: "RACE", status: "covered" });
});

test("not-covered response offers requests to Pro only", async () => {
  const pro = await (await handleRatingRequest("SOFI", deps({ pro: true }).d)).json();
  assert.deepEqual(pro.request, { status: "available" });
  const free = await (await handleRatingRequest("SOFI", deps({ pro: false }).d)).json();
  assert.equal(free.request, undefined);
  const off = await (await handleRatingRequest("SOFI", deps({ pro: true, requests: false }).d)).json();
  assert.equal(off.request, undefined);
});

test("store: archive wins over Preview, Preview payloads are labelled, free stays locked for Preview tickers", async () => {
  const load = (Module as unknown as { _load: (r: string, ...a: unknown[]) => unknown })._load;
  (Module as unknown as { _load: (r: string, ...a: unknown[]) => unknown })._load = (r, ...a) => (r === "server-only" ? {} : load(r, ...a));
  const dir = mkdtempSync(path.join(os.tmpdir(), "finr-preview-"));
  process.env.FINSEPA_RATING_DATA_DIR = dir;
  const dates = ["2026-11-27", "2026-11-30", "2026-12-01"];
  const row = (m: string) => [m, null, null, 12, "2026-11-01", "2026-02-01", -2, 60, 60, 60, 60, 60, ...Array(19).fill(1)];
  const record = (ticker: string, name: string) => ({ version: 1, ticker, name, sector: "Tech", dates, closes: [10, 11, 12], months: [row("2026-11-30")], base: [], pct: {} });
  mkdirSync(path.join(dir, "tickers"), { recursive: true });
  mkdirSync(path.join(dir, "provider/tickers"), { recursive: true });
  writeFileSync(
    path.join(dir, "manifest.json"),
    JSON.stringify({ importedAt: "2026-12-01T00:00:00Z", source: { label: "Archive", archives: [], note: "n" }, tickers: ["AAA"], lastClose: "2026-12-01" }),
  );
  writeFileSync(path.join(dir, "tickers/AAA.json"), JSON.stringify(record("AAA", "Archive AAA")));
  writeFileSync(path.join(dir, "provider/tickers/AAA.json"), JSON.stringify(record("AAA", "Preview AAA")));
  writeFileSync(path.join(dir, "provider/tickers/RACE.json"), JSON.stringify(record("RACE", "Ferrari")));
  const entry = { generatedAt: "2026-12-22T00:00:00Z", through: "2026-12-01", lastMonth: "2026-11-30", reportCurrency: "EUR", notes: [], origin: "extra" };
  writeFileSync(path.join(dir, "provider/manifest.json"), JSON.stringify({ ...emptyProviderManifest(""), entries: { AAA: entry, RACE: entry } }));

  const store = await import("./store.server");
  assert.equal(store.ratingCoverageKind("AAA"), "archive");
  assert.equal(store.ratingCoverageKind("RACE"), "preview");
  assert.equal(store.isArchiveRatingCovered("RACE"), false, "alerts use archive coverage only");
  assert.deepEqual(store.listRatingTickers(), ["AAA", "RACE"]);
  assert.deepEqual(store.listArchiveTickers(), ["AAA"]);
  assert.equal(store.loadRatingRecord("AAA")!.name, "Archive AAA");
  assert.equal(store.loadRatingPayload("AAA")!.coverage.kind, "archive");
  const race = store.loadRatingPayload("RACE")!;
  assert.equal(race.coverage.kind, "preview");
  assert.ok(race.coverage.kind === "preview" && race.coverage.fxConverted && race.coverage.reportCurrency === "EUR");
  assert.match(race.provenance.archive.note, /Not archive parity/);
  assert.equal(race.current?.opportunity, false);
  assert.deepEqual(race.opportunityPeriods, []);

  const live: RatingHandlerDeps = {
    resolveViewer: async () => ({ userId: "u" }),
    resolveIsPro: async () => false,
    isCovered: store.isRatingCovered,
    loadPayload: async (t) => store.loadRatingPayload(t),
  };
  const locked = await handleRatingRequest("RACE", live);
  assert.equal(locked.status, 403);
  assert.equal((await locked.json()).access, "locked");
  const proRes = await handleRatingRequest("RACE", { ...live, resolveIsPro: async () => true });
  assert.equal(proRes.status, 200);
  assert.equal((await proRes.json()).coverage.kind, "preview");
});
