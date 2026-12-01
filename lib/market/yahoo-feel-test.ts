/**
 * Weekend feel-test: prefer Yahoo chart last price for listed crypto bases
 * (default BTC) so we can judge Yahoo “live” while US equities are closed.
 *
 * Production stocks will use the same Yahoo HTTP helper later; crypto stays on
 * Binance/Kraken/OKX when this env is unset/empty.
 *
 * `YAHOO_FEEL_TEST_CRYPTO=BTC` or `BTC,ETH` — empty string disables.
 */
function parseBases(raw: string | undefined): string[] {
  if (raw == null) return [];
  if (!raw.trim()) return [];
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

export function yahooFeelTestCryptoBases(): readonly string[] {
  return parseBases(process.env.YAHOO_FEEL_TEST_CRYPTO);
}

export function usesYahooFeelTestCrypto(routeSymbol: string): boolean {
  const base = routeSymbol.trim().toUpperCase().replace(/[-_]?USD$/i, "");
  if (!base) return false;
  return yahooFeelTestCryptoBases().includes(base);
}

/** Yahoo Finance symbol for a crypto base (BTC → BTC-USD). */
export function yahooSymbolForCryptoBase(routeSymbol: string): string | null {
  const base = routeSymbol.trim().toUpperCase().replace(/[-_]?USD$/i, "");
  if (!base) return null;
  return `${base}-USD`;
}
