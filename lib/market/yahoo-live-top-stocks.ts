/**
 * Curated mega/large-cap seed for Yahoo live tip + multi-session 1D.
 * Approx largest US-listed names by market cap — widen via `YAHOO_LIVE_STOCKS=*` later.
 */
export const YAHOO_LIVE_TOP50_STOCKS = [
  // 1–10
  "AAPL",
  "MSFT",
  "NVDA",
  "GOOGL",
  "AMZN",
  "META",
  "BRK-B",
  "TSM",
  "LLY",
  "TSLA",
  // 11–20
  "AVGO",
  "JPM",
  "WMT",
  "ORCL",
  "V",
  "MA",
  "XOM",
  "COST",
  "UNH",
  "NFLX",
  // 21–30
  "JNJ",
  "HD",
  "PG",
  "BAC",
  "CRM",
  "ABBV",
  "KO",
  "CVX",
  "MRK",
  "AMD",
  // 31–40
  "PEP",
  "CSCO",
  "TMO",
  "ADBE",
  "LIN",
  "WFC",
  "MCD",
  "DIS",
  "ACN",
  "TXN",
  // 41–50
  "INTU",
  "GE",
  "CAT",
  "IBM",
  "QCOM",
  "AMAT",
  "ISRG",
  "VZ",
  "MS",
  "NOW",
] as const;

/** Liquid index ETFs on the Yahoo stock allowlist (with top-50). */
export const YAHOO_LIVE_CORE_ETFS = ["SPY", "QQQ"] as const;

/**
 * Default `YAHOO_LIVE_STOCKS` when env is unset: top-50 names + SPY/QQQ.
 */
export const YAHOO_LIVE_STOCK_DEFAULT_TICKERS: readonly string[] = [
  ...YAHOO_LIVE_TOP50_STOCKS,
  ...YAHOO_LIVE_CORE_ETFS,
];

/** @deprecated Use {@link YAHOO_LIVE_TOP50_STOCKS} */
export const YAHOO_LIVE_TOP20_STOCKS = YAHOO_LIVE_TOP50_STOCKS.slice(0, 20);

export type YahooLiveTop50Ticker = (typeof YAHOO_LIVE_TOP50_STOCKS)[number];

/**
 * Default Yahoo live indices — same 10 benchmarks as screener / search (`INDEX_TOP10`).
 * Cash indices + Russell proxy (IWM). Override with `YAHOO_LIVE_INDICES`.
 */
export const YAHOO_LIVE_CARD_INDICES = [
  "GSPC.INDX",
  "NDX.INDX",
  "DJI.INDX",
  "IWM.US",
  "VIX.INDX",
  "BUK100P.INDX",
  "GDAXI.INDX",
  "N225.INDX",
  "FCHI.INDX",
  "HSI.INDX",
] as const;
