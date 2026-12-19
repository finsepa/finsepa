import "server-only";

import { isYahooUpstreamEnabled } from "@/lib/market/provider-runtime-controls";
import { getUsEquityMarketSession } from "@/lib/market/us-equity-market-session";
import { fetchYahooChartHttp } from "@/lib/market/yahoo-http";
import {
  yahooMetricsRecordFreshness,
  yahooMetricsRecordKillSwitchSkip,
} from "@/lib/market/yahoo-metrics";
import { logYahooHttpEvent } from "@/lib/market/yahoo-structured-log";

export type YahooChartLastQuote = {
  price: number;
  previousClose: number | null;
  quotedAtSec: number;
  /** True when the chart had no event time and `quotedAtSec` is fetch time. */
  quotedAtInferred?: true;
  /** True when served from last-good after upstream failure / circuit. */
  stale: boolean;
};

/** Pre / after-hours / overnight print from Yahoo chart (`includePrePost`). */
export type YahooChartExtendedHoursQuote = {
  price: number;
  quotedAtSec: number;
  session: "pre" | "post" | "overnight";
  /** Last regular-session print — post-market left-column close when present. */
  regularMarketPrice: number | null;
  previousClose: number | null;
  stale: boolean;
};

type YahooChartJson = {
  chart?: {
    result?: Array<{
      meta?: {
        regularMarketPrice?: number;
        fulldayPrice?: number;
        chartPreviousClose?: number;
        previousClose?: number;
        regularMarketTime?: number;
        currency?: string;
        currentTradingPeriod?: {
          pre?: { start?: number; end?: number };
          regular?: { start?: number; end?: number };
          post?: { start?: number; end?: number };
        };
      };
      timestamp?: number[];
      indicators?: { quote?: Array<{ close?: Array<number | null> }> };
    }>;
    error?: unknown;
  };
};

function positive(n: unknown): number | null {
  const v = typeof n === "string" || typeof n === "number" ? Number(n) : NaN;
  return Number.isFinite(v) && v > 0 ? v : null;
}

function nyDayMinutesFromUnix(sec: number): number {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    hour: "numeric",
    minute: "numeric",
    hour12: false,
  });
  const parts = fmt.formatToParts(new Date(sec * 1000));
  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? 0);
  const minute = Number(parts.find((p) => p.type === "minute")?.value ?? 0);
  return hour * 60 + minute;
}

function classifyExtendedSession(sec: number): "pre" | "post" | "overnight" | null {
  const dayMinutes = nyDayMinutesFromUnix(sec);
  const preStart = 4 * 60;
  const regularOpen = 9 * 60 + 30;
  const regularClose = 16 * 60;
  const postEnd = 20 * 60;
  if (dayMinutes >= preStart && dayMinutes < regularOpen) return "pre";
  if (dayMinutes > regularClose && dayMinutes < postEnd) return "post";
  if (dayMinutes >= postEnd || dayMinutes < preStart) return "overnight";
  return null;
}

async function loadYahooChart1d(yahooSymbol: string): Promise<{
  json: YahooChartJson | null;
  stale: boolean;
}> {
  if (!(await isYahooUpstreamEnabled())) {
    yahooMetricsRecordKillSwitchSkip();
    logYahooHttpEvent({
      ok: false,
      stale: false,
      fromCache: false,
      status: null,
      bucket: "kill_switch",
      range: "1d",
      latencyMs: null,
      symbol: yahooSymbol,
      killSwitch: true,
    });
    return { json: null, stale: false };
  }
  const res = await fetchYahooChartHttp(yahooSymbol, "1d", { timeoutMs: 4_000 });
  if (!res.ok || !res.json) return { json: null, stale: res.stale };
  return { json: res.json as YahooChartJson, stale: res.stale };
}

function recordFreshness(quotedAtSec: number, stale: boolean) {
  if (stale) return;
  const age = Math.floor(Date.now() / 1000) - quotedAtSec;
  yahooMetricsRecordFreshness(age);
}

/**
 * Yahoo public chart API — same family of endpoints yfinance uses.
 * Feel-test / stock long-tail only; not an official licensed feed.
 * Prefers `regularMarketPrice` (RTH), not pre/post bars.
 * Tip + extended-hours share one upstream `range=1d` fetch via {@link fetchYahooChartHttp}.
 */
export async function fetchYahooChartLastQuote(
  yahooSymbol: string,
): Promise<YahooChartLastQuote | null> {
  const { json, stale } = await loadYahooChart1d(yahooSymbol);
  const result = json?.chart?.result?.[0];
  if (!result) return null;

  const meta = result.meta ?? {};
  const closes = result.indicators?.quote?.[0]?.close ?? [];
  let lastClose: number | null = null;
  let lastCloseIdx = -1;
  for (let i = closes.length - 1; i >= 0; i--) {
    const v = positive(closes[i]);
    if (v != null) {
      lastClose = v;
      lastCloseIdx = i;
      break;
    }
  }

  const price = positive(meta.regularMarketPrice) ?? lastClose;
  if (price == null) return null;

  const nowSec = Math.floor(Date.now() / 1000);
  const tsList = result.timestamp ?? [];
  const fromBar =
    lastCloseIdx >= 0 && typeof tsList[lastCloseIdx] === "number"
      ? Math.floor(tsList[lastCloseIdx]!)
      : null;
  const fromMeta =
    typeof meta.regularMarketTime === "number" && Number.isFinite(meta.regularMarketTime)
      ? Math.floor(meta.regularMarketTime)
      : null;
  const quotedAtSec = fromMeta ?? fromBar ?? nowSec;
  recordFreshness(quotedAtSec, stale);

  return {
    price,
    previousClose: positive(meta.chartPreviousClose) ?? positive(meta.previousClose),
    quotedAtSec,
    ...(fromMeta == null && fromBar == null ? { quotedAtInferred: true as const } : {}),
    stale,
  };
}

/**
 * Live pre / after-hours print from Yahoo 1m pre/post bars (+ `fulldayPrice` fallback).
 */
export async function fetchYahooChartExtendedHoursQuote(
  yahooSymbol: string,
  now: Date = new Date(),
): Promise<YahooChartExtendedHoursQuote | null> {
  const { json, stale } = await loadYahooChart1d(yahooSymbol);
  const result = json?.chart?.result?.[0];
  if (!result) return null;

  const meta = result.meta ?? {};
  const closes = result.indicators?.quote?.[0]?.close ?? [];
  const tsList = result.timestamp ?? [];
  const regularMarketPrice = positive(meta.regularMarketPrice);
  const previousClose = positive(meta.previousClose) ?? positive(meta.chartPreviousClose);
  const fullday = positive(meta.fulldayPrice);

  let lastExt: { price: number; sec: number; session: "pre" | "post" | "overnight" } | null = null;
  for (let i = closes.length - 1; i >= 0; i--) {
    const price = positive(closes[i]);
    const sec = typeof tsList[i] === "number" ? Math.floor(tsList[i]!) : null;
    if (price == null || sec == null) continue;
    const session = classifyExtendedSession(sec);
    if (!session) continue;
    lastExt = { price, sec, session };
    break;
  }

  const wall = getUsEquityMarketSession(now);
  const nowSec = Math.floor(now.getTime() / 1000);

  if (
    !lastExt &&
    (wall === "pre" || wall === "post" || wall === "overnight") &&
    fullday != null
  ) {
    if (regularMarketPrice == null || Math.abs(fullday - regularMarketPrice) > 0.0001) {
      lastExt = {
        price: fullday,
        sec: nowSec,
        session: wall === "pre" ? "pre" : wall === "overnight" ? "overnight" : "post",
      };
    }
  }

  if (!lastExt) return null;

  let price = lastExt.price;
  if (
    (wall === "pre" || wall === "post" || wall === "overnight") &&
    fullday != null &&
    (regularMarketPrice == null || Math.abs(fullday - regularMarketPrice) > 0.0001)
  ) {
    price = fullday;
  }

  recordFreshness(lastExt.sec, stale);

  return {
    price,
    quotedAtSec: lastExt.sec,
    session: lastExt.session,
    regularMarketPrice,
    previousClose,
    stale,
  };
}
