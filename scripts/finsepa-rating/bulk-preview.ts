/**
 * Resumable local bulk Preview backfill toward a total of unique rated listings. Separate from the
 * daily scheduler and the Pro request queue (their caps and guards are untouched): its own credit
 * cap, quota reserve, request pacing, lock, checkpoints and progress log. Generation, quality rules
 * and the publish path are the existing Preview pipeline; only listings whose score is current
 * (not stale) are published. Never prints keys, URLs or provider payloads.
 *
 *   NODE_OPTIONS="--require ./tmp/stub-server-only.cjs" npx tsx --env-file=.env.local \
 *     scripts/finsepa-rating/bulk-preview.ts --goal 5000 --max-credits 75000 --workers 16 --log tmp/rating-5000.log
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import { buildRatingPayload } from "@/lib/finsepa-rating/build";
import {
  bulkBudgetAllows,
  createRequestPacer,
  dedupeOtcByCompany,
  isFundOrShell,
  isRetryableBulkError,
  OTC_QUALITY_EXCHANGES,
  selectBulkCandidates,
  selectExpandCandidates,
  type BulkEodRow,
  type BulkCandidate,
  type BulkScreenerRow,
  type BulkSymbolRow,
} from "@/lib/finsepa-rating/bulk";
import { PREVIEW_METHOD_VERSION, previewCoverage, previewSource, type RatingProviderEntry, type RatingProviderManifest } from "@/lib/finsepa-rating/preview";
import { fetchProviderInputs, newSharedSeries, PROVIDER_HISTORY_FROM } from "@/lib/finsepa-rating/provider-fetch.server";
import { generateProviderRecord, parseEodBars } from "@/lib/finsepa-rating/provider-generate";
import { eodhdJson, eodhdQuota, type ProviderCallCounter } from "@/lib/finsepa-rating/provider.server";
import { loadCrossSection, lockFile as providerLockFile } from "@/lib/finsepa-rating/preview-runner.server";
import type { RatingTickerRecord } from "@/lib/finsepa-rating/record";
import { acquireFileLock } from "@/lib/finsepa-rating/refresh-runner.server";
import { latestCompletedSession, newYorkClock } from "@/lib/finsepa-rating/sessions";
import { isRatingCovered, listRatingTickers, providerDir, ratingDataDir, writeProviderManifest, writeProviderRecord } from "@/lib/finsepa-rating/store.server";
import { getEodhdApiKey } from "@/lib/env/server";
import { traceEodhdHttp } from "@/lib/market/provider-trace";

const args = process.argv.slice(2);
const opt = (name: string, def: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1]! : def;
};
const GOAL = Number(opt("goal", "5000"));
const MAX_CREDITS = Number(opt("max-credits", "75000"));
const WORKERS = Math.min(20, Math.max(1, Number(opt("workers", "18"))));
const RESERVE = Number(opt("reserve", "10000"));
const PER_HOUR = Number(opt("requests-per-hour", "3800"));
const LOG = opt("log", "tmp/rating-5000.log");
const CANDIDATES_ONLY = args.includes("--candidates-only");
const EXPAND = args.includes("--expand");
const MAX_ATTEMPTS = 2;
/** Fundamentals 10 + daily bars 1 + splits 1, plus up to 2 shared series. */
const PER_LISTING = 14;
const SCREENER_CREDITS = 5;
const CANDIDATE_CREDIT_CAP = 2_000;
const COMMIT_EVERY = 20;
const COMMIT_MS = 20_000;
const QUOTA_CHECK_EVERY = 150;
const FX_PREWARM = ["EUR", "GBP", "CNY", "TWD", "DKK", "JPY", "CHF", "CAD", "BRL", "INR", "HKD", "KRW", "SEK", "NOK", "ILS", "AUD", "MXN", "ZAR", "SGD", "ARS", "CLP", "COP", "PEN", "IDR", "PHP", "THB", "NZD", "PLN", "TRY"];
const SCREENER_BANDS: [number, number | null][] = [
  [5e6, 1.5e7], [1.5e7, 3e7], [3e7, 5e7], [5e7, 1e8], [1e8, 2e8], [2e8, 3.5e8], [3.5e8, 5e8], [5e8, 7.5e8], [7.5e8, 1e9], [1e9, 1.5e9],
  [1.5e9, 2.5e9], [2.5e9, 4e9], [4e9, 7e9], [7e9, 12e9], [12e9, 25e9], [25e9, 60e9], [60e9, null],
];

type TickerState = { status: "generated" | "failed" | "unusable" | "skipped_covered" | "unpublished"; note: string; attempts: number; at: string; tier?: "major" | "otc" };
type CandidatesFile = { builtAt: string; candidates: BulkCandidate[]; otc?: BulkCandidate[]; excluded?: string[] };
type BulkState = {
  version: 1;
  startedAt: string;
  updatedAt: string;
  credits: number;
  calls: number;
  throttled: number;
  candidates: { builtAt: string; count: number; credits: number } | null;
  tickers: Record<string, TickerState>;
};

const bulkDir = () => path.join(ratingDataDir(), "bulk");
const stateFile = () => path.join(bulkDir(), "state.json");
const candidatesFile = () => path.join(bulkDir(), "candidates.json");
const otcPublishedFile = () => path.join(bulkDir(), "otc-published.json");
const expandFile = () => path.join(bulkDir(), "expand-universe.json");
type ExpandUniverse = { builtAt: string; through: string; historyDate: string; symbols: BulkSymbolRow[]; last: BulkEodRow[]; history: BulkEodRow[] };

/** Symbol list (1 credit) + two bulk end-of-day snapshots (100 each); derived fields only. */
async function loadExpandUniverse(state: BulkState, through: string, historyDate: string): Promise<ExpandUniverse | null> {
  const cached = readJson<ExpandUniverse>(expandFile());
  if (cached && cached.through === through && Date.now() - Date.parse(cached.builtAt) < 24 * 3600_000) return cached;
  const raw = await eodhdList<Record<string, unknown>[]>("exchange-symbol-list/US", "finsepaRating.bulkSymbols");
  state.credits += 1;
  if (!Array.isArray(raw)) return null;
  const keep = /^(NYSE|NASDAQ|NYSE ARCA|NYSE MKT|NYSE AMERICAN|AMEX|BATS|CBOE BZX|NYSEARCA|OTCQX|OTCQB)$/i;
  const symbols: BulkSymbolRow[] = raw
    .map((r) => ({ code: String(r.Code ?? ""), name: String(r.Name ?? ""), exchange: String(r.Exchange ?? ""), type: String(r.Type ?? ""), currency: String(r.Currency ?? ""), isin: typeof r.Isin === "string" && r.Isin ? r.Isin : null }))
    .filter((r) => keep.test(r.exchange));
  const bulk = async (date: string) => {
    state.credits += 100;
    const rows = await eodhdList<Record<string, unknown>[]>(`eod-bulk-last-day/US?date=${date}`, "finsepaRating.bulkEod");
    if (!Array.isArray(rows)) return null;
    return rows
      .filter((r) => String(r.date ?? "") === date)
      .map((r) => ({ code: String(r.code ?? ""), close: num(r.close) ?? 0, volume: num(r.volume) ?? 0 }));
  };
  const last = await bulk(through);
  const history = await bulk(historyDate);
  if (!last?.length || !history?.length) return null;
  const u: ExpandUniverse = { builtAt: new Date().toISOString(), through, historyDate, symbols, last, history };
  writeAtomicJson(expandFile(), u);
  return u;
}

function writeAtomicJson(file: string, value: unknown) {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value));
  renameSync(tmp, file);
}
function readJson<T>(file: string): T | null {
  try {
    return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as T) : null;
  } catch {
    return null;
  }
}
function log(event: string, data: Record<string, unknown> = {}) {
  mkdirSync(path.dirname(LOG), { recursive: true });
  appendFileSync(LOG, `${JSON.stringify({ at: new Date().toISOString(), event, ...data })}\n`);
}
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

// Pace every EODHD request of this process; a throttled response pauses all workers.
const pacer = createRequestPacer(PER_HOUR);
let throttled = 0;
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (!url.startsWith("https://eodhd.com/")) return realFetch(input, init);
  // Throttled responses aren't billed: wait out Retry-After, then retry (at most twice).
  for (let attempt = 0; ; attempt++) {
    await pacer.take();
    const res = await realFetch(input, init);
    if (res.status !== 429) {
      const remaining = Number(res.headers.get("x-ratelimit-remaining"));
      if (res.headers.has("x-ratelimit-remaining") && Number.isFinite(remaining) && remaining < 60) pacer.pause(15_000);
      return res;
    }
    throttled++;
    const after = Number(res.headers.get("retry-after"));
    pacer.pause(Number.isFinite(after) && after > 0 ? Math.min(after, 300) * 1000 : 60_000);
    if (attempt >= 2) return res;
  }
}) as typeof fetch;

async function eodhdList<T>(pathAndQuery: string, scope: string): Promise<T | null> {
  const key = getEodhdApiKey();
  if (!key || !traceEodhdHttp(scope)) return null;
  try {
    const sep = pathAndQuery.includes("?") ? "&" : "?";
    const res = await fetch(`https://eodhd.com/api/${pathAndQuery}${sep}api_token=${encodeURIComponent(key)}&fmt=json`, { cache: "no-store", signal: AbortSignal.timeout(90_000) });
    return res.ok ? ((await res.json()) as T) : null;
  } catch {
    return null;
  }
}

const num = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};

async function buildCandidates(state: BulkState): Promise<CandidatesFile | null> {
  let credits = 0;
  const rawSymbols = await eodhdList<Record<string, unknown>[]>("exchange-symbol-list/US", "finsepaRating.bulkSymbols");
  credits += 1;
  if (!Array.isArray(rawSymbols)) return null;
  const symbols: BulkSymbolRow[] = rawSymbols.map((r) => ({
    code: String(r.Code ?? ""),
    name: String(r.Name ?? ""),
    exchange: String(r.Exchange ?? ""),
    type: String(r.Type ?? ""),
    currency: String(r.Currency ?? ""),
    isin: typeof r.Isin === "string" && r.Isin ? r.Isin : null,
  }));
  const screener: BulkScreenerRow[] = [];
  const page = async (lo: number, hi: number | null, offset: number) => {
    if (credits + SCREENER_CREDITS > CANDIDATE_CREDIT_CAP) return null;
    const filters: [string, string, number | string][] = [["exchange", "=", "us"], ["market_capitalization", ">=", lo]];
    if (hi != null) filters.push(["market_capitalization", "<", hi]);
    const q = new URLSearchParams({ sort: "market_capitalization.desc", limit: "100", offset: String(offset), filters: JSON.stringify(filters) });
    credits += SCREENER_CREDITS;
    const body = await eodhdList<{ data?: Record<string, unknown>[] }>(`screener?${q}`, "finsepaRating.bulkScreener");
    if (!body || !Array.isArray(body.data)) return null;
    return body.data.map((r) => ({
      code: String(r.code ?? ""), marketCap: num(r.market_capitalization) ?? 0, close: num(r.adjusted_close), avgVolume: num(r.avgvol_200d),
      industry: typeof r.industry === "string" ? r.industry : "",
    }));
  };
  const band = async (lo: number, hi: number | null, depth = 0): Promise<boolean> => {
    const rows: BulkScreenerRow[] = [];
    for (let offset = 0; offset < 1000; offset += 100) {
      const p = await page(lo, hi, offset);
      if (!p) return false;
      rows.push(...p);
      if (p.length < 100) {
        screener.push(...rows);
        return true;
      }
    }
    if (depth >= 4) {
      screener.push(...rows);
      return true;
    }
    const mid = Math.sqrt(lo * (hi ?? lo * 8));
    return (await band(mid, hi, depth + 1)) && (await band(lo, mid, depth + 1));
  };
  let bandsOk = 0;
  for (const [lo, hi] of [...SCREENER_BANDS].reverse()) if (await band(lo, hi)) bandsOk++;
  state.credits += credits;
  const excluded = new Set<string>();
  const candidates = selectBulkCandidates(symbols, screener, (t) => isRatingCovered(t), { excluded });
  const otc = selectBulkCandidates(symbols, screener, (t) => isRatingCovered(t), { tier: "otc", excluded });
  state.candidates = { builtAt: new Date().toISOString(), count: candidates.length + otc.length, credits };
  const file: CandidatesFile = { builtAt: state.candidates.builtAt, candidates, otc, excluded: [...excluded].sort() };
  writeAtomicJson(candidatesFile(), file);
  log("candidates", {
    symbols: symbols.length, screenerRows: screener.length, bandsOk, bands: SCREENER_BANDS.length, candidates: candidates.length,
    liquid: candidates.filter((c) => c.liquid).length, otc: otc.length, excludedFundOrShell: excluded.size, credits,
  });
  return file;
}

async function prewarmShared(through: string, counter: ProviderCallCounter) {
  const shared = newSharedSeries();
  const closes = async (symbol: string) =>
    parseEodBars(await eodhdJson("eod", symbol, { from: PROVIDER_HISTORY_FROM, to: through, period: "d", order: "a" }, counter)).map((b) => ({ date: b.date, close: b.close }));
  shared.spx = await closes("GSPC.INDX");
  for (const cur of FX_PREWARM) {
    const s = await closes(`${cur}USD.FOREX`);
    if (s.length) shared.fx.set(cur, s);
  }
  return shared;
}

function readManifestFresh(): RatingProviderManifest {
  return JSON.parse(readFileSync(path.join(providerDir(), "manifest.json"), "utf8")) as RatingProviderManifest;
}

async function withProviderLock<T>(fn: () => T): Promise<T | null> {
  for (let i = 0; i < 300; i++) {
    const release = acquireFileLock(providerLockFile(), new Date());
    if (release) {
      try {
        return fn();
      } finally {
        release();
      }
    }
    await sleep(2_000);
  }
  return null;
}

/** Removes bulk-published Preview records (caller holds the provider lock). */
function unpublish(tickers: string[], state: BulkState): number {
  const manifest = readManifestFresh();
  let removed = 0;
  for (const t of tickers) {
    if (!manifest.entries[t] || state.tickers[t]?.status !== "generated") continue;
    delete manifest.entries[t];
    rmSync(path.join(providerDir(), "tickers", `${t}.json`), { force: true });
    rmSync(path.join(ratingDataDir(), "current", `${t}.json`), { force: true });
    state.tickers[t] = { ...state.tickers[t]!, status: "unpublished", note: "fund_or_spac" };
    removed++;
  }
  manifest.updatedAt = new Date().toISOString();
  writeProviderManifest(manifest);
  return removed;
}

async function main() {
  const now = new Date();
  const lockPath = path.join(bulkDir(), ".bulk.lock");
  mkdirSync(bulkDir(), { recursive: true });
  const releaseBulk = acquireFileLock(lockPath, now);
  if (!releaseBulk) {
    log("locked");
    console.log("another bulk run holds the lock");
    return;
  }
  const heartbeat = setInterval(() => writeFileSync(lockPath, JSON.stringify({ pid: process.pid, at: new Date().toISOString() })), 60_000);
  const state: BulkState = readJson<BulkState>(stateFile()) ?? {
    version: 1, startedAt: now.toISOString(), updatedAt: now.toISOString(), credits: 0, calls: 0, throttled: 0, candidates: null, tickers: {},
  };
  const save = () => {
    state.updatedAt = new Date().toISOString();
    state.throttled += throttled;
    throttled = 0;
    writeAtomicJson(stateFile(), state);
  };
  let stopping = false;
  for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => {
    stopping = true;
    log("signal", { sig });
  });

  try {
    const rated = new Set(listRatingTickers());
    const day = newYorkClock(now).ymd;
    const through = latestCompletedSession(now);
    let quota = await eodhdQuota();
    const available = () => (quota && quota.limit ? quota.limit - quota.used + quota.extra : null);
    const startAvailable = available();
    log("start", { goal: GOAL, rated: rated.size, maxCredits: MAX_CREDITS, spent: state.credits, workers: WORKERS, perHour: PER_HOUR, reserve: RESERVE, available: available(), through });
    if (available() == null || available()! < RESERVE + 1_000) {
      log("stop", { reason: "quota_unavailable", available: available() });
      return;
    }

    const cached = readJson<CandidatesFile>(candidatesFile());
    let file = cached?.otc && Date.now() - Date.parse(cached.builtAt) < 24 * 3600_000 ? cached : null;
    if (!file) file = await buildCandidates(state);
    save();
    if (!file) {
      log("stop", { reason: "candidates_failed" });
      return;
    }
    const otc = dedupeOtcByCompany(file.otc ?? [], file.candidates.map((c) => c.name));
    log("otc_fallback", { listed: file.otc?.length ?? 0, afterCompanyDedupe: otc.length });
    const candidates = [...file.candidates, ...otc];
    const tierOf = new Map(candidates.map((c) => [c.ticker, c.tier]));

    // Audit: unpublish bulk-added listings now classified as closed-end funds or SPACs.
    const excluded = new Set(file.excluded ?? []);
    const toRemove = Object.entries(state.tickers).filter(([t, v]) => v.status === "generated" && excluded.has(t)).map(([t]) => t);
    if (toRemove.length) {
      const removed = await withProviderLock(() => unpublish(toRemove, state));
      for (const t of toRemove) rated.delete(t);
      log("audit_unpublished", { tickers: toRemove, removed });
      save();
    }
    log("audit", { checkedPublished: Object.values(state.tickers).filter((v) => v.status === "generated").length, unpublished: toRemove.length });

    let expandQueue: BulkCandidate[] | null = null;
    if (EXPAND) {
      const historyDate = latestCompletedSession(new Date(Date.parse(`${through}T23:00:00Z`) - 390 * 86_400_000));
      const u = await loadExpandUniverse(state, through, historyDate);
      save();
      if (!u) {
        log("stop", { reason: "expand_universe_failed" });
        return;
      }
      const tried = new Set(Object.keys(state.tickers));
      const ratedNames = u.symbols.filter((r) => rated.has(r.code.toUpperCase().replace(/\./g, "-")) || tried.has(r.code.toUpperCase())).map((r) => r.name);
      const rejected = new Map<string, string>();
      const list = selectExpandCandidates({ symbols: u.symbols, last: u.last, history: u.history, isRated: (t) => rated.has(t) || isRatingCovered(t), tried, ratedNames, rejected });
      const reasons: Record<string, number> = {};
      for (const r of rejected.values()) reasons[r] = (reasons[r] ?? 0) + 1;
      const dv = new Map(u.last.map((r) => [r.code.toUpperCase(), r.close * r.volume]));
      const majorRuleRejects = u.symbols
        .filter((r) => /^(NYSE|NASDAQ|NYSE ARCA|NYSE MKT|NYSE AMERICAN|AMEX|BATS)$/i.test(r.exchange) && ["ticker_shape", "fund_shell_or_derivative"].includes(rejected.get(r.code.toUpperCase()) ?? ""))
        .sort((a, b) => (dv.get(b.code.toUpperCase()) ?? 0) - (dv.get(a.code.toUpperCase()) ?? 0))
        .slice(0, 40)
        .map((r) => `${r.code}:${r.name.slice(0, 40)}:${rejected.get(r.code.toUpperCase())}`);
      log("expand_candidates", { historyDate, symbols: u.symbols.length, lastRows: u.last.length, historyRows: u.history.length, candidates: list.length, major: list.filter((c) => c.tier === "major").length, otc: list.filter((c) => c.tier === "otc").length, rejected: reasons, majorRuleRejects });
      expandQueue = list;
    }
    if (CANDIDATES_ONLY) return;

    const xsection = (await withProviderLock(() => loadCrossSection())) ?? loadCrossSection();
    const sharedCounter: ProviderCallCounter = { calls: 0, credits: 0 };
    const shared = await prewarmShared(through, sharedCounter);
    state.credits += sharedCounter.credits;
    state.calls += sharedCounter.calls;
    save();

    const queue = expandQueue ?? candidates.filter((c) => {
      if (rated.has(c.ticker)) return false;
      const t = state.tickers[c.ticker];
      return !t || t.note === "pending_commit" || (t.status === "failed" && t.attempts < MAX_ATTEMPTS && isRetryableBulkError(t.note));
    });
    log("queue", { queued: queue.length, candidates: candidates.length, alreadyTried: Object.keys(state.tickers).length });

    let inFlight = 0;
    let sinceQuota = 0;
    let quotaSpentBase = state.credits;
    const pending: { record: RatingTickerRecord; entry: RatingProviderEntry }[] = [];
    let lastCommit = Date.now();
    const counts = { generated: 0, failed: 0, unusable: 0 };
    const t0 = Date.now();

    const commit = async () => {
      if (!pending.length) return;
      const batch = pending.splice(0);
      const done = await withProviderLock(() => {
        const manifest = readManifestFresh();
        let added = 0;
        for (const { record, entry } of batch) {
          const t = record.ticker;
          if (manifest.entries[t] || isRatingCovered(t)) {
            state.tickers[t] = { status: "skipped_covered", note: "covered_meanwhile", attempts: state.tickers[t]?.attempts ?? 1, at: entry.generatedAt };
            continue;
          }
          writeProviderRecord(record);
          manifest.entries[t] = entry;
          delete manifest.gaps[t];
          rated.add(t);
          added++;
          state.tickers[t] = { status: "generated", note: entry.notes.join(","), attempts: state.tickers[t]?.attempts ?? 1, at: entry.generatedAt, tier: state.tickers[t]?.tier ?? "major" };
        }
        manifest.updatedAt = new Date().toISOString();
        writeProviderManifest(manifest);
        return added;
      });
      if (done == null) {
        pending.unshift(...batch);
        log("commit_deferred", { reason: "provider_lock_busy", pending: pending.length });
        return;
      }
      lastCommit = Date.now();
      save();
      writeAtomicJson(otcPublishedFile(), Object.entries(state.tickers).filter(([, v]) => v.status === "generated" && v.tier === "otc").map(([t]) => t).sort());
      const mins = (Date.now() - t0) / 60_000;
      const rate = mins > 0 ? counts.generated / mins : 0;
      log("progress", {
        rated: rated.size, goal: GOAL, generated: counts.generated, otc: Object.values(state.tickers).filter((v) => v.status === "generated" && v.tier === "otc").length, failed: counts.failed, unusable: counts.unusable, credits: state.credits,
        available: available() == null ? null : available()! - (state.credits - quotaSpentBase), perMin: Number(rate.toFixed(1)),
        etaMin: rate > 0 ? Math.round((GOAL - rated.size) / rate) : null, throttled: state.throttled + throttled,
      });
    };

    let cursor = 0;
    const retries: BulkCandidate[] = [];
    const nextCandidate = (): BulkCandidate | null => retries.shift() ?? (cursor < queue.length ? queue[cursor++]! : null);
    let stopReason = "candidates_exhausted";

    const worker = async () => {
      for (;;) {
        if (stopping) return void (stopReason = "signal");
        if (rated.size + pending.length >= GOAL) return void (stopReason = "goal_reached");
        const avail = available() == null ? null : available()! - (state.credits - quotaSpentBase);
        if (!bulkBudgetAllows({ spent: state.credits, inFlight, cap: MAX_CREDITS, perListing: PER_LISTING, available: avail, reserve: RESERVE })) {
          return void (stopReason = state.credits + PER_LISTING > MAX_CREDITS - inFlight * PER_LISTING ? "credit_cap" : "quota_reserve");
        }
        const c = nextCandidate();
        if (!c) {
          if (inFlight > 0) {
            await sleep(2_000);
            if (retries.length) continue;
          }
          return;
        }
        inFlight++;
        const counter: ProviderCallCounter = { calls: 0, credits: 0 };
        const attempts = (state.tickers[c.ticker]?.attempts ?? 0) + 1;
        let error: string | null = null;
        const tier = c.tier ?? tierOf.get(c.ticker) ?? "major";
        try {
          let fetched = await fetchProviderInputs(c.ticker, through, day, shared, counter, tier === "otc" ? { exchanges: OTC_QUALITY_EXCHANGES } : {});
          if (!("error" in fetched)) {
            const f = fetched.inputs.fundamentals;
            if (isFundOrShell(f.name, f.industry) || (f.type && !/common stock|ordinary|depositary|adr/i.test(f.type))) fetched = { error: "excluded_fund_or_spac" };
          }
          const generated = "error" in fetched ? fetched : generateProviderRecord({ ...fetched.inputs, xsection });
          if ("error" in generated) error = generated.error;
          else {
            const fund = "inputs" in fetched ? fetched.inputs.fundamentals : null;
            const entry: RatingProviderEntry = {
              generatedAt: new Date().toISOString(),
              through: generated.record.dates.at(-1)!,
              lastMonth: String(generated.record.months.at(-1)![0]),
              reportCurrency: fund?.reportCurrency ?? null,
              notes: generated.notes,
              origin: "extra",
              reports: (fund?.quarterly.length ?? 0) + (fund?.annual.length ?? 0),
              method: PREVIEW_METHOD_VERSION,
            };
            const payload = buildRatingPayload(generated.record, previewSource(entry), null, previewCoverage(entry));
            if (!payload.current || payload.asOf.stale || !payload.asOf.scored) error = "unusable_no_current_score";
            else if (entry.through !== through) error = "unusable_close_not_current";
            else {
              state.tickers[c.ticker] = { status: "generated", note: "pending_commit", attempts, at: entry.generatedAt, tier };
              pending.push({ record: generated.record, entry });
              counts.generated++;
            }
          }
        } catch {
          error = "exception";
        }
        state.credits += counter.credits;
        state.calls += counter.calls;
        sinceQuota++;
        inFlight--;
        if (error) {
          const unusable = error.startsWith("unusable");
          state.tickers[c.ticker] = { status: unusable ? "unusable" : "failed", note: error, attempts, at: new Date().toISOString(), tier };
          if (unusable) counts.unusable++;
          else counts.failed++;
          if (!unusable && isRetryableBulkError(error) && attempts < MAX_ATTEMPTS) retries.push(c);
        }
        if (sinceQuota >= QUOTA_CHECK_EVERY) {
          sinceQuota = 0;
          const q = await eodhdQuota();
          if (q && q.limit) {
            quota = q;
            quotaSpentBase = state.credits;
          }
        }
        if (pending.length >= COMMIT_EVERY || Date.now() - lastCommit > COMMIT_MS) await commit();
      }
    };

    await Promise.all(Array.from({ length: WORKERS }, () => worker()));
    await commit();
    const after = await eodhdQuota();
    save();
    log("done", {
      reason: stopReason, rated: rated.size, goal: GOAL, generated: counts.generated, failed: counts.failed, unusable: counts.unusable,
      credits: state.credits, calls: state.calls, throttled: state.throttled,
      quotaBefore: startAvailable, quotaAfter: after && after.limit ? after.limit - after.used + after.extra : null,
      minutes: Math.round((Date.now() - t0) / 60_000),
    });
  } finally {
    clearInterval(heartbeat);
    releaseBulk();
  }
}

main().catch((e) => {
  log("crash", { message: e instanceof Error ? e.message.replace(/api_token=[^&\s]+/g, "api_token=***").slice(0, 200) : "unknown" });
  process.exit(1);
});
