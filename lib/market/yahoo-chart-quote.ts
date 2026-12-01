import "server-only";

import { getUsEquityMarketSession } from "@/lib/market/us-equity-market-session";

export type YahooChartLastQuote = {
  price: number;
  previousClose: number | null;
  quotedAtSec: number;
};

/** Pre / after-hours print from Yahoo chart (`includePrePost`). */
export type YahooChartExtendedHoursQuote = {
  price: number;
  quotedAtSec: number;
  session: "pre" | "post";
  /** Last regular-session print — post-market left-column close when present. */
  regularMarketPrice: number | null;
  previousClose: number | null;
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

const FETCH_TIMEOUT_MS = 4_000;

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

function classifyExtendedSession(sec: number): "pre" | "post" | null {
  const dayMinutes = nyDayMinutesFromUnix(sec);
  const preStart = 4 * 60;
  const regularOpen = 9 * 60 + 30;
  const regularClose = 16 * 60;
  if (dayMinutes >= preStart && dayMinutes < regularOpen) return "pre";
  if (dayMinutes >= regularClose) return "post";
  return null;
}

async function fetchYahooChartJson(yahooSymbol: string): Promise<YahooChartJson | null> {
  const sym = yahooSymbol.trim();
  if (!sym) return null;

  const url =
    `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}` +
    `?interval=1m&range=1d&includePrePost=true`;

  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: ac.signal,
      cache: "no-store",
      headers: {
        Accept: "application/json",
        "User-Agent": "Mozilla/5.0 (compatible; Finsepa/1.0)",
      },
    });
    if (!res.ok) return null;
    const json = (await res.json()) as YahooChartJson;
    if (json.chart?.error) return null;
    return json;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Yahoo public chart API — same family of endpoints yfinance uses.
 * Feel-test / stock long-tail only; not an official licensed feed.
 * Prefers `regularMarketPrice` (RTH), not pre/post bars.
 */
export async function fetchYahooChartLastQuote(
  yahooSymbol: string,
): Promise<YahooChartLastQuote | null> {
  const json = await fetchYahooChartJson(yahooSymbol);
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

  return {
    price,
    previousClose: positive(meta.chartPreviousClose) ?? positive(meta.previousClose),
    quotedAtSec: fromMeta ?? fromBar ?? nowSec,
  };
}

/**
 * Live pre / after-hours print from Yahoo 1m pre/post bars (+ `fulldayPrice` fallback).
 */
export async function fetchYahooChartExtendedHoursQuote(
  yahooSymbol: string,
  now: Date = new Date(),
): Promise<YahooChartExtendedHoursQuote | null> {
  const json = await fetchYahooChartJson(yahooSymbol);
  const result = json?.chart?.result?.[0];
  if (!result) return null;

  const meta = result.meta ?? {};
  const closes = result.indicators?.quote?.[0]?.close ?? [];
  const tsList = result.timestamp ?? [];
  const regularMarketPrice = positive(meta.regularMarketPrice);
  const previousClose = positive(meta.previousClose) ?? positive(meta.chartPreviousClose);
  const fullday = positive(meta.fulldayPrice);

  let lastExt: { price: number; sec: number; session: "pre" | "post" } | null = null;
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

  if (!lastExt && (wall === "pre" || wall === "post") && fullday != null) {
    // No bar yet / sparse tape — fullday is Yahoo's extended session last.
    if (regularMarketPrice == null || Math.abs(fullday - regularMarketPrice) > 0.0001) {
      lastExt = {
        price: fullday,
        sec: nowSec,
        session: wall === "pre" ? "pre" : "post",
      };
    }
  }

  if (!lastExt) return null;

  // Prefer fresher fullday when it moves off the last bar during live pre/post.
  let price = lastExt.price;
  if (
    (wall === "pre" || wall === "post") &&
    fullday != null &&
    (regularMarketPrice == null || Math.abs(fullday - regularMarketPrice) > 0.0001)
  ) {
    price = fullday;
  }

  return {
    price,
    quotedAtSec: lastExt.sec,
    session: lastExt.session,
    regularMarketPrice,
    previousClose,
  };
}
