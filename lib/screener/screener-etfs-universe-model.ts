/**
 * Screener → ETFs universe rules (pure; unit-tested in `screener-etfs-universe-model.test.ts`).
 *
 * Source order:
 * 1. EODHD screener rows (sector = ETFs, sorted by provider `market_capitalization` ≈ AUM), re-sorted
 *    here by that value so the order is deterministic.
 * 2. {@link CURATED_US_ETFS_TOP100} fills any gap (provider down, key missing, short page) in its
 *    fixed rank order. Curated rows carry ticker + name only — no prices, AUM or returns.
 */

/** Screener ETFs tab — rows in the universe (web paginates; iOS lists them all). */
export const SCREENER_ETFS_TOP_N = 100;

export type EtfUniverseCandidate = {
  ticker: string;
  name: string;
  /** Provider market cap / AUM (USD) — EODHD rows only. */
  marketCapUsd?: number | null;
  refund1dP: number | null;
  refund1mP: number | null;
  refundYtdP: number | null;
  adjustedClose: number | null;
};

export type EtfUniverseMeta = {
  ticker: string;
  name: string;
  refund1dP: number | null;
  refund1mP: number | null;
  refundYtdP: number | null;
  adjustedClose: number | null;
};

/** Plain US listing codes we can quote, chart and open (`BRK.B`-style dots allowed; no `.US` suffix / crypto pairs). */
export function isSupportedUsEtfTicker(raw: string): boolean {
  const t = raw.trim().toUpperCase();
  return /^[A-Z][A-Z0-9]{0,5}([.-][A-Z])?$/.test(t);
}

/**
 * Largest popular US ETFs, approximate AUM rank (fallback only). Deterministic; edit as a list.
 * Names are display labels; metrics always come from the provider.
 */
export const CURATED_US_ETFS_TOP100: readonly { ticker: string; name: string }[] = [
  { ticker: "VOO", name: "Vanguard S&P 500 ETF" },
  { ticker: "IVV", name: "iShares Core S&P 500 ETF" },
  { ticker: "SPY", name: "SPDR S&P 500 ETF Trust" },
  { ticker: "VTI", name: "Vanguard Total Stock Market ETF" },
  { ticker: "QQQ", name: "Invesco QQQ Trust" },
  { ticker: "VUG", name: "Vanguard Growth ETF" },
  { ticker: "VEA", name: "Vanguard FTSE Developed Markets ETF" },
  { ticker: "IEFA", name: "iShares Core MSCI EAFE ETF" },
  { ticker: "VTV", name: "Vanguard Value ETF" },
  { ticker: "BND", name: "Vanguard Total Bond Market ETF" },
  { ticker: "AGG", name: "iShares Core U.S. Aggregate Bond ETF" },
  { ticker: "GLD", name: "SPDR Gold Shares" },
  { ticker: "IWF", name: "iShares Russell 1000 Growth ETF" },
  { ticker: "IJH", name: "iShares Core S&P Mid-Cap ETF" },
  { ticker: "IEMG", name: "iShares Core MSCI Emerging Markets ETF" },
  { ticker: "VXUS", name: "Vanguard Total International Stock ETF" },
  { ticker: "VGT", name: "Vanguard Information Technology ETF" },
  { ticker: "VWO", name: "Vanguard FTSE Emerging Markets ETF" },
  { ticker: "IJR", name: "iShares Core S&P Small-Cap ETF" },
  { ticker: "VIG", name: "Vanguard Dividend Appreciation ETF" },
  { ticker: "IWB", name: "iShares Russell 1000 ETF" },
  { ticker: "VO", name: "Vanguard Mid-Cap ETF" },
  { ticker: "IBIT", name: "iShares Bitcoin Trust ETF" },
  { ticker: "BNDX", name: "Vanguard Total International Bond ETF" },
  { ticker: "RSP", name: "Invesco S&P 500 Equal Weight ETF" },
  { ticker: "SCHD", name: "Schwab U.S. Dividend Equity ETF" },
  { ticker: "IWM", name: "iShares Russell 2000 ETF" },
  { ticker: "ITOT", name: "iShares Core S&P Total U.S. Stock Market ETF" },
  { ticker: "VB", name: "Vanguard Small-Cap ETF" },
  { ticker: "IWD", name: "iShares Russell 1000 Value ETF" },
  { ticker: "EFA", name: "iShares MSCI EAFE ETF" },
  { ticker: "VYM", name: "Vanguard High Dividend Yield ETF" },
  { ticker: "QQQM", name: "Invesco NASDAQ 100 ETF" },
  { ticker: "SCHX", name: "Schwab U.S. Large-Cap ETF" },
  { ticker: "VCIT", name: "Vanguard Intermediate-Term Corporate Bond ETF" },
  { ticker: "XLK", name: "Technology Select Sector SPDR Fund" },
  { ticker: "SCHG", name: "Schwab U.S. Large-Cap Growth ETF" },
  { ticker: "IAU", name: "iShares Gold Trust" },
  { ticker: "VEU", name: "Vanguard FTSE All-World ex-US ETF" },
  { ticker: "TLT", name: "iShares 20+ Year Treasury Bond ETF" },
  { ticker: "VV", name: "Vanguard Large-Cap ETF" },
  { ticker: "IVW", name: "iShares S&P 500 Growth ETF" },
  { ticker: "SGOV", name: "iShares 0-3 Month Treasury Bond ETF" },
  { ticker: "IEF", name: "iShares 7-10 Year Treasury Bond ETF" },
  { ticker: "BIL", name: "SPDR Bloomberg 1-3 Month T-Bill ETF" },
  { ticker: "MUB", name: "iShares National Muni Bond ETF" },
  { ticker: "VTEB", name: "Vanguard Tax-Exempt Bond ETF" },
  { ticker: "IWR", name: "iShares Russell Mid-Cap ETF" },
  { ticker: "XLF", name: "Financial Select Sector SPDR Fund" },
  { ticker: "VCSH", name: "Vanguard Short-Term Corporate Bond ETF" },
  { ticker: "DIA", name: "SPDR Dow Jones Industrial Average ETF Trust" },
  { ticker: "IUSB", name: "iShares Core Total USD Bond Market ETF" },
  { ticker: "JEPI", name: "JPMorgan Equity Premium Income ETF" },
  { ticker: "SCHF", name: "Schwab International Equity ETF" },
  { ticker: "VNQ", name: "Vanguard Real Estate ETF" },
  { ticker: "MDY", name: "SPDR S&P MidCap 400 ETF Trust" },
  { ticker: "BSV", name: "Vanguard Short-Term Bond ETF" },
  { ticker: "LQD", name: "iShares iBoxx $ Investment Grade Corporate Bond ETF" },
  { ticker: "SCHB", name: "Schwab U.S. Broad Market ETF" },
  { ticker: "IVE", name: "iShares S&P 500 Value ETF" },
  { ticker: "DGRO", name: "iShares Core Dividend Growth ETF" },
  { ticker: "XLV", name: "Health Care Select Sector SPDR Fund" },
  { ticker: "VGIT", name: "Vanguard Intermediate-Term Treasury ETF" },
  { ticker: "GOVT", name: "iShares U.S. Treasury Bond ETF" },
  { ticker: "JEPQ", name: "JPMorgan Nasdaq Equity Premium Income ETF" },
  { ticker: "VBR", name: "Vanguard Small-Cap Value ETF" },
  { ticker: "SHY", name: "iShares 1-3 Year Treasury Bond ETF" },
  { ticker: "IGSB", name: "iShares 1-5 Year Investment Grade Corporate Bond ETF" },
  { ticker: "VT", name: "Vanguard Total World Stock ETF" },
  { ticker: "XLE", name: "Energy Select Sector SPDR Fund" },
  { ticker: "SCHA", name: "Schwab U.S. Small-Cap ETF" },
  { ticker: "USMV", name: "iShares MSCI USA Min Vol Factor ETF" },
  { ticker: "TIP", name: "iShares TIPS Bond ETF" },
  { ticker: "VXF", name: "Vanguard Extended Market ETF" },
  { ticker: "SPYG", name: "SPDR Portfolio S&P 500 Growth ETF" },
  { ticker: "MBB", name: "iShares MBS ETF" },
  { ticker: "QUAL", name: "iShares MSCI USA Quality Factor ETF" },
  { ticker: "VHT", name: "Vanguard Health Care ETF" },
  { ticker: "XLY", name: "Consumer Discretionary Select Sector SPDR Fund" },
  { ticker: "HYG", name: "iShares iBoxx $ High Yield Corporate Bond ETF" },
  { ticker: "SMH", name: "VanEck Semiconductor ETF" },
  { ticker: "COWZ", name: "Pacer US Cash Cows 100 ETF" },
  { ticker: "VMBS", name: "Vanguard Mortgage-Backed Securities ETF" },
  { ticker: "SPDW", name: "SPDR Portfolio Developed World ex-US ETF" },
  { ticker: "XLI", name: "Industrial Select Sector SPDR Fund" },
  { ticker: "FBTC", name: "Fidelity Wise Origin Bitcoin Fund" },
  { ticker: "MGK", name: "Vanguard Mega Cap Growth ETF" },
  { ticker: "SCHP", name: "Schwab U.S. TIPS ETF" },
  { ticker: "ACWI", name: "iShares MSCI ACWI ETF" },
  { ticker: "SLV", name: "iShares Silver Trust" },
  { ticker: "EEM", name: "iShares MSCI Emerging Markets ETF" },
  { ticker: "XLC", name: "Communication Services Select Sector SPDR Fund" },
  { ticker: "SCHV", name: "Schwab U.S. Large-Cap Value ETF" },
  { ticker: "VOE", name: "Vanguard Mid-Cap Value ETF" },
  { ticker: "XLU", name: "Utilities Select Sector SPDR Fund" },
  { ticker: "SPYV", name: "SPDR Portfolio S&P 500 Value ETF" },
  { ticker: "IXUS", name: "iShares Core MSCI Total International Stock ETF" },
  { ticker: "VOT", name: "Vanguard Mid-Cap Growth ETF" },
  { ticker: "VGSH", name: "Vanguard Short-Term Treasury ETF" },
  { ticker: "ARKK", name: "ARK Innovation ETF" },
];

function positiveOrNull(v: number | null | undefined): number | null {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null;
}

/**
 * Provider rows first (AUM desc, ticker tiebreak), then curated fill — unique, supported tickers,
 * at most `n`. Curated fill never invents metrics (all null).
 */
export function buildScreenerEtfUniverse(
  providerRows: readonly EtfUniverseCandidate[],
  curated: readonly { ticker: string; name: string }[] = CURATED_US_ETFS_TOP100,
  n: number = SCREENER_ETFS_TOP_N,
): EtfUniverseMeta[] {
  const cap = Math.max(0, Math.trunc(n));
  const ranked = providerRows
    .map((r, i) => ({ r, i, t: r.ticker.trim().toUpperCase(), aum: positiveOrNull(r.marketCapUsd) }))
    .filter((x) => isSupportedUsEtfTicker(x.t))
    .sort((a, b) => {
      if (a.aum != null && b.aum != null && a.aum !== b.aum) return b.aum - a.aum;
      if (a.aum != null && b.aum == null) return -1;
      if (a.aum == null && b.aum != null) return 1;
      return a.t < b.t ? -1 : a.t > b.t ? 1 : a.i - b.i;
    });

  const out: EtfUniverseMeta[] = [];
  const seen = new Set<string>();
  for (const { r, t } of ranked) {
    if (out.length >= cap) break;
    if (seen.has(t)) continue;
    seen.add(t);
    out.push({
      ticker: t,
      name: r.name.trim() || t,
      refund1dP: r.refund1dP,
      refund1mP: r.refund1mP,
      refundYtdP: r.refundYtdP,
      adjustedClose: r.adjustedClose,
    });
  }
  for (const e of curated) {
    if (out.length >= cap) break;
    const t = e.ticker.trim().toUpperCase();
    if (!isSupportedUsEtfTicker(t) || seen.has(t)) continue;
    seen.add(t);
    out.push({ ticker: t, name: e.name, refund1dP: null, refund1mP: null, refundYtdP: null, adjustedClose: null });
  }
  return out;
}

/**
 * `etfs_tab` hub was built for the current universe — rejects a pre-expansion 20-row blob so it is
 * rebuilt once. Compares the tickers the hub *requested* (`screenerStocksPage2Tickers`), so a rebuild
 * always satisfies it even when some provider quotes are missing (no rebuild loop / provider fan-out).
 */
export function etfsTabCoversUniverse(
  data:
    | { extraScreenerStocks?: Record<string, unknown> | null; screenerStocksPage2Tickers?: readonly string[] | null }
    | null
    | undefined,
  universeTickers: readonly string[],
): boolean {
  if (!data) return false;
  const quotes = data.extraScreenerStocks ?? {};
  if (Object.keys(quotes).length === 0) return false;
  if (universeTickers.length === 0) return true;
  const requested = new Set((data.screenerStocksPage2Tickers ?? []).map((t) => t.trim().toUpperCase()));
  for (const t of universeTickers) if (!requested.has(t.trim().toUpperCase())) return false;
  return true;
}

export type EtfsDerivedSource = "blob" | "blob+bar_snapshots" | "bar_snapshots" | "none";

/**
 * Request-path ETF 1M / YTD inputs. There is deliberately no provider dependency: a UI cold miss
 * reads the cron-built `etfs_derived` blob, then fills gaps from shared per-symbol EOD bar snapshots
 * (one batched DB read, only for tickers the blob lacks). Tickers still missing fall back to the
 * EODHD screener returns already in the universe meta (see `buildEtfTableRow`) — never 100 history calls.
 */
export async function resolveEtfsDerivedForRequest<D, B>(deps: {
  universe: readonly string[];
  readBlob: () => Promise<Record<string, D> | null>;
  readBarSnapshots: (tickers: readonly string[]) => Promise<ReadonlyMap<string, B>>;
  toDerived: (bars: B) => D;
}): Promise<{ derived: Record<string, D>; source: EtfsDerivedSource; missing: string[] }> {
  const universe = [...new Set(deps.universe.map((t) => t.trim().toUpperCase()).filter(Boolean))];
  const blob = (await deps.readBlob()) ?? {};
  const derived: Record<string, D> = {};
  for (const t of universe) if (blob[t] != null) derived[t] = blob[t]!;
  const blobHits = Object.keys(derived).length;

  let missing = universe.filter((t) => derived[t] == null);
  let barHits = 0;
  if (missing.length > 0) {
    const bars = await deps.readBarSnapshots(missing);
    for (const t of missing) {
      const b = bars.get(t);
      if (b == null) continue;
      derived[t] = deps.toDerived(b);
      barHits += 1;
    }
    missing = universe.filter((t) => derived[t] == null);
  }
  const source: EtfsDerivedSource =
    blobHits > 0 ? (barHits > 0 ? "blob+bar_snapshots" : "blob") : barHits > 0 ? "bar_snapshots" : "none";
  return { derived, source, missing };
}
