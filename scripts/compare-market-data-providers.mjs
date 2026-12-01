#!/usr/bin/env node
/**
 * Offline multi-provider quality compare (no prod config changes).
 * Samples every 15s for 10 minutes; Massive SIP last-trade is the deviation reference.
 *
 * Usage:
 *   node --env-file=.env.local scripts/compare-market-data-providers.mjs
 *   DURATION_MS=600000 INTERVAL_MS=15000 node --env-file=.env.local scripts/compare-market-data-providers.mjs
 */

import { mkdirSync, writeFileSync, appendFileSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { createClient } from "@supabase/supabase-js";

const TICKERS = ["AAPL", "NVDA", "TSLA", "GLXY", "MSTR", "PLTR", "SPY", "QQQ", "AMZN", "META"];
const INTERVAL_MS = Number(process.env.INTERVAL_MS ?? 15_000);
const DURATION_MS = Number(process.env.DURATION_MS ?? 10 * 60_000);
const OUT_DIR = join(process.cwd(), "tmp", "provider-compare");
const RAW_PATH = join(OUT_DIR, "samples.jsonl");
const OHLCV_PATH = join(OUT_DIR, "ohlcv.json");
const REPORT_PATH = join(OUT_DIR, "report.json");

const TIINGO = process.env.TIINGO_API_KEY?.trim();
const MASSIVE = process.env.MASSIVE_API_KEY?.trim();
const EODHD = process.env.EODHD_API_KEY?.trim();
const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
const SUPABASE_SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();

mkdirSync(OUT_DIR, { recursive: true });
writeFileSync(RAW_PATH, "");

function pos(n) {
  const v = typeof n === "string" || typeof n === "number" ? Number(n) : NaN;
  return Number.isFinite(v) && v > 0 ? v : null;
}

function nowSec() {
  return Math.floor(Date.now() / 1000);
}

function secFromIso(raw, fallback = nowSec()) {
  if (typeof raw !== "string" || !raw.trim()) return fallback;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 1000) : fallback;
}

function secFromNs(ns, fallback = nowSec()) {
  if (typeof ns !== "number" || !Number.isFinite(ns) || ns <= 0) return fallback;
  if (ns > 1e15) return Math.floor(ns / 1e9);
  if (ns > 1e12) return Math.floor(ns / 1e3);
  return Math.floor(ns);
}

function usSession(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    weekday: "short",
    hour: "numeric",
    minute: "numeric",
    hour12: false,
  }).formatToParts(now);
  const weekday = parts.find((p) => p.type === "weekday")?.value ?? "";
  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? 0);
  const minute = Number(parts.find((p) => p.type === "minute")?.value ?? 0);
  const dayMinutes = hour * 60 + minute;
  if (weekday === "Sat" || weekday === "Sun") return "closed";
  if (dayMinutes >= 4 * 60 && dayMinutes < 9 * 60 + 30) return "pre";
  if (dayMinutes >= 9 * 60 + 30 && dayMinutes < 16 * 60) return "regular";
  if (dayMinutes >= 16 * 60 && dayMinutes < 20 * 60) return "post";
  return "closed";
}

function usSessionYmd(now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

async function fetchJson(url, opts = {}) {
  const t0 = Date.now();
  try {
    const res = await fetch(url, { cache: "no-store", ...opts });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* ignore */
    }
    return { ok: res.ok, status: res.status, ms: Date.now() - t0, json, text };
  } catch (e) {
    return { ok: false, status: null, ms: Date.now() - t0, json: null, text: "", error: String(e?.message || e) };
  }
}

function quoteRow({
  provider,
  ticker,
  ok,
  status,
  latencyMs,
  price,
  quotedAtSec,
  priceKind,
  error = null,
  meta = null,
}) {
  const sampledAtSec = nowSec();
  return {
    sampledAtSec,
    sampledAtIso: new Date(sampledAtSec * 1000).toISOString(),
    session: usSession(),
    provider,
    ticker,
    ok: Boolean(ok && price != null),
    status,
    latencyMs,
    price,
    quotedAtSec,
    quoteAgeSec: quotedAtSec != null ? sampledAtSec - quotedAtSec : null,
    priceKind, // last_trade | derived_reference | session_print | delayed_or_prior | minute_close
    error,
    meta,
  };
}

/** Tiingo 24x5 batch — derived reference (`tngoLast`). */
async function sampleTiingo(tickers) {
  if (!TIINGO) {
    return tickers.map((t) =>
      quoteRow({
        provider: "tiingo_24x5",
        ticker: t,
        ok: false,
        status: null,
        latencyMs: 0,
        price: null,
        quotedAtSec: null,
        priceKind: "derived_reference",
        error: "missing_TIINGO_API_KEY",
      }),
    );
  }
  const list = tickers.map((t) => t.toLowerCase()).join(",");
  const r = await fetchJson(
    `https://api.tiingo.com/tiingo/equity/intraday?tickers=${encodeURIComponent(list)}&token=${encodeURIComponent(TIINGO)}`,
  );
  const rows = Array.isArray(r.json) ? r.json : [];
  const by = new Map();
  for (const row of rows) {
    const sym = String(row?.ticker ?? "").toUpperCase();
    if (sym) by.set(sym, row);
  }
  return tickers.map((t) => {
    const row = by.get(t);
    if (!r.ok || !row) {
      return quoteRow({
        provider: "tiingo_24x5",
        ticker: t,
        ok: false,
        status: r.status,
        latencyMs: r.ms,
        price: null,
        quotedAtSec: null,
        priceKind: "derived_reference",
        error: r.error || `missing_row_${r.status}`,
      });
    }
    return quoteRow({
      provider: "tiingo_24x5",
      ticker: t,
      ok: true,
      status: r.status,
      latencyMs: r.ms,
      price: pos(row.tngoLast),
      quotedAtSec: secFromIso(row.timestamp),
      priceKind: "derived_reference",
      meta: { lqSpread: row.lqSpread ?? null, prevClose: pos(row.prevClose) },
    });
  });
}

/** Massive SIP single-ticker snapshots (reference). */
async function sampleMassive(tickers) {
  if (!MASSIVE) {
    return tickers.map((t) =>
      quoteRow({
        provider: "massive_sip",
        ticker: t,
        ok: false,
        status: null,
        latencyMs: 0,
        price: null,
        quotedAtSec: null,
        priceKind: "last_trade",
        error: "missing_MASSIVE_API_KEY",
      }),
    );
  }
  const out = [];
  // Modest concurrency to stay polite.
  const concurrency = 4;
  for (let i = 0; i < tickers.length; i += concurrency) {
    const chunk = tickers.slice(i, i + concurrency);
    const part = await Promise.all(
      chunk.map(async (t) => {
        const r = await fetchJson(
          `https://api.massive.com/v2/snapshot/locale/us/markets/stocks/tickers/${encodeURIComponent(t)}?apiKey=${encodeURIComponent(MASSIVE)}`,
        );
        const row = r.json?.ticker;
        if (!r.ok || !row) {
          return quoteRow({
            provider: "massive_sip",
            ticker: t,
            ok: false,
            status: r.status,
            latencyMs: r.ms,
            price: null,
            quotedAtSec: null,
            priceKind: "last_trade",
            error: r.error || r.json?.status || `http_${r.status}`,
          });
        }
        const trade = pos(row.lastTrade?.p);
        const bid = pos(row.lastQuote?.p);
        const ask = pos(row.lastQuote?.P);
        const mid = bid != null && ask != null ? (bid + ask) / 2 : bid ?? ask;
        const price = trade ?? mid ?? pos(row.min?.c) ?? pos(row.day?.c);
        const kind = trade != null ? "last_trade" : mid != null ? "quote_mid" : "minute_or_day_close";
        return quoteRow({
          provider: "massive_sip",
          ticker: t,
          ok: price != null,
          status: r.status,
          latencyMs: r.ms,
          price,
          quotedAtSec: secFromNs(row.lastTrade?.t ?? row.lastQuote?.t ?? row.min?.t ?? row.updated),
          priceKind: kind,
          meta: {
            dayClose: pos(row.day?.c),
            prevClose: pos(row.prevDay?.c),
            used: kind,
          },
        });
      }),
    );
    out.push(...part);
  }
  return out;
}

/**
 * Yahoo: prefer extended-hours fields + latest valid 1m candle; not regularMarketPrice alone.
 */
async function sampleYahoo(tickers) {
  const session = usSession();
  const out = [];
  const concurrency = 4;
  for (let i = 0; i < tickers.length; i += concurrency) {
    const chunk = tickers.slice(i, i + concurrency);
    const part = await Promise.all(
      chunk.map(async (t) => {
        const r = await fetchJson(
          `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(t)}?interval=1m&range=1d&includePrePost=true`,
          {
            headers: {
              Accept: "application/json",
              "User-Agent": "Mozilla/5.0 (compatible; FinsepaCompare/1.0)",
            },
          },
        );
        const result = r.json?.chart?.result?.[0];
        const meta = result?.meta ?? {};
        const ts = result?.timestamp ?? [];
        const closes = result?.indicators?.quote?.[0]?.close ?? [];
        let lastCandleClose = null;
        let lastCandleSec = null;
        for (let j = closes.length - 1; j >= 0; j--) {
          const c = pos(closes[j]);
          const sec = typeof ts[j] === "number" ? Math.floor(ts[j]) : null;
          if (c != null && sec != null) {
            lastCandleClose = c;
            lastCandleSec = sec;
            break;
          }
        }
        const regular = pos(meta.regularMarketPrice);
        const pre = pos(meta.preMarketPrice);
        const post = pos(meta.postMarketPrice);
        const regularTime =
          typeof meta.regularMarketTime === "number" ? Math.floor(meta.regularMarketTime) : null;
        const preTime =
          typeof meta.preMarketTime === "number" ? Math.floor(meta.preMarketTime) : null;
        const postTime =
          typeof meta.postMarketTime === "number" ? Math.floor(meta.postMarketTime) : null;

        let price = null;
        let quotedAtSec = null;
        let used = null;
        if (session === "pre" && pre != null) {
          price = pre;
          quotedAtSec = preTime ?? lastCandleSec;
          used = "preMarketPrice";
        } else if (session === "post" && post != null) {
          price = post;
          quotedAtSec = postTime ?? lastCandleSec;
          used = "postMarketPrice";
        } else if (session === "regular" && regular != null) {
          price = regular;
          quotedAtSec = regularTime ?? lastCandleSec;
          used = "regularMarketPrice";
        } else if (lastCandleClose != null) {
          price = lastCandleClose;
          quotedAtSec = lastCandleSec;
          used = "last_1m_candle";
        } else if (post != null) {
          price = post;
          quotedAtSec = postTime;
          used = "postMarketPrice_fallback";
        } else if (pre != null) {
          price = pre;
          quotedAtSec = preTime;
          used = "preMarketPrice_fallback";
        } else if (regular != null) {
          price = regular;
          quotedAtSec = regularTime;
          used = "regularMarketPrice_fallback";
        }

        return quoteRow({
          provider: "yahoo_finance",
          ticker: t,
          ok: r.ok && price != null,
          status: r.status,
          latencyMs: r.ms,
          price,
          quotedAtSec,
          priceKind: used?.includes("Market") ? "session_print" : "minute_close",
          error: r.ok ? (price == null ? "no_price_fields" : null) : r.error || `http_${r.status}`,
          meta: {
            used,
            regular,
            pre,
            post,
            lastCandleClose,
            lastCandleSec,
            session,
          },
        });
      }),
    );
    out.push(...part);
  }
  return out;
}

/** EODHD REST realtime batch. */
async function sampleEodhdRest(tickers) {
  if (!EODHD) {
    return tickers.map((t) =>
      quoteRow({
        provider: "eodhd_rest",
        ticker: t,
        ok: false,
        status: null,
        latencyMs: 0,
        price: null,
        quotedAtSec: null,
        priceKind: "delayed_or_prior",
        error: "missing_EODHD_API_KEY",
      }),
    );
  }
  const symbols = tickers.map((t) => `${t}.US`);
  const first = symbols[0];
  const rest = symbols.slice(1);
  const sParam = rest.length ? `&s=${rest.map(encodeURIComponent).join(",")}` : "";
  const r = await fetchJson(
    `https://eodhd.com/api/real-time/${encodeURIComponent(first)}?api_token=${encodeURIComponent(EODHD)}&fmt=json${sParam}`,
  );
  const map = new Map();
  const raw = r.json;
  const add = (row) => {
    if (!row || typeof row !== "object" || row.error) return;
    const code = String(row.code ?? "")
      .toUpperCase()
      .replace(/\.US$/, "");
    if (code) map.set(code, row);
  };
  if (Array.isArray(raw)) for (const row of raw) add(row);
  else add(raw);

  return tickers.map((t) => {
    const row = map.get(t);
    if (!r.ok || !row) {
      return quoteRow({
        provider: "eodhd_rest",
        ticker: t,
        ok: false,
        status: r.status,
        latencyMs: r.ms,
        price: null,
        quotedAtSec: null,
        priceKind: "delayed_or_prior",
        error: r.error || `missing_row_${r.status}`,
      });
    }
    const price = pos(row.close);
    const ts = typeof row.timestamp === "number" ? Math.floor(row.timestamp) : null;
    return quoteRow({
      provider: "eodhd_rest",
      ticker: t,
      ok: price != null,
      status: r.status,
      latencyMs: r.ms,
      price,
      quotedAtSec: ts,
      priceKind: "delayed_or_prior",
      meta: { previousClose: pos(row.previousClose), change_p: row.change_p ?? null },
    });
  });
}

/** EODHD WebSocket worker output via Supabase minute bars (latest close). */
async function sampleEodhdWs(tickers) {
  if (!SUPABASE_URL || !SUPABASE_SERVICE) {
    return tickers.map((t) =>
      quoteRow({
        provider: "eodhd_ws",
        ticker: t,
        ok: false,
        status: null,
        latencyMs: 0,
        price: null,
        quotedAtSec: null,
        priceKind: "minute_close",
        error: "missing_supabase_admin",
      }),
    );
  }
  const t0 = Date.now();
  const admin = createClient(SUPABASE_URL, SUPABASE_SERVICE, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const ymd = usSessionYmd();
  const { data, error } = await admin
    .from("stock_session_minute_bar")
    .select("ticker, bucket_unix, close, updated_at")
    .eq("session_ymd", ymd)
    .in(
      "ticker",
      tickers.map((t) => t.toUpperCase()),
    )
    .order("bucket_unix", { ascending: false });
  const latencyMs = Date.now() - t0;
  if (error) {
    return tickers.map((t) =>
      quoteRow({
        provider: "eodhd_ws",
        ticker: t,
        ok: false,
        status: null,
        latencyMs,
        price: null,
        quotedAtSec: null,
        priceKind: "minute_close",
        error: error.message,
      }),
    );
  }
  const latest = new Map();
  for (const row of data ?? []) {
    const sym = String(row.ticker ?? "").toUpperCase();
    if (!sym || latest.has(sym)) continue; // already newest due to desc order
    latest.set(sym, row);
  }
  return tickers.map((t) => {
    const row = latest.get(t);
    if (!row) {
      return quoteRow({
        provider: "eodhd_ws",
        ticker: t,
        ok: false,
        status: 200,
        latencyMs,
        price: null,
        quotedAtSec: null,
        priceKind: "minute_close",
        error: "no_bar_for_session",
      });
    }
    return quoteRow({
      provider: "eodhd_ws",
      ticker: t,
      ok: true,
      status: 200,
      latencyMs,
      price: pos(row.close),
      quotedAtSec: Number(row.bucket_unix) || secFromIso(row.updated_at),
      priceKind: "minute_close",
      meta: { updated_at: row.updated_at, session_ymd: ymd },
    });
  });
}

async function sampleOnce(sampleIndex) {
  const started = Date.now();
  const [tiingo, massive, yahoo, eodhdRest, eodhdWs] = await Promise.all([
    sampleTiingo(TICKERS),
    sampleMassive(TICKERS),
    sampleYahoo(TICKERS),
    sampleEodhdRest(TICKERS),
    sampleEodhdWs(TICKERS),
  ]);
  const all = [...tiingo, ...massive, ...yahoo, ...eodhdRest, ...eodhdWs];
  for (const row of all) {
    appendFileSync(RAW_PATH, `${JSON.stringify({ sampleIndex, ...row })}\n`);
  }
  const okCounts = {};
  for (const row of all) {
    okCounts[row.provider] = (okCounts[row.provider] ?? 0) + (row.ok ? 1 : 0);
  }
  console.log(
    `[sample ${sampleIndex}] ${new Date().toISOString()} session=${usSession()} ${Date.now() - started}ms`,
    okCounts,
  );
  return all;
}

function ymdDaysAgo(days) {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}

async function fetchOhlcvBundle() {
  const startDate = ymdDaysAgo(2);
  const out = { fetchedAtIso: new Date().toISOString(), startDate, byTicker: {} };

  for (const t of TICKERS) {
    const entry = { ticker: t, providers: {} };

    // Massive aggregates (SIP-backed 1m)
    if (MASSIVE) {
      const fromDay = ymdDaysAgo(2);
      const toDay = ymdDaysAgo(0);
      const r = await fetchJson(
        `https://api.massive.com/v2/aggs/ticker/${encodeURIComponent(t)}/range/1/minute/${fromDay}/${toDay}?adjusted=true&sort=asc&limit=50000&apiKey=${encodeURIComponent(MASSIVE)}`,
      );
      const bars = Array.isArray(r.json?.results)
        ? r.json.results.map((b) => ({
            t: Math.floor(Number(b.t) / 1000),
            o: pos(b.o),
            h: pos(b.h),
            l: pos(b.l),
            c: pos(b.c),
            v: Number.isFinite(Number(b.v)) ? Number(b.v) : null,
          }))
        : [];
      entry.providers.massive_sip = { ok: r.ok, status: r.status, latencyMs: r.ms, bars: bars.filter((b) => b.c != null) };
    }

    // Tiingo 1m
    if (TIINGO) {
      const r = await fetchJson(
        `https://api.tiingo.com/tiingo/equity/intraday/${encodeURIComponent(t.toLowerCase())}/prices?startDate=${startDate}&resampleFreq=1min&afterHours=true&columns=date,open,high,low,close,volume&token=${encodeURIComponent(TIINGO)}`,
      );
      const bars = Array.isArray(r.json)
        ? r.json
            .map((b) => ({
              t: Math.floor(Date.parse(b.date) / 1000),
              o: pos(b.open),
              h: pos(b.high),
              l: pos(b.low),
              c: pos(b.close),
              v: Number.isFinite(Number(b.volume)) ? Number(b.volume) : null,
            }))
            .filter((b) => Number.isFinite(b.t) && b.c != null)
        : [];
      entry.providers.tiingo_24x5 = { ok: r.ok, status: r.status, latencyMs: r.ms, bars };
    }

    // Yahoo 1m
    {
      const r = await fetchJson(
        `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(t)}?interval=1m&range=5d&includePrePost=true`,
        {
          headers: {
            Accept: "application/json",
            "User-Agent": "Mozilla/5.0 (compatible; FinsepaCompare/1.0)",
          },
        },
      );
      const result = r.json?.chart?.result?.[0];
      const ts = result?.timestamp ?? [];
      const q = result?.indicators?.quote?.[0] ?? {};
      const bars = [];
      for (let i = 0; i < ts.length; i++) {
        const c = pos(q.close?.[i]);
        if (c == null || typeof ts[i] !== "number") continue;
        bars.push({
          t: Math.floor(ts[i]),
          o: pos(q.open?.[i]),
          h: pos(q.high?.[i]),
          l: pos(q.low?.[i]),
          c,
          v: Number.isFinite(Number(q.volume?.[i])) ? Number(q.volume[i]) : null,
        });
      }
      entry.providers.yahoo_finance = { ok: r.ok, status: r.status, latencyMs: r.ms, bars };
    }

    // EODHD REST intraday 1m
    if (EODHD) {
      const from = Math.floor(Date.now() / 1000) - 2 * 86400;
      const to = Math.floor(Date.now() / 1000);
      const r = await fetchJson(
        `https://eodhd.com/api/intraday/${encodeURIComponent(t)}.US?interval=1m&from=${from}&to=${to}&api_token=${encodeURIComponent(EODHD)}&fmt=json`,
      );
      const bars = Array.isArray(r.json)
        ? r.json
            .map((b) => ({
              t: typeof b.timestamp === "number" ? Math.floor(b.timestamp) : Math.floor(Date.parse(b.datetime) / 1000),
              o: pos(b.open),
              h: pos(b.high),
              l: pos(b.low),
              c: pos(b.close),
              v: Number.isFinite(Number(b.volume)) ? Number(b.volume) : null,
            }))
            .filter((b) => Number.isFinite(b.t) && b.c != null)
        : [];
      entry.providers.eodhd_rest = { ok: r.ok, status: r.status, latencyMs: r.ms, bars };
    }

    // EODHD WS minute closes from DB (close-only)
    if (SUPABASE_URL && SUPABASE_SERVICE) {
      const t0 = Date.now();
      const admin = createClient(SUPABASE_URL, SUPABASE_SERVICE, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const ymd = usSessionYmd();
      const { data, error } = await admin
        .from("stock_session_minute_bar")
        .select("bucket_unix, close")
        .eq("ticker", t)
        .eq("session_ymd", ymd)
        .order("bucket_unix", { ascending: true });
      const bars = !error && Array.isArray(data)
        ? data
            .map((b) => ({
              t: Number(b.bucket_unix),
              o: null,
              h: null,
              l: null,
              c: pos(b.close),
              v: null,
            }))
            .filter((b) => Number.isFinite(b.t) && b.c != null)
        : [];
      entry.providers.eodhd_ws = {
        ok: !error,
        status: error ? null : 200,
        latencyMs: Date.now() - t0,
        bars,
        error: error?.message ?? null,
        note: "close-only worker bars for current ET session_ymd",
      };
    }

    out.byTicker[t] = entry;
    console.log(`[ohlcv] ${t} done`);
  }

  writeFileSync(OHLCV_PATH, JSON.stringify(out, null, 2));
  return out;
}

function percentile(sorted, p) {
  if (!sorted.length) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function summarize(nums) {
  if (!nums.length) {
    return { count: 0, avg: null, median: null, p95: null, max: null, min: null };
  }
  const sorted = [...nums].sort((a, b) => a - b);
  const sum = sorted.reduce((a, b) => a + b, 0);
  return {
    count: sorted.length,
    avg: sum / sorted.length,
    median: percentile(sorted, 50),
    p95: percentile(sorted, 95),
    max: sorted[sorted.length - 1],
    min: sorted[0],
  };
}

function analyze(samples, ohlcv) {
  const byProvider = {};
  const providers = ["tiingo_24x5", "massive_sip", "yahoo_finance", "eodhd_rest", "eodhd_ws"];

  // Index Massive reference by sampleIndex+ticker
  const massiveRef = new Map();
  for (const s of samples) {
    if (s.provider !== "massive_sip" || !s.ok || s.price == null) continue;
    massiveRef.set(`${s.sampleIndex}|${s.ticker}`, s.price);
  }

  for (const p of providers) {
    const rows = samples.filter((s) => s.provider === p);
    const okRows = rows.filter((s) => s.ok && s.price != null);
    const absDevPct = [];
    const signedDevPct = [];
    const ages = [];
    const lats = [];
    let missing = 0;
    let errors = 0;
    const priceBySampleTicker = new Map();

    for (const s of rows) {
      if (!s.ok || s.price == null) {
        missing += 1;
        if (s.error) errors += 1;
        continue;
      }
      if (s.quoteAgeSec != null && Number.isFinite(s.quoteAgeSec)) ages.push(s.quoteAgeSec);
      if (s.latencyMs != null && Number.isFinite(s.latencyMs)) lats.push(s.latencyMs);
      priceBySampleTicker.set(`${s.sampleIndex}|${s.ticker}`, s.price);
      const ref = massiveRef.get(`${s.sampleIndex}|${s.ticker}`);
      if (ref != null && ref > 0 && p !== "massive_sip") {
        const pct = ((s.price - ref) / ref) * 100;
        signedDevPct.push(pct);
        absDevPct.push(Math.abs(pct));
      }
    }

    // Update frequency: mean absolute consecutive price change count per ticker
    const updates = [];
    for (const t of TICKERS) {
      const series = rows
        .filter((s) => s.ticker === t && s.ok && s.price != null)
        .sort((a, b) => a.sampleIndex - b.sampleIndex);
      let changes = 0;
      for (let i = 1; i < series.length; i++) {
        if (series[i].price !== series[i - 1].price) changes += 1;
      }
      if (series.length > 1) updates.push(changes / (series.length - 1));
    }

    byProvider[p] = {
      samples: rows.length,
      ok: okRows.length,
      missingQuotes: missing,
      errorRows: errors,
      fillRate: rows.length ? okRows.length / rows.length : 0,
      quoteAgeSec: summarize(ages),
      latencyMs: summarize(lats),
      absDevPctVsMassive: summarize(absDevPct),
      signedDevPctVsMassive: summarize(signedDevPct),
      updateFrequency: summarize(updates),
      priceKind: okRows[0]?.priceKind ?? null,
    };
  }

  // OHLCV close alignment vs Massive for overlapping minute buckets (last 6 hours where possible)
  const ohlcvCompare = {};
  const cutoff = nowSec() - 6 * 3600;
  for (const t of TICKERS) {
    const entry = ohlcv?.byTicker?.[t];
    if (!entry) continue;
    const massiveBars = entry.providers?.massive_sip?.bars ?? [];
    const massiveByT = new Map(massiveBars.filter((b) => b.t >= cutoff).map((b) => [b.t, b]));
    ohlcvCompare[t] = {};
    for (const [prov, payload] of Object.entries(entry.providers ?? {})) {
      if (prov === "massive_sip") continue;
      const absClose = [];
      const absHigh = [];
      const absLow = [];
      const absOpen = [];
      let overlap = 0;
      for (const b of payload.bars ?? []) {
        if (b.t < cutoff) continue;
        const ref = massiveByT.get(b.t);
        if (!ref || ref.c == null || b.c == null) continue;
        overlap += 1;
        absClose.push(Math.abs((b.c - ref.c) / ref.c) * 100);
        if (b.o != null && ref.o != null) absOpen.push(Math.abs((b.o - ref.o) / ref.o) * 100);
        if (b.h != null && ref.h != null) absHigh.push(Math.abs((b.h - ref.h) / ref.h) * 100);
        if (b.l != null && ref.l != null) absLow.push(Math.abs((b.l - ref.l) / ref.l) * 100);
      }
      ohlcvCompare[t][prov] = {
        overlapMinutes: overlap,
        closeAbsDevPct: summarize(absClose),
        openAbsDevPct: summarize(absOpen),
        highAbsDevPct: summarize(absHigh),
        lowAbsDevPct: summarize(absLow),
        barCount: (payload.bars ?? []).length,
        ok: payload.ok,
      };
    }
  }

  // Aggregate OHLCV across tickers
  const ohlcvAgg = {};
  for (const prov of ["tiingo_24x5", "yahoo_finance", "eodhd_rest", "eodhd_ws"]) {
    const closes = [];
    let overlapSum = 0;
    for (const t of TICKERS) {
      const row = ohlcvCompare[t]?.[prov];
      if (!row) continue;
      overlapSum += row.overlapMinutes;
      // approximate by collecting ticker-level avgs weighted poorly — better flatten:
    }
    // flatten properly
    const allClose = [];
    for (const t of TICKERS) {
      const barsM = ohlcv?.byTicker?.[t]?.providers?.massive_sip?.bars ?? [];
      const barsP = ohlcv?.byTicker?.[t]?.providers?.[prov]?.bars ?? [];
      const m = new Map(barsM.filter((b) => b.t >= cutoff).map((b) => [b.t, b.c]));
      for (const b of barsP) {
        if (b.t < cutoff || b.c == null) continue;
        const ref = m.get(b.t);
        if (ref == null || ref <= 0) continue;
        allClose.push(Math.abs((b.c - ref) / ref) * 100);
      }
    }
    ohlcvAgg[prov] = { closeAbsDevPct: summarize(allClose), comparedMinutes: allClose.length, overlapSum };
  }

  return {
    meta: {
      tickers: TICKERS,
      intervalMs: INTERVAL_MS,
      durationMs: DURATION_MS,
      sampleCount: Math.max(0, ...samples.map((s) => s.sampleIndex)) + 1,
      sessionAtStart: samples[0]?.session ?? null,
      sessionAtEnd: samples.at(-1)?.session ?? null,
      generatedAtIso: new Date().toISOString(),
      reference: "massive_sip last_trade (or quote mid fallback) — reference, not absolute ground truth",
      priceKindNotes: {
        tiingo_24x5: "derived_reference (tngoLast) — not SIP last trade",
        massive_sip: "last_trade preferred; else quote mid",
        yahoo_finance: "session pre/post/regular fields, else latest 1m candle",
        eodhd_rest: "REST realtime close (often delayed vs SIP in extended hours)",
        eodhd_ws: "worker minute-bar close from stock_session_minute_bar",
      },
      feelTestPages: {
        TSLA_TIINGO: "tiingo_24x5 tip + tiingo 1m bars",
        TSLA_MASSIVE: "massive_sip tip + yahoo 1m bars",
        TSLA_YAHOO: "yahoo tip + yahoo 1m bars",
        TSLA_WEBSOCKET: "eodhd ws tip path + eodhd multi-session bars",
      },
    },
    byProvider,
    ohlcvCompare,
    ohlcvAgg,
  };
}

async function main() {
  console.log("Provider compare starting", {
    tickers: TICKERS,
    intervalMs: INTERVAL_MS,
    durationMs: DURATION_MS,
    keys: {
      tiingo: Boolean(TIINGO),
      massive: Boolean(MASSIVE),
      eodhd: Boolean(EODHD),
      supabase: Boolean(SUPABASE_URL && SUPABASE_SERVICE),
    },
    session: usSession(),
  });

  const endAt = Date.now() + DURATION_MS;
  let sampleIndex = 0;
  while (Date.now() <= endAt) {
    const loopStart = Date.now();
    await sampleOnce(sampleIndex);
    sampleIndex += 1;
    const elapsed = Date.now() - loopStart;
    const sleep = Math.max(0, INTERVAL_MS - elapsed);
    if (Date.now() + sleep > endAt) break;
    await new Promise((r) => setTimeout(r, sleep));
  }

  console.log("Sampling done; fetching OHLCV bundles…");
  const ohlcv = await fetchOhlcvBundle();

  const samples = readFileSync(RAW_PATH, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  const report = analyze(samples, ohlcv);
  writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2));
  console.log("Wrote", REPORT_PATH);
  console.log(
    JSON.stringify(
      Object.fromEntries(
        Object.entries(report.byProvider).map(([k, v]) => [
          k,
          {
            fillRate: v.fillRate,
            absDevAvg: v.absDevPctVsMassive.avg,
            absDevP95: v.absDevPctVsMassive.p95,
            absDevMax: v.absDevPctVsMassive.max,
            ageAvg: v.quoteAgeSec.avg,
            latAvg: v.latencyMs.avg,
          },
        ]),
      ),
      null,
      2,
    ),
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
