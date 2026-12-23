/**
 * Scheduled Preview regeneration keeps bulk-validated OTCQX/OTCQB records refreshable while new
 * listings and Pro requests stay major-exchange only. Temp data dir, fake provider (no network).
 *   npx tsx --test lib/finsepa-rating/preview-runner-otc.test.ts
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import Module from "node:module";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

const dir = mkdtempSync(path.join(os.tmpdir(), "finr-otc-"));
const NOW = new Date("2026-12-22T15:03:00Z");
const realFetch = globalThis.fetch;
const fundamentalsFor: string[] = [];

let runner: typeof import("./preview-runner.server");

before(async () => {
  const load = (Module as unknown as { _load: (r: string, ...a: unknown[]) => unknown })._load;
  (Module as unknown as { _load: (r: string, ...a: unknown[]) => unknown })._load = (r, ...a) => (r === "server-only" ? {} : load(r, ...a));
  process.env.FINSEPA_RATING_DATA_DIR = dir;
  process.env.EODHD_API_KEY = "test-key";
  const { emptyProviderManifest, PREVIEW_METHOD_VERSION } = await import("./preview");
  const manifest = emptyProviderManifest(NOW.toISOString());
  manifest.entries.OTCW = {
    generatedAt: "2026-11-05T00:00:00Z", through: "2026-10-30", lastMonth: "2026-10-30", reportCurrency: "USD",
    notes: [], origin: "extra", reports: 8, method: PREVIEW_METHOD_VERSION,
  };
  mkdirSync(path.join(dir, "provider", "tickers"), { recursive: true });
  mkdirSync(path.join(dir, "bulk"), { recursive: true });
  writeFileSync(path.join(dir, "provider", "manifest.json"), JSON.stringify(manifest));
  writeFileSync(
    path.join(dir, "provider", "requests.json"),
    JSON.stringify({ version: 1, day: "2026-12-22", acceptedToday: 2, items: [{ ticker: "OTCX", at: NOW.toISOString() }, { ticker: "OTCN", at: NOW.toISOString() }] }),
  );
  // OTCN is whitelisted but has no Preview record: still a new listing, so major-only.
  writeFileSync(path.join(dir, "bulk", "otc-published.json"), JSON.stringify(["OTCW", "OTCN"]));
  writeFileSync(path.join(dir, "universe.json"), JSON.stringify({ version: 1, fetchedAt: NOW.toISOString(), indexes: {}, members: [] }));

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { "content-type": "application/json" } });
    if (url.pathname === "/api/user") return json({ apiRequests: 0, dailyRateLimit: 100_000, extraLimit: 0 });
    const m = url.pathname.match(/^\/api\/fundamentals\/([A-Z-]+)\.US$/);
    if (m) {
      fundamentalsFor.push(m[1]!);
      return json({ General: { Code: m[1], Name: `${m[1]} Corp`, Type: "Common Stock", Exchange: "OTCQX", CurrencyCode: "USD", Sector: "Industrials", Industry: "Tools" } });
    }
    return json([]);
  }) as typeof fetch;
  runner = await import("./preview-runner.server");
});

after(() => {
  globalThis.fetch = realFetch;
  rmSync(dir, { recursive: true, force: true });
});

test("whitelisted OTC record passes the exchange check on refresh; OTC requests and unrecorded listings stay major-only", async () => {
  assert.deepEqual([...runner.loadBulkOtcWhitelist()].sort(), ["OTCN", "OTCW"]);
  const out = await runner.runPreviewGeneration({ trigger: "test", now: NOW, refreshUniverse: "never" });
  assert.equal(out.status, "ran");
  assert.deepEqual([...fundamentalsFor].sort(), ["OTCN", "OTCW", "OTCX"]);
  const manifest = JSON.parse(readFileSync(path.join(dir, "provider", "manifest.json"), "utf8")) as {
    entries: Record<string, unknown>;
    gaps: Record<string, { error: string }>;
  };
  assert.equal(manifest.gaps.OTCW?.error, "provider_prices_empty", "reached the price fetch, so the OTC exchange was accepted");
  assert.equal(manifest.gaps.OTCX?.error, "non_us_listing", "Pro request for an OTC listing keeps the major-exchange policy");
  assert.equal(manifest.gaps.OTCN?.error, "non_us_listing", "whitelist alone never admits a listing without a record");
  assert.ok(manifest.entries.OTCW, "a failed refresh keeps the previous OTC record");
  assert.equal(manifest.entries.OTCX, undefined);
});
