/** Rows per page — Screener → Companies (slice of snapshot hub; UI size ≠ EODHD cost). */
export const SCREENER_COMPANIES_PAGE_SIZE = 50;

/** Rows per page — Screener → Crypto (100 curated ≈ 2 pages). */
export const SCREENER_CRYPTO_PAGE_SIZE = 50;

/**
 * Universe window for Crypto Largest Gainers/Losers cards.
 * Matches `/api/screener/crypto-rows` max pageSize; full liquid set is ≈100.
 */
export const SCREENER_CRYPTO_MOVER_PAGE_SIZE = 100;

/** Rows per page — Screener → Indices (client-sliced from full cached payload). */
export const SCREENER_INDICES_PAGE_SIZE = 15;

/** Rows per page — Screener → ETFs (top 100 universe ≈ 2 pages, client-sliced from the cached payload). */
export const SCREENER_ETFS_PAGE_SIZE = 50;

/** Rows per page — Screener → Currencies (6 majors, single page). */
export const SCREENER_CURRENCIES_PAGE_SIZE = 6;
