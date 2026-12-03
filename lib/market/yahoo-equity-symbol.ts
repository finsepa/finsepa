/**
 * Map Finsepa / EODHD symbols → Yahoo Finance chart symbols.
 * Stocks/ETFs: bare ticker. Indices: caret form (`GSPC.INDX` → `^GSPC`).
 */

const INDEX_TO_YAHOO: Readonly<Record<string, string>> = {
  GSPC: "^GSPC",
  SPX: "^GSPC",
  NDX: "^NDX",
  DJI: "^DJI",
  DJX: "^DJI",
  VIX: "^VIX",
  RUT: "^RUT",
  IXIC: "^IXIC",
  COMP: "^IXIC",
  // EODHD FTSE key ≠ Yahoo caret symbol.
  BUK100P: "^FTSE",
  FTSE: "^FTSE",
  GDAXI: "^GDAXI",
  N225: "^N225",
  FCHI: "^FCHI",
  HSI: "^HSI",
};

/** Strip exchange suffix (`AAPL.US` → `AAPL`, `GSPC.INDX` → `GSPC`). */
export function stripEodhdExchangeSuffix(symbol: string): string {
  const s = symbol.trim().toUpperCase();
  if (!s) return "";
  const dot = s.lastIndexOf(".");
  if (dot <= 0) return s;
  return s.slice(0, dot);
}

/**
 * Yahoo chart symbol for a Finsepa route / EODHD provider symbol.
 * Returns null when we should not call Yahoo (empty / unknown).
 */
export function yahooSymbolForEquity(finsepaSymbol: string): string | null {
  const raw = finsepaSymbol.trim().toUpperCase();
  if (!raw) return null;

  // Already a Yahoo index form.
  if (raw.startsWith("^")) return raw;

  const base = stripEodhdExchangeSuffix(raw);
  if (!base) return null;

  if (/\.INDX$/i.test(raw) || INDEX_TO_YAHOO[base]) {
    return INDEX_TO_YAHOO[base] ?? `^${base}`;
  }

  // US listed stock / ETF — Yahoo uses the bare ticker (BRK-B stays BRK-B).
  return base;
}

export function isYahooIndexSymbol(yahooSymbol: string): boolean {
  return yahooSymbol.trim().startsWith("^");
}
