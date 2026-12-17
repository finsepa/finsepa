import { resolveLiveTipProvider } from "@/lib/market/live-tip-provider";
import { resolveStockDataTicker } from "@/lib/market/stock-feel-test-aliases";
import { tiingoSymbolForEquity } from "@/lib/market/tiingo-equity-symbol";
import {
  getUsEquityMarketSession,
  usEquityTodayRegularSessionComplete,
} from "@/lib/market/us-equity-market-session";

/**
 * When tip=tiingo owns mapped US equities, skip the EODHD WS minute-store pipeline.
 * Uses unscoped {@link tiingoSymbolForEquity} so Finsepa crypto-catalog bare tickers
 * (`BTC`, `ETH`, …) never own the equity forming-session path without explicit class.
 */
function tipTiingoOwnsEquityLive(ticker: string): boolean {
  if (resolveLiveTipProvider(ticker) !== "tiingo") return false;
  return Boolean(tiingoSymbolForEquity(resolveStockDataTicker(ticker)));
}

/**
 * WebSocket / minute-store tickers — live 1m 1D charts. All others: last traded day @ 2m.
 * Sized for EODHD’s ~50 US WS slots after crypto moved to Binance/Kraken/OKX (leave a little headroom).
 */
export const STOCK_1D_LIVE_MINUTE_CHART_DEFAULT_TICKERS = [
  "NVDA",
  "AAPL",
  "GOOGL",
  "QQQ",
  "SPY",
  "MSFT",
  "AMZN",
  "TSM",
  "META",
  "AVGO",
  "TSLA",
  "BRK-B",
  "MU",
  "LLY",
  "JPM",
  "WMT",
  "AMD",
  "V",
  "XOM",
  "JNJ",
  "ASML",
  "INTC",
  "UNH",
  "MA",
  "PG",
  "HD",
  "COST",
  "ABBV",
  "NFLX",
  "CRM",
  "BAC",
  "KO",
  "MRK",
  "ORCL",
  "PEP",
  "CVX",
  "TMO",
  "ACN",
  "CSCO",
  "MCD",
  "ADBE",
  "LIN",
  "DIS",
  "INTU",
  "QCOM",
  "TXN",
  "AMGN",
  "HON",
] as const;

/** Alias — same tickers for WS ingest + live 1D reference implementation. */
export const STOCK_LIVE_1D_REFERENCE_TICKERS = STOCK_1D_LIVE_MINUTE_CHART_DEFAULT_TICKERS;

function parseLiveMinuteChartTickersEnv(raw: string | undefined): string[] {
  if (!raw?.trim()) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const part of raw.split(",")) {
    const sym = part.trim().toUpperCase();
    if (!sym || seen.has(sym)) continue;
    seen.add(sym);
    out.push(sym);
  }
  return out;
}

/** `STOCK_1D_LIVE_MINUTE_CHART=NVDA,AAPL,…` — all others use last trading day @ 2m on 1D. */
export function stock1DLiveMinuteChartTickers(): readonly string[] {
  if (process.env.STOCK_1D_LIVE_MINUTE_CHART === "") return [];
  const fromEnv = parseLiveMinuteChartTickersEnv(process.env.STOCK_1D_LIVE_MINUTE_CHART);
  if (fromEnv.length) return fromEnv;
  return [...STOCK_1D_LIVE_MINUTE_CHART_DEFAULT_TICKERS];
}

export function isStock1DLiveMinuteChartTicker(ticker: string): boolean {
  // Feel-test aliases (`TSLA_WEBSOCKET`) resolve to the underlying allowlist symbol.
  const sym = resolveStockDataTicker(ticker);
  if (!sym) return false;
  return stock1DLiveMinuteChartTickers().includes(sym);
}

/**
 * Tip=tiingo owns live RTH 1D for mapped equities (WS minute store is off).
 * Same forming-session semantics as the WS pipeline: client refresh, tip pin, no prior-day seed.
 */
export function usesStock1DLiveTiingoRthChart(
  ticker: string,
  now: Date = new Date(),
): boolean {
  return tipTiingoOwnsEquityLive(ticker) && getUsEquityMarketSession(now) === "regular";
}

/**
 * Forming-session 1D chart (WS allowlist, tip=tiingo RTH, or frozen post-market WS chart).
 * Client-safe — shared by PriceChart refresh gates and API `liveSessionMinute`.
 */
export function usesStock1DLiveFormingSessionChart(
  ticker: string,
  now: Date = new Date(),
): boolean {
  return (
    usesStock1DLiveWsMinutePipeline(ticker, now) ||
    usesStock1DLiveWsPostMarketChart(ticker, now) ||
    usesStock1DLiveTiingoRthChart(ticker, now)
  );
}

/**
 * Single gate for the live 1D WS pipeline (chart, header spot poll, client tail pin).
 * Uses allowlist + session clock (weekends + full NYSE/Nasdaq holidays → closed).
 * No per-symbol EODHD holiday probes.
 */
export function usesStock1DLiveWsMinutePipeline(
  ticker: string,
  now: Date = new Date(),
): boolean {
  if (tipTiingoOwnsEquityLive(ticker)) return false;
  return isStock1DLiveMinuteChartTicker(ticker) && getUsEquityMarketSession(now) === "regular";
}

/** Live after-hours tail updates — allowlist only, 16:00–20:00 ET. */
export function usesStock1DLiveWsPostMarketPipeline(
  ticker: string,
  now: Date = new Date(),
): boolean {
  if (tipTiingoOwnsEquityLive(ticker)) return false;
  return isStock1DLiveMinuteChartTicker(ticker) && getUsEquityMarketSession(now) === "post";
}

/**
 * Frozen today's regular session + AH tail — post-market and same-evening after 20:00 ET.
 * Excludes pre-market and non-allowlist tickers.
 */
export function usesStock1DLiveWsPostMarketChart(
  ticker: string,
  now: Date = new Date(),
): boolean {
  if (tipTiingoOwnsEquityLive(ticker)) return false;
  if (!isStock1DLiveMinuteChartTicker(ticker)) return false;
  const session = getUsEquityMarketSession(now);
  if (session === "post") return true;
  return session === "closed" && usEquityTodayRegularSessionComplete(now);
}
