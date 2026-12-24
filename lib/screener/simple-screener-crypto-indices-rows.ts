import "server-only";

import type { CryptoMeta } from "@/lib/market/eodhd-crypto";
import { CRYPTO_TOP10 } from "@/lib/market/eodhd-crypto";
import { getCryptoLogoUrl } from "@/lib/crypto/crypto-logo-url";
import type { CryptoTop10Row } from "@/lib/market/crypto-top10";
import type { IndexTableRow } from "@/lib/market/indices-top10";
import type {
  CryptoDerivedSlice,
  SimpleCryptoDerived,
  SimpleIndicesDerived,
  SimpleMarketData,
} from "@/lib/market/simple-market-layer";
import { reducedCryptoMarketCapDisplay } from "@/lib/market/reduced-universe";
import { resolveCryptoMarketCapUsd } from "@/lib/market/crypto-mcap-fallback";
import { formatMarketCapCompactNoCurrency } from "@/lib/screener/eod-derived-metrics";
import { sortCryptoMetasByMarketCap } from "@/lib/screener/crypto-mcap-sort";
import type { EtfTableRow, ScreenerEtfMeta } from "@/lib/screener/screener-etfs-universe";
import { SCREENER_INDICES_10 } from "@/lib/screener/screener-indices-universe";
import type { SimpleEtfsDerived } from "@/lib/market/simple-market-layer";
import { buildEtfTableRow } from "@/lib/screener/etf-table-row-values";

export { cryptoMarketCapSortKey, sortCryptoMetasByMarketCap } from "@/lib/screener/crypto-mcap-sort";

/** When realtime is missing, use last EOD close from the spark strip; 1D % needs two closes. */
function sparkFallbackPriceAnd1d(d: CryptoDerivedSlice | undefined): { price: number | null; change1d: number | null } {
  const s = d?.last5DailyCloses;
  if (!s || !s.length) return { price: null, change1d: null };
  const last = s[s.length - 1]!;
  if (!Number.isFinite(last) || last <= 0) return { price: null, change1d: null };
  if (s.length < 2) return { price: last, change1d: null };
  const prev = s[s.length - 2]!;
  const change1d =
    Number.isFinite(prev) && prev > 0 ? ((last - prev) / prev) * 100 : null;
  return { price: last, change1d };
}

function positiveSpotOrNull(n: number | null | undefined): number | null {
  if (n == null || !Number.isFinite(n) || n <= 0) return null;
  return n;
}

/** Screener crypto rows for a meta list — same mapping as `/api/screener/crypto-top10` (page 1). */
export function cryptoScreenerRowsFromMetas(
  metas: readonly CryptoMeta[],
  data: SimpleMarketData,
  derived: SimpleCryptoDerived,
): CryptoTop10Row[] {
  return metas.map((c) => {
    const sym = c.symbol;
    const q = data.crypto[sym];
    const d = derived[sym];
    const fb = sparkFallbackPriceAnd1d(d);
    const livePx = positiveSpotOrNull(q?.price);
    const price = livePx ?? positiveSpotOrNull(fb.price);
    const changePercent1D =
      livePx != null && q?.changePercent1D != null && Number.isFinite(q.changePercent1D)
        ? q.changePercent1D
        : fb.change1d;
    return {
      symbol: sym,
      name: c.name,
      logoUrl: getCryptoLogoUrl(sym),
      price,
      changePercent1D,
      changePercent1M: d?.changePercent1M ?? null,
      changePercentYTD: d?.changePercentYTD ?? null,
      marketCap: (() => {
        const resolved = resolveCryptoMarketCapUsd(sym, d?.marketCapUsd ?? null);
        if (resolved != null) return formatMarketCapCompactNoCurrency(resolved);
        return reducedCryptoMarketCapDisplay(sym);
      })(),
      sparkline5d: d?.last5DailyCloses ?? [],
    };
  });
}

/** Like {@link cryptoScreenerRowsFromMetas} but ordered by snapshot market cap (Yahoo/CMC-style). */
export function cryptoScreenerRowsFromMetasByMarketCap(
  metas: readonly CryptoMeta[],
  data: SimpleMarketData,
  derived: SimpleCryptoDerived,
): CryptoTop10Row[] {
  return cryptoScreenerRowsFromMetas(sortCryptoMetasByMarketCap(metas, derived), data, derived);
}

/** Screener crypto rows — hot-seed quotes path; prefer {@link cryptoScreenerRowsFromMetasByMarketCap} on full universe. */
export function cryptoTop10RowsFromSimpleLayers(
  data: SimpleMarketData,
  derived: SimpleCryptoDerived,
): CryptoTop10Row[] {
  return cryptoScreenerRowsFromMetasByMarketCap(CRYPTO_TOP10, data, derived);
}

/** Screener indices rows — same mapping as `/api/screener/indices-top10` (10 benchmarks). */
export function indicesTableRowsFromSimpleLayers(
  data: SimpleMarketData,
  derived: SimpleIndicesDerived,
): IndexTableRow[] {
  return SCREENER_INDICES_10.map(({ name, symbol }) => {
    const q = data.indices[symbol];
    const d = derived[symbol];
    // Live quotes can be missing (partial realtime / frozen gaps) while 1M/YTD still
    // exist on derived — fall back to last EOD closes like crypto rows.
    const fb = sparkFallbackPriceAnd1d(d);
    const livePx = positiveSpotOrNull(q?.price);
    const value = livePx ?? positiveSpotOrNull(fb.price) ?? Number.NaN;
    const change1D =
      livePx != null && q?.changePercent1D != null && Number.isFinite(q.changePercent1D)
        ? q.changePercent1D
        : fb.change1d != null && Number.isFinite(fb.change1d)
          ? fb.change1d
          : Number.NaN;
    return {
      name,
      symbol,
      value,
      change1D,
      change1M: d?.changePercent1M ?? null,
      changeYTD: d?.changePercentYTD ?? null,
    };
  });
}

function etfQuoteForTicker(data: SimpleMarketData, ticker: string) {
  const tk = ticker.trim().toUpperCase();
  return data.extraScreenerStocks[tk] ?? data.extraScreenerStocks[ticker];
}

/** Screener ETFs rows — same mapping as indices (price + 1D / 1M / YTD). */
export function etfsTableRowsFromSimpleLayers(
  data: SimpleMarketData,
  derived: SimpleEtfsDerived,
  metas: readonly ScreenerEtfMeta[],
): EtfTableRow[] {
  // Missing quote / bars → NaN / null ("-" in UI, `null` over JSON); never a fake 0.
  return metas.map(({ name, ticker, refund1dP, refund1mP, refundYtdP, adjustedClose }) => {
    const tk = ticker.trim().toUpperCase();
    return buildEtfTableRow({
      ticker: tk,
      name,
      quote: etfQuoteForTicker(data, tk),
      derived: derived[tk],
      meta: { adjustedClose, refund1dP, refund1mP, refundYtdP },
    });
  });
}
