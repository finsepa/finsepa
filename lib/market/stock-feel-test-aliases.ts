/**
 * Dev feel-test route aliases — compare live tip + 1D UX approaches side by side.
 *
 * Examples:
 *   /stock/TSLA_YAHOO      → Yahoo tip + Robinhood-style 12a–8p multi-session 1D
 *   /stock/TSLA_MASSIVE    → Massive tip + same multi-session 1D
 *   /stock/TSLA_TIINGO     → Tiingo 24x5 tip + Tiingo 1m multi-session 1D
 *   /stock/TSLA_WEBSOCKET  → EODHD WS tip + 12a–8p multi-session 1D (REST extended + WS RTH)
 *
 * Plain /stock/TSLA (and JPM) temporarily share the multi-session 1D overnight test.
 * Suffixes also work for JPM_YAHOO, etc. `TINGO` is accepted as a typo alias for Tiingo.
 */

export type StockFeelTestApproach = "yahoo" | "massive" | "tiingo" | "websocket";

export type StockFeelTestAlias = {
  routeTicker: string;
  underlying: string;
  approach: StockFeelTestApproach;
  /** Short UX label (Yahoo Finance / Robinhood denser tip / Public-like session). */
  label: string;
};

const APPROACH_META: Record<
  StockFeelTestApproach,
  { label: string; suffixes: readonly string[] }
> = {
  yahoo: {
    label: "Yahoo",
    suffixes: ["YAHOO", "YF"],
  },
  massive: {
    label: "Massive / Robinhood-style",
    suffixes: ["MASSIVE", "RH", "ROBINHOOD"],
  },
  tiingo: {
    label: "Tiingo 24x5",
    suffixes: ["TIINGO", "TINGO"],
  },
  websocket: {
    label: "WebSocket + REST extended",
    suffixes: ["WEBSOCKET", "WS", "PUBLIC"],
  },
};

const SUFFIX_TO_APPROACH: ReadonlyMap<string, StockFeelTestApproach> = (() => {
  const m = new Map<string, StockFeelTestApproach>();
  for (const [approach, meta] of Object.entries(APPROACH_META) as Array<
    [StockFeelTestApproach, (typeof APPROACH_META)[StockFeelTestApproach]]
  >) {
    for (const suffix of meta.suffixes) m.set(suffix, approach);
  }
  return m;
})();

/**
 * `TSLA_YAHOO` → alias; plain `TSLA` → null.
 * Accepts `_` or `-` before a known approach suffix (works with `BRK-B_YAHOO`).
 */
export function parseStockFeelTestAlias(raw: string): StockFeelTestAlias | null {
  const routeTicker = raw.trim().toUpperCase();
  if (!routeTicker) return null;
  // Longest suffix first so `_ROBINHOOD` wins over a hypothetical shorter match.
  const suffixes = [...SUFFIX_TO_APPROACH.keys()].sort((a, b) => b.length - a.length);
  for (const suffix of suffixes) {
    for (const sep of ["_", "-"] as const) {
      const tail = `${sep}${suffix}`;
      if (!routeTicker.endsWith(tail)) continue;
      const underlying = routeTicker.slice(0, -tail.length);
      if (!underlying || !/^[A-Z0-9][A-Z0-9.-]*$/.test(underlying)) continue;
      if (SUFFIX_TO_APPROACH.has(underlying)) continue;
      const approach = SUFFIX_TO_APPROACH.get(suffix)!;
      return {
        routeTicker,
        underlying,
        approach,
        label: APPROACH_META[approach].label,
      };
    }
  }
  return null;
}

/** Symbol to send to Yahoo / Massive / EODHD / WS (strips feel-test suffix). */
export function resolveStockDataTicker(raw: string): string {
  const alias = parseStockFeelTestAlias(raw);
  if (alias) return alias.underlying;
  return raw.trim().toUpperCase();
}

export function stockFeelTestApproach(raw: string): StockFeelTestApproach | null {
  return parseStockFeelTestAlias(raw)?.approach ?? null;
}

export function stockFeelTestLabel(raw: string): string | null {
  return parseStockFeelTestAlias(raw)?.label ?? null;
}

/** All feel-test aliases use the fixed 12a–8p multi-session 1D (sources differ). */
export function usesStockFeelTestMultiSessionChart(raw: string): boolean {
  return stockFeelTestApproach(raw) != null;
}
