/**
 * Shared instrument classification for provider routing.
 *
 * Ticker strings alone are not unique across asset classes (e.g. bare `BTC` is Bitcoin in
 * Finsepa crypto routes, but Tiingo also lists an unrelated equity). Callers must pass an
 * explicit {@link MarketAssetClass} when they intentionally want the equity interpretation of
 * a crypto-catalog ticker. Without that, equity-only providers refuse the symbol.
 *
 * Client-safe — no server-only imports.
 */

import { toSupportedCryptoTicker } from "@/lib/market/crypto-meta";
import {
  WATCHLIST_CRYPTO_PREFIX,
  WATCHLIST_FOREX_PREFIX,
  WATCHLIST_INDEX_PREFIX,
} from "@/lib/watchlist/constants";

export type MarketAssetClass = "equity" | "etf" | "crypto" | "index" | "forex" | "unknown";

export type InstrumentResolution =
  | "explicit"
  | "prefix"
  | "suffix"
  | "pair"
  | "crypto_catalog"
  | "index_base"
  | "assumed_equity"
  | "ambiguous"
  | "empty"
  | "malformed";

export type InstrumentRef = {
  symbol: string;
  /** Route / DB / search / watchlist metadata when known. */
  assetClass?: MarketAssetClass | null;
  exchange?: string | null;
  currency?: string | null;
};

export type InstrumentIdentity = {
  /** Normalized Finsepa-facing symbol (e.g. `AAPL`, `BTC`, `GSPC.INDX`). */
  symbol: string;
  assetClass: MarketAssetClass;
  resolution: InstrumentResolution;
  /** Cache / dedupe key that includes asset class — prevents cross-class collisions. */
  canonicalId: string;
  exchange: string | null;
  currency: string | null;
};

/** Options for equity-only provider mappers (Tiingo / Yahoo stock tip). */
export type EquityProviderRoutingOptions = {
  /**
   * Explicit class from a stock/ETF route or collision test.
   * Required to map a Finsepa crypto-catalog ticker (e.g. `BTC`) through equity providers.
   */
  assetClass?: MarketAssetClass | null;
};

/**
 * Known cash-index bases (Yahoo caret map). Bare `GSPC` must not be treated as a US equity
 * for Tiingo 24x5 — use `GSPC.INDX` / index routes instead.
 */
const KNOWN_CASH_INDEX_BASES = new Set([
  "GSPC",
  "SPX",
  "NDX",
  "DJI",
  "DJX",
  "VIX",
  "RUT",
  "IXIC",
  "COMP",
  "BUK100P",
  "FTSE",
  "GDAXI",
  "N225",
  "FCHI",
  "HSI",
]);

const EQUITY_PROVIDER_CLASSES = new Set<MarketAssetClass>(["equity", "etf"]);

function emptyIdentity(): InstrumentIdentity {
  return {
    symbol: "",
    assetClass: "unknown",
    resolution: "empty",
    canonicalId: "unknown:",
    exchange: null,
    currency: null,
  };
}

function identityOf(
  symbol: string,
  assetClass: MarketAssetClass,
  resolution: InstrumentResolution,
  extras?: { exchange?: string | null; currency?: string | null },
): InstrumentIdentity {
  const sym = symbol.trim().toUpperCase();
  return {
    symbol: sym,
    assetClass,
    resolution,
    canonicalId: `${assetClass}:${sym}`,
    exchange: extras?.exchange?.trim().toUpperCase() || null,
    currency: extras?.currency?.trim().toUpperCase() || null,
  };
}

function stripWatchlistPrefix(raw: string): { symbol: string; classFromPrefix: MarketAssetClass | null } {
  const s = raw.trim();
  if (!s) return { symbol: "", classFromPrefix: null };
  const upper = s.toUpperCase();
  if (upper.startsWith(WATCHLIST_CRYPTO_PREFIX)) {
    return { symbol: s.slice(WATCHLIST_CRYPTO_PREFIX.length), classFromPrefix: "crypto" };
  }
  if (upper.startsWith(WATCHLIST_INDEX_PREFIX)) {
    return { symbol: s.slice(WATCHLIST_INDEX_PREFIX.length), classFromPrefix: "index" };
  }
  if (upper.startsWith(WATCHLIST_FOREX_PREFIX)) {
    return { symbol: s.slice(WATCHLIST_FOREX_PREFIX.length), classFromPrefix: "forex" };
  }
  // Loose `crypto:` (lowercase) seen in quote helpers.
  if (/^crypto:/i.test(s)) {
    return { symbol: s.replace(/^crypto:/i, ""), classFromPrefix: "crypto" };
  }
  return { symbol: s, classFromPrefix: null };
}

/**
 * Resolve instrument identity from a symbol string and optional explicit metadata.
 */
export function resolveInstrumentIdentity(input: string | InstrumentRef): InstrumentIdentity {
  if (input == null) return emptyIdentity();

  const ref: InstrumentRef = typeof input === "string" ? { symbol: input } : input;
  const exchange = ref.exchange?.trim() ? ref.exchange.trim().toUpperCase() : null;
  const currency = ref.currency?.trim() ? ref.currency.trim().toUpperCase() : null;

  const { symbol: afterPrefix, classFromPrefix } = stripWatchlistPrefix(String(ref.symbol ?? ""));
  let raw = afterPrefix.trim();
  if (!raw) return emptyIdentity();

  // Explicit metadata wins (collision-safe: crypto BTC vs equity BTC).
  const explicit = ref.assetClass ?? null;
  if (explicit && explicit !== "unknown") {
    let sym = raw.toUpperCase();
    if (explicit === "crypto") {
      const base = toSupportedCryptoTicker(sym) ?? normalizeLooseCryptoBase(sym);
      if (base) sym = base;
    }
    if (explicit === "index" && !/\.INDX$/i.test(sym) && !sym.startsWith("^")) {
      const bare = stripTrailingExchange(sym);
      if (KNOWN_CASH_INDEX_BASES.has(bare)) sym = `${bare}.INDX`;
    }
    return identityOf(sym, explicit, "explicit", { exchange, currency });
  }

  if (classFromPrefix) {
    let sym = raw.toUpperCase();
    if (classFromPrefix === "crypto") {
      const base = toSupportedCryptoTicker(sym) ?? normalizeLooseCryptoBase(sym);
      if (base) sym = base;
    }
    return identityOf(sym, classFromPrefix, "prefix", { exchange, currency });
  }

  const upper = raw.toUpperCase();

  // Yahoo caret index → Finsepa `.INDX` form.
  if (upper.startsWith("^")) {
    const base = upper.slice(1);
    if (!base) return identityOf(upper, "unknown", "malformed", { exchange, currency });
    return identityOf(`${base}.INDX`, "index", "suffix", { exchange, currency });
  }

  // EODHD / Finsepa suffixes.
  if (/\.CC$/i.test(upper)) {
    const base = toSupportedCryptoTicker(upper) ?? normalizeLooseCryptoBase(upper);
    if (!base) {
      return identityOf(upper, "unknown", "malformed", { exchange, currency });
    }
    return identityOf(base, "crypto", "suffix", { exchange, currency });
  }
  if (/\.INDX$/i.test(upper)) {
    return identityOf(upper, "index", "suffix", { exchange, currency });
  }
  if (/\.FOREX$/i.test(upper)) {
    return identityOf(upper, "forex", "suffix", { exchange, currency });
  }
  if (/\.US$/i.test(upper)) {
    const bare = upper.slice(0, -3).replace(/\./g, "-");
    if (!bare || !/^[A-Z][A-Z0-9.-]*$/.test(bare.replace(/-/g, ""))) {
      return identityOf(upper, "unknown", "malformed", { exchange, currency });
    }
    // `.US` is an explicit US listing marker — equity/ETF family for provider routing.
    return identityOf(upper.slice(0, -3).replace(/-/g, "."), "equity", "suffix", {
      exchange: exchange ?? "US",
      currency: currency ?? "USD",
    });
  }

  // Crypto pair forms without requiring catalog membership for identity (still crypto class).
  const pair = /^([A-Z0-9]{1,20})-(USD|USDT|EUR|GBP)$/i.exec(upper);
  if (pair) {
    const base = pair[1]!.toUpperCase();
    const catalog = toSupportedCryptoTicker(base);
    return identityOf(catalog ?? base, "crypto", "pair", { exchange, currency });
  }

  // Known cash-index bases without `.INDX`.
  const bare = stripTrailingExchange(upper);
  if (KNOWN_CASH_INDEX_BASES.has(bare) && !upper.includes(".")) {
    return identityOf(`${bare}.INDX`, "index", "index_base", { exchange, currency });
  }

  // Finsepa crypto asset catalog (BTC, ETH, SOL, …) — bare ticker is crypto unless
  // the caller passed explicit equity/etf (handled above).
  const cryptoTicker = toSupportedCryptoTicker(upper);
  if (cryptoTicker) {
    return identityOf(cryptoTicker, "crypto", "crypto_catalog", { exchange, currency });
  }

  // Malformed bare tokens.
  if (!/^[A-Z][A-Z0-9.-]*$/.test(upper.replace(/\./g, ""))) {
    return identityOf(upper, "unknown", "malformed", { exchange, currency });
  }

  // Default: US equity/ETF-style bare ticker (AAPL, SPY, GLXY, IBIT, …).
  return identityOf(upper.replace(/-/g, "."), "equity", "assumed_equity", {
    exchange,
    currency,
  });
}

function stripTrailingExchange(sym: string): string {
  const s = sym.trim().toUpperCase();
  const dot = s.lastIndexOf(".");
  if (dot <= 0) return s;
  return s.slice(0, dot);
}

function normalizeLooseCryptoBase(symbol: string): string | null {
  const up = symbol.trim().toUpperCase();
  if (!up) return null;
  const noSuffix = up.replace(/\.(CC|US)$/i, "");
  const base = noSuffix.split("-")[0] ?? noSuffix;
  return /^[A-Z0-9]{1,12}$/.test(base) ? base : null;
}

/** True when identity may use US equity tip / Tiingo equity / stock forming-session gates. */
export function isEquityProviderInstrument(identity: InstrumentIdentity): boolean {
  if (!identity.symbol) return false;
  if (identity.resolution === "empty" || identity.resolution === "malformed") return false;
  if (identity.resolution === "ambiguous") return false;
  if (!EQUITY_PROVIDER_CLASSES.has(identity.assetClass)) return false;
  return true;
}

/**
 * Whether a raw symbol (optional explicit class) may enter equity-only provider paths.
 * Crypto-catalog bare tickers require `assetClass: "equity" | "etf"`.
 */
export function allowsEquityProviderRouting(
  symbol: string,
  opts?: EquityProviderRoutingOptions,
): boolean {
  const identity = resolveInstrumentIdentity({
    symbol,
    assetClass: opts?.assetClass ?? null,
  });
  return isEquityProviderInstrument(identity);
}

/** Canonical cache segment for equity-provider keys (includes class). */
export function equityProviderCacheSegment(
  symbol: string,
  opts?: EquityProviderRoutingOptions,
): string | null {
  if (!allowsEquityProviderRouting(symbol, opts)) return null;
  const identity = resolveInstrumentIdentity({
    symbol,
    assetClass: opts?.assetClass ?? null,
  });
  return identity.canonicalId;
}
