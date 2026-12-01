export const STOCK_CHART_RANGES = ["1D", "5D", "1M", "6M", "YTD", "1Y", "5Y", "ALL"] as const;
export type StockChartRange = (typeof STOCK_CHART_RANGES)[number];

/**
 * Calendar years of daily history requested for `ALL` and aligned bulk EOD loads (stock overview bundle,
 * performance mini-table, crypto daily charts). EODHD returns bars from the first date it has for the symbol
 * (often back to the 1970s–1990s for major US listings); the `from` date is only a lower bound.
 */
export const STOCK_CHART_ALL_LOOKBACK_YEARS = 100;

export const STOCK_CHART_SERIES = ["price", "marketCap", "return"] as const;
export type StockChartSeries = (typeof STOCK_CHART_SERIES)[number];

export function isStockChartSeries(v: string | null | undefined): v is StockChartSeries {
  return v === "price" || v === "marketCap" || v === "return";
}

/** 1D multi-session chart segments (overnight = prior AH). */
export type Stock1DSessionPhase = "overnight" | "pre" | "regular" | "post";

export type StockChartPoint = {
  /** UNIX seconds (UTC). Compatible with lightweight-charts UTCTimestamp. */
  time: number;
  value: number;
  /**
   * Exchange/session calendar date `YYYY-MM-DD` when known (EODHD `date` for dailies;
   * US/Eastern session date for intraday). Used to align portfolio benchmark paths with
   * ledger dates without UTC midnight rounding drift.
   */
  sessionDate?: string;
  /** When API provides an IANA zone, used for price timestamp display. */
  timeZone?: string;
  /**
   * Tip-allowlist 1D multi-session charts (JPM/TSLA) on a fixed 12 AM–8 PM ET axis:
   * overnight (12a–4a) / pre / regular / post.
   */
  sessionPhase?: Stock1DSessionPhase;
};

export type StockChartResponse = {
  ticker: string;
  range: StockChartRange;
  series?: StockChartSeries;
  points: StockChartPoint[];
  /** True during US regular session — 1D uses EODHD intraday + live OHLCV (~60s). */
  liveSessionMinute?: boolean;
};

