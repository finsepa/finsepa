/**
 * Stale-archive Preview fallback: merge rules, provider-failure guard, planning and store serving.
 *   npx tsx --test lib/finsepa-rating/stale-fallback.test.ts
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import Module from "node:module";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import type { RatingMonthlyRow } from "./cadence";
import { handleRatingRequest, type RatingHandlerDeps } from "./handler";
import { PREVIEW_METHOD_VERSION, emptyProviderManifest, planPreviewTargets, providerRegression, type RatingProviderEntry } from "./preview";
import type { RatingTickerRecord } from "./record";
import { addDaysYmd, isUsEquitySession } from "./sessions";
import { isArchiveStaleAt, isRowScorable, mergeArchiveWithFallback } from "./stale-fallback";

const NOW = new Date("2026-12-22T15:00:00Z");
const MONTHS = ["2026-08-31", "2026-09-30", "2026-10-30", "2026-11-30"];

function sessions(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDaysYmd(d, 1)) if (isUsEquitySession(d)) out.push(d);
  return out;
}

const row = (m: string, scorable: boolean, score = 60): RatingMonthlyRow =>
  [m, null, null, scorable ? 19 : 10, "2026-08-01", "2026-02-01", -2, score, score, score, scorable ? score : null, score, ...Array(19).fill(1)] as RatingMonthlyRow;

function record(ticker: string, months: RatingMonthlyRow[], to = "2026-12-01"): RatingTickerRecord {
  const dates = sessions("2026-08-03", to);
  return { version: 1, ticker, name: ticker, sector: "Financials", dates, closes: dates.map((_, i) => 100 + i), months, base: [], pct: {} } as RatingTickerRecord;
}

test("row gate mirrors the cadence: ≥12 metrics, five categories, filings before the month end", () => {
  assert.equal(isRowScorable(row("2026-11-30", true)), true);
  assert.equal(isRowScorable(row("2026-11-30", false)), false);
  const late = row("2026-11-30", true);
  late[4] = "2026-11-30";
  assert.equal(isRowScorable(late), false);
});

test("merge replaces only trailing unscorable months (max 3) and never earlier archive history", () => {
  const archive = record("JPM", [row("2026-07-31", false), row(MONTHS[0]!, true, 70), ...MONTHS.slice(1).map((m) => row(m, false))]);
  const preview = record("JPM", MONTHS.map((m) => row(m, true, 40)));
  assert.equal(isArchiveStaleAt(archive, "2026-12-01"), true);
  const merged = mergeArchiveWithFallback(archive, preview)!;
  assert.equal(merged.previewFrom, "2026-09-30");
  assert.deepEqual(merged.record.months.slice(0, 2), archive.months.slice(0, 2), "July and August stay archived");
  assert.deepEqual(merged.record.months.slice(2).map((r) => r[7]), [40, 40, 40]);
  assert.equal(archive.months.at(-1)![7], 60, "input record is not modified");

  const longGap = record("WFC", [row("2026-06-30", false), ...MONTHS.map((m) => row(m, false))]);
  const m2 = mergeArchiveWithFallback(longGap, preview)!;
  assert.equal(m2.previewFrom, "2026-09-30", "at most 3 months");
  assert.equal(m2.record.months[1]![7], 60);

  const noLatest = record("X", MONTHS.slice(0, 3).map((m) => row(m, true, 40)));
  assert.equal(mergeArchiveWithFallback(archive, noLatest), null, "latest month must be covered");
});

test("provider-failure guard keeps the previous record", () => {
  const entry: RatingProviderEntry = { generatedAt: "", through: "2026-12-01", lastMonth: "2026-11-30", reportCurrency: "USD", notes: [], origin: "index", reports: 40, method: PREVIEW_METHOD_VERSION };
  const prev = { record: record("A", MONTHS.map((m) => row(m, true))), entry };
  const same = { record: record("A", MONTHS.map((m) => row(m, true))), reports: 40 };
  assert.equal(providerRegression(null, same), null);
  assert.equal(providerRegression(prev, same), null);
  assert.equal(providerRegression(prev, { ...same, record: record("A", same.record.months, "2026-11-20") }), "last_close_regressed");
  assert.equal(providerRegression(prev, { ...same, record: { ...same.record, dates: same.record.dates.slice(40) } }), "price_history_shrank");
  assert.equal(providerRegression(prev, { ...same, record: { ...same.record, months: same.record.months.slice(0, 3) } }), "last_month_regressed");
  assert.equal(providerRegression(prev, { ...same, reports: 20 }), "reports_shrank");
  assert.equal(providerRegression({ ...prev, entry: { ...entry, method: 1 } }, { ...same, reports: 20 }), null, "method change may legitimately drop reports");
});

test("plan: stale archive members get a fallback Preview, fresh archive members never do", () => {
  const plan = planPreviewTargets({
    universe: [
      { ticker: "JPM", indexes: ["GSPC", "DJI"] },
      { ticker: "AAPL", indexes: ["GSPC"] },
      { ticker: "SOFI", indexes: ["GSPC"] },
    ],
    archive: new Set(["JPM", "AAPL"]),
    manifest: emptyProviderManifest(NOW.toISOString()),
    requests: [{ ticker: "AAPL" }],
    monthEnd: "2026-11-30",
    now: NOW,
    staleArchive: new Set(["JPM"]),
  });
  assert.deepEqual(plan.map((p) => `${p.ticker}:${p.origin}:${p.reason}`), ["JPM:stale_fallback:missing", "SOFI:index:missing"]);
});

test("store: fallback served only when fresh and archive stale; archive wins when fresh; alerts stay archive-only", async () => {
  const load = (Module as unknown as { _load: (r: string, ...a: unknown[]) => unknown })._load;
  (Module as unknown as { _load: (r: string, ...a: unknown[]) => unknown })._load = (r, ...a) => (r === "server-only" ? {} : load(r, ...a));
  const dir = mkdtempSync(path.join(os.tmpdir(), "finr-fallback-"));
  process.env.FINSEPA_RATING_DATA_DIR = dir;
  mkdirSync(path.join(dir, "tickers"), { recursive: true });
  mkdirSync(path.join(dir, "provider/tickers"), { recursive: true });
  const write = (rel: string, body: unknown) => writeFileSync(path.join(dir, rel), JSON.stringify(body));
  write("manifest.json", { importedAt: "2026-12-01T00:00:00Z", source: { label: "Archive", archives: [], note: "n" }, tickers: ["JPM", "AAPL", "OLD"], lastClose: "2026-12-01" });
  const staleArchive = [row(MONTHS[0]!, true, 70), ...MONTHS.slice(1).map((m) => row(m, false))];
  write("tickers/JPM.json", record("JPM", staleArchive));
  write("tickers/OLD.json", record("OLD", staleArchive));
  write("tickers/AAPL.json", record("AAPL", MONTHS.map((m) => row(m, true, 80))));
  write("provider/tickers/JPM.json", record("JPM", MONTHS.map((m) => row(m, true, 40))));
  write("provider/tickers/AAPL.json", record("AAPL", MONTHS.map((m) => row(m, true, 10))));
  write("provider/tickers/OLD.json", record("OLD", MONTHS.slice(0, 2).map((m) => row(m, true, 40))));
  const entry = { generatedAt: "2026-12-22T00:00:00Z", through: "2026-12-01", lastMonth: "2026-11-30", reportCurrency: "USD", notes: [], origin: "stale_fallback" };
  write("provider/manifest.json", { ...emptyProviderManifest(""), entries: { JPM: entry, AAPL: entry, OLD: entry } });

  const store = await import("./store.server");
  assert.deepEqual(store.listStaleArchiveTickers().sort(), ["JPM", "OLD"]);

  const jpm = store.loadRatingPayload("JPM")!;
  assert.equal(jpm.asOf.stale, false);
  assert.ok(jpm.coverage.kind === "archive" && jpm.coverage.previewFrom === "2026-09-30" && jpm.coverage.archiveScored === "2026-09-29");
  assert.equal(jpm.current?.opportunity, false);
  assert.equal(store.loadRatingRecord("JPM")!.months.at(-1)![7], 60, "archived record unchanged");

  const alerts = store.loadRatingPayload("JPM", { archiveOnly: true })!;
  assert.equal(alerts.asOf.stale, true, "alerts never see Preview rows");
  assert.equal(alerts.coverage.kind === "archive" && alerts.coverage.previewFrom, undefined);

  const aapl = store.loadRatingPayload("AAPL")!;
  assert.ok(aapl.coverage.kind === "archive" && !aapl.coverage.previewFrom, "fresh archive is used alone");
  assert.equal(aapl.current?.score, 80);

  const old = store.loadRatingPayload("OLD")!;
  assert.equal(old.asOf.stale, true, "a Preview that doesn't reach the latest month is not served");

  const live: RatingHandlerDeps = {
    resolveViewer: async () => ({ userId: "u" }),
    resolveIsPro: async () => false,
    isCovered: store.isRatingCovered,
    loadPayload: async (t) => store.loadRatingPayload(t),
  };
  const free = await handleRatingRequest("JPM", live);
  assert.equal(free.status, 403);
  assert.equal(free.headers.get("cache-control"), "private, no-store, max-age=0");
  const pro = await (await handleRatingRequest("JPM", { ...live, resolveIsPro: async () => true })).json();
  assert.equal(pro.coverage.previewFrom, "2026-09-30");
});
