"use client";

import { ChevronLeft } from "@/lib/icons";
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  useTransition,
  type ReactNode,
} from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";

import type { CryptoTop10Row } from "@/lib/market/crypto-top10";
import type { ScreenerTableRow } from "@/lib/screener/screener-static";
import type { IndexTableRow } from "@/lib/market/indices-top10";
import type { EtfTableRow } from "@/lib/screener/screener-etfs-universe";
import type { CurrencyTableRow } from "@/lib/screener/screener-currencies-universe";
import {
  isEmptyScreenerMarketTabPayload,
  type ScreenerPagePayload,
} from "@/lib/screener/screener-page-payload-types";
import { buildScreenerMarketTabApiUrl } from "@/lib/screener/build-screener-market-tab-url";
import {
  buildScreenerMarketTabCacheKey,
  fetchScreenerMarketTabPayload,
  resetScreenerMarketTabCacheIfStale,
  screenerMarketTabSegmentHint,
} from "@/lib/screener/screener-market-tab-cache";
import {
  parseScreenerMarketTab,
  SCREENER_MARKET_QUERY,
  screenerMarketTabLabelFromParam,
  screenerMarketTabParamFromLabel,
  type ScreenerMarketTabParam,
} from "@/lib/screener/screener-market-url";
import { screenerMarketTabFromSearchParams } from "@/lib/screener/screener-market-tab-url-state";
import type { ScreenerCanonicalSector } from "@/lib/screener/screener-gics-sectors";
import {
  parseScreenerIndustryDrill,
  SCREENER_INDUSTRY_QUERY,
  SCREENER_INDUSTRY_SECTOR_QUERY,
  type ScreenerIndustryDrill,
} from "@/lib/screener/screener-industry-url";
import { parseScreenerSectorParam, SCREENER_SECTOR_QUERY } from "@/lib/screener/screener-sector-url";
import {
  parseStocksSubTabParam,
  SCREENER_STOCKS_SUB_TAB_QUERY,
} from "@/lib/screener/screener-stocks-sub-tab-url";
import {
  SCREENER_COMPANIES_PAGE_SIZE,
  SCREENER_CRYPTO_PAGE_SIZE,
  SCREENER_ETFS_PAGE_SIZE,
  SCREENER_INDICES_PAGE_SIZE,
} from "@/lib/screener/screener-markets-page-size";
import { IndexCards } from "@/components/screener/index-cards";
import { TopRatedStocksStrip } from "@/components/screener/top-rated-stocks-strip";
import { MarketTabs, type MarketTab } from "@/components/screener/market-tabs";
import { useRegisterMarketsTabHost } from "@/components/screener/markets-tab-host-context";
import { UsMarketsSessionLabel } from "@/components/screener/us-markets-session-label";
import { STOCK_OVERVIEW_SECTION_HEADING_CLASS } from "@/components/design-system/card-surface-styles";
import { formatUsEquity1dMoveSessionLabel } from "@/lib/market/us-equity-market-session";
import { cn } from "@/lib/utils";
import { ScreenerIndustriesTable } from "@/components/screener/screener-industries-table";
import { ScreenerSectorsTable } from "@/components/screener/screener-sectors-table";
import { ScreenerTabs, type StocksSubTab } from "@/components/screener/screener-tabs";
import { ScreenerStocksSubTabMobileCard } from "@/components/screener/screener-stocks-sub-tab-mobile-card";
import { ScreenerTable } from "@/components/screener/screener-table";
import { mergeScreenerCompanyIdentities } from "@/lib/screener/screener-company-identity-storage";
import {
  buildScreenerCompaniesListKey,
  buildScreenerCompaniesPageCacheKey,
  fetchScreenerCompaniesPageCached,
  readScreenerCompaniesPageCache,
  resetScreenerCompaniesPageCacheIfStale,
  writeScreenerCompaniesPageCache,
} from "@/lib/screener/screener-companies-page-cache";
import {
  fetchScreenerGainersLosersCached,
  fetchScreenerIndustriesCached,
  fetchScreenerSectorsCached,
  readScreenerGainersLosersCache,
  readScreenerIndustriesCache,
  readScreenerSectorsCache,
  resetScreenerStocksSubtabCacheIfStale,
} from "@/lib/screener/screener-stocks-subtab-cache";
import { CryptoTable } from "@/components/screener/crypto-table";
import { EtfsTable } from "@/components/screener/etfs-table";
import { CurrenciesTable } from "@/components/screener/currencies-table";
import { IndicesTable } from "@/components/screener/indices-table";
import {
  ScreenerMarketTabSkeleton,
  StocksGainersLosersSkeleton,
  StocksTableSkeleton,
} from "@/components/markets/markets-skeletons";
import { ScreenerPagination } from "@/components/ui/table-pagination";
import { normalizeEtfTableRows } from "@/lib/screener/etf-table-row-values";
import { topbarSquircleIconClass } from "@/components/design-system/topbar-control-classes";
import { CryptoFearGreedCard } from "@/components/screener/crypto-fear-greed-card";
import { CryptoLargestMoversCard } from "@/components/screener/crypto-largest-movers-card";
import {
  cryptoMoverFallbackRows,
  splitCryptoLargestMovers,
  withCryptoMoverLocalFallbacks,
} from "@/lib/screener/screener-crypto-mover-fallbacks";
import { CryptoFearGreedModal } from "@/components/screener/crypto-fear-greed-modal";
import { useCryptoLiveQuotes } from "@/lib/market/use-crypto-live-quotes";
import { overlayCryptoTop10Rows } from "@/lib/screener/crypto-live-overlay";
import { useEquityLiveQuotes } from "@/lib/market/use-equity-live-quotes";
import {
  overlayEquityScreenerRows,
  overlayEquityValueRows,
} from "@/lib/screener/equity-live-overlay";
import type { CryptoFearGreedIndex } from "@/lib/market/alternative-fear-greed";
import type { ScreenerIndustryRow } from "@/lib/screener/screener-industries-types";
import type { ScreenerSectorRow } from "@/lib/screener/screener-sectors-types";

/** Always on — match iOS Markets (overnight tip corrects stale screener day %). */
function useEquityScreenerLiveEnabled(): boolean {
  return true;
}

/** Rows per list on the Stocks → Gainers & Losers sub-tab. */
const GAINERS_LOSERS_TOP_N = 10;

const GAINERS_LOSERS_TITLE_CLASS =
  "mb-3 text-[14px] font-semibold leading-5 text-fg-muted md:mb-5";

/** `Top gainers (Nov 14, 2026)` — session day for the 1D move, refreshes every minute. */
function GainersLosersSectionTitle({ kind }: { kind: "gainers" | "losers" }) {
  const [asOf, setAsOf] = useState(() => formatUsEquity1dMoveSessionLabel());
  useEffect(() => {
    const tick = () => setAsOf(formatUsEquity1dMoveSessionLabel());
    tick();
    const id = window.setInterval(tick, 60_000);
    return () => window.clearInterval(id);
  }, []);
  return (
    <div className={GAINERS_LOSERS_TITLE_CLASS}>
      Top {kind === "gainers" ? "gainers" : "losers"} ({asOf})
    </div>
  );
}

function StocksTabBody({
  stocksTotalCount,
  companiesRows,
  companiesRemoteLoading,
  stocksSubTab,
  gainersLosers,
  gainersLosersLoading,
  companiesPage,
  setCompaniesPage,
  sectorsRows,
  sectorsLoading,
  industriesRows,
  industriesLoading,
  companiesSectorFilter,
  companiesIndustryFilter,
  onClearCompaniesSector,
  useMobileStocksSubTabCard,
}: {
  stocksTotalCount: number;
  companiesRows: ScreenerTableRow[];
  companiesRemoteLoading: boolean;
  stocksSubTab: StocksSubTab;
  gainersLosers: { gainers: ScreenerTableRow[]; losers: ScreenerTableRow[] } | null;
  gainersLosersLoading: boolean;
  companiesPage: number;
  setCompaniesPage: (u: number | ((p: number) => number)) => void;
  sectorsRows: ScreenerSectorRow[] | null;
  sectorsLoading: boolean;
  industriesRows: ScreenerIndustryRow[] | null;
  industriesLoading: boolean;
  companiesSectorFilter: ScreenerCanonicalSector | null;
  companiesIndustryFilter: ScreenerIndustryDrill | null;
  onClearCompaniesSector: () => void;
  useMobileStocksSubTabCard: boolean;
}) {
  const companiesPageSize = SCREENER_COMPANIES_PAGE_SIZE;
  const companiesTotal = stocksTotalCount;
  const companiesLoading = companiesRemoteLoading;
  const companiesError = null as string | null;

  const totalPages = Math.max(1, Math.ceil(companiesTotal / companiesPageSize));
  const safeCompaniesPage = Math.min(totalPages, Math.max(1, companiesPage));

  const equityLiveEnabled = useEquityScreenerLiveEnabled();
  const equityLiveSymbols = useMemo(
    () => companiesRows.map((r) => r.ticker).filter(Boolean),
    [companiesRows],
  );
  const equityLiveQuotes = useEquityLiveQuotes(equityLiveEnabled, equityLiveSymbols);
  // Defer tip overlay until after hydration — wall-clock session + live quotes must not
  // disagree with SSR HTML (hydration mismatch remounts the whole table → lag).
  const liveOverlayReady = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );
  const liveCompaniesRows = useMemo(
    () =>
      overlayEquityScreenerRows(
        companiesRows,
        // After hydrate: `{}` so missing tips still get sun/moon + 0.00% (null = SSR skip).
        liveOverlayReady && equityLiveEnabled ? (equityLiveQuotes ?? {}) : null,
      ),
    [companiesRows, equityLiveEnabled, equityLiveQuotes, liveOverlayReady],
  );
  const liveGainersLosers = useMemo(() => {
    if (!gainersLosers || !equityLiveEnabled || !liveOverlayReady) return gainersLosers;
    const quotes = equityLiveQuotes ?? {};
    return {
      gainers: overlayEquityScreenerRows(gainersLosers.gainers, quotes),
      losers: overlayEquityScreenerRows(gainersLosers.losers, quotes),
    };
  }, [gainersLosers, equityLiveEnabled, equityLiveQuotes, liveOverlayReady]);

  const isSectorsDrill = stocksSubTab === "Sectors" && companiesSectorFilter != null;
  const isIndustriesDrill = stocksSubTab === "Industries" && companiesIndustryFilter != null;
  const isDrill = isSectorsDrill || isIndustriesDrill;
  const mobileTableChrome = useMobileStocksSubTabCard
    ? ({ hideMobileHeader: false, embeddedInMobileCard: true } as const)
    : ({ hideMobileHeader: false, embeddedInMobileCard: false } as const);

  if (isDrill) {
    return (
      <div>
        {companiesLoading && !companiesRows.length ? (
          <StocksTableSkeleton rows={SCREENER_COMPANIES_PAGE_SIZE} />
        ) : null}

        {!companiesLoading && companiesError ? (
          <div className="rounded-2xl border border-stroke bg-surface px-4 py-4 text-sm text-fg-muted">
            {companiesError}
          </div>
        ) : null}

        {!companiesLoading && !companiesError && companiesRows.length === 0 ? (
          <div className="rounded-2xl border border-stroke bg-surface px-4 py-6 text-center text-[14px] leading-6 text-fg-muted">
            {companiesIndustryFilter
              ? `No companies from "${companiesIndustryFilter.industry}" (${companiesIndustryFilter.sector}) appear in the current screener universe.`
              : companiesSectorFilter
                ? `No companies from the "${companiesSectorFilter}" sector appear in the current screener universe.`
                : "No companies to show."}
          </div>
        ) : null}

        {liveCompaniesRows.length > 0 ? (
          <ScreenerTable
            rows={liveCompaniesRows}
            rankOffset={(safeCompaniesPage - 1) * companiesPageSize}
          />
        ) : null}

        {companiesLoading && liveCompaniesRows.length > 0 ? (
          <p className="mt-3 text-sm font-medium text-fg-muted">Loading companies…</p>
        ) : null}

        <ScreenerPagination
          page={safeCompaniesPage}
          totalPages={totalPages}
          onPageChange={(p) => setCompaniesPage(p)}
          disabled={companiesLoading}
          aria-label="Companies list pages"
        />
      </div>
    );
  }

  let panel: ReactNode = null;
  let pagination: ReactNode = null;

  if (stocksSubTab === "Sectors") {
    panel =
      sectorsLoading && !sectorsRows?.length ? (
        <StocksTableSkeleton rows={12} {...mobileTableChrome} />
      ) : (
        <ScreenerSectorsTable rows={sectorsRows ?? []} {...mobileTableChrome} />
      );
  } else if (stocksSubTab === "Industries") {
    panel =
      industriesLoading && !industriesRows?.length ? (
        <StocksTableSkeleton rows={12} {...mobileTableChrome} />
      ) : (
        <ScreenerIndustriesTable rows={industriesRows ?? []} {...mobileTableChrome} />
      );
  } else if (stocksSubTab === "Companies") {
    panel = (
      <>
        {companiesSectorFilter ? (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-solid border-stroke bg-canvas px-4 py-2.5 max-md:border-b-[0.5px] md:mb-3 md:rounded-[10px] md:border md:px-3 md:py-2.5 sm:px-4">
            <p className="text-[13px] leading-5 text-fg sm:text-[14px]">
              Showing companies in{" "}
              <span className="font-semibold tabular-nums text-fg">{companiesSectorFilter}</span>
            </p>
            <button
              type="button"
              onClick={onClearCompaniesSector}
              className="shrink-0 rounded-full border border-stroke bg-surface px-3 py-1.5 text-[13px] font-medium leading-5 text-fg transition-colors hover:bg-surface-muted"
            >
              Show all companies
            </button>
          </div>
        ) : null}

        {companiesLoading && !companiesRows.length ? (
          <StocksTableSkeleton rows={SCREENER_COMPANIES_PAGE_SIZE} {...mobileTableChrome} />
        ) : null}

        {!companiesLoading && companiesError ? (
          <div className="px-4 py-4 text-sm text-fg-muted md:rounded-2xl md:border md:border-stroke md:bg-surface">
            {companiesError}
          </div>
        ) : null}

        {!companiesLoading && !companiesError && companiesRows.length === 0 ? (
          <div className="px-4 py-6 text-center text-[14px] leading-6 text-fg-muted md:rounded-2xl md:border md:border-stroke md:bg-surface">
            No companies to show.
          </div>
        ) : null}

        {liveCompaniesRows.length > 0 ? (
          <ScreenerTable
            rows={liveCompaniesRows}
            rankOffset={(safeCompaniesPage - 1) * companiesPageSize}
            {...mobileTableChrome}
          />
        ) : null}

        {companiesLoading && liveCompaniesRows.length > 0 ? (
          <p className="px-4 py-3 text-sm font-medium text-fg-muted md:px-0">Loading companies…</p>
        ) : null}
      </>
    );
    pagination = (
      <ScreenerPagination
        page={safeCompaniesPage}
        totalPages={totalPages}
        onPageChange={(p) => setCompaniesPage(p)}
        disabled={companiesLoading}
        aria-label="Companies list pages"
      />
    );
  } else if (gainersLosersLoading && !liveGainersLosers) {
    panel = <StocksGainersLosersSkeleton rows={GAINERS_LOSERS_TOP_N} {...mobileTableChrome} />;
  } else if (liveGainersLosers) {
    // Mobile: two separate table cards + titles (desktop keeps shared spacing; card is `md:contents`).
    const gainerTable = (
      <ScreenerTable rows={liveGainersLosers.gainers} {...mobileTableChrome} />
    );
    const loserTable = (
      <ScreenerTable rows={liveGainersLosers.losers} {...mobileTableChrome} />
    );
    panel = (
      <div className="flex flex-col">
        <div>
          <GainersLosersSectionTitle kind="gainers" />
          {useMobileStocksSubTabCard ? (
            <ScreenerStocksSubTabMobileCard>{gainerTable}</ScreenerStocksSubTabMobileCard>
          ) : (
            gainerTable
          )}
        </div>
        <div className="mt-4 md:mt-5">
          <GainersLosersSectionTitle kind="losers" />
          {useMobileStocksSubTabCard ? (
            <ScreenerStocksSubTabMobileCard>{loserTable}</ScreenerStocksSubTabMobileCard>
          ) : (
            loserTable
          )}
        </div>
      </div>
    );
  }

  if (useMobileStocksSubTabCard) {
    // Gainers & Losers already wraps each list in its own mobile card.
    if (stocksSubTab === "Gainers & Losers") {
      return (
        <>
          {panel}
          {pagination}
        </>
      );
    }
    return (
      <>
        <ScreenerStocksSubTabMobileCard>{panel}</ScreenerStocksSubTabMobileCard>
        {pagination}
      </>
    );
  }

  return (
    <>
      {panel}
      {pagination}
    </>
  );
}

function CryptoTabBody({
  cryptoTotalCount,
  cryptoPage,
  setCryptoPage,
  cryptoRowsResolved,
  cryptoMoverRows,
  cryptoRemoteLoading,
  fearGreed,
}: {
  cryptoTotalCount: number;
  cryptoPage: number;
  setCryptoPage: (u: number | ((p: number) => number)) => void;
  cryptoRowsResolved: CryptoTop10Row[];
  /** Full liquid window from market-tab payload (no extra `/crypto-rows` fetch). */
  cryptoMoverRows: CryptoTop10Row[];
  cryptoRemoteLoading: boolean;
  fearGreed: CryptoFearGreedIndex | null;
}) {
  const pageSize = SCREENER_CRYPTO_PAGE_SIZE;
  const totalPages = Math.max(1, Math.ceil(cryptoTotalCount / pageSize));
  const safeCryptoPage = Math.min(totalPages, Math.max(1, cryptoPage));

  const [fearGreedModalOpen, setFearGreedModalOpen] = useState(false);
  const liveQuotes = useCryptoLiveQuotes();
  const liveTableRows = useMemo(
    () => overlayCryptoTop10Rows(cryptoRowsResolved, liveQuotes),
    [cryptoRowsResolved, liveQuotes],
  );

  const movers = useMemo(() => {
    const source =
      cryptoMoverRows.length > 0
        ? withCryptoMoverLocalFallbacks(cryptoMoverRows)
        : withCryptoMoverLocalFallbacks(
            cryptoRowsResolved.length > 0 ? cryptoRowsResolved : cryptoMoverFallbackRows(),
          );
    return splitCryptoLargestMovers(overlayCryptoTop10Rows(source, liveQuotes));
  }, [cryptoMoverRows, cryptoRowsResolved, liveQuotes]);

  return (
    <div>
      <div className="mb-5 grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-3 sm:gap-4">
        <CryptoLargestMoversCard title="Largest Gainers" rows={movers.gainers} />
        <CryptoLargestMoversCard title="Largest Losers" rows={movers.losers} />
        <CryptoFearGreedCard data={fearGreed} onOpenFullscreen={() => setFearGreedModalOpen(true)} />
      </div>
      <CryptoTable
        initialRows={liveTableRows}
        rankOffset={(safeCryptoPage - 1) * pageSize}
      />

      <ScreenerPagination
        page={safeCryptoPage}
        totalPages={totalPages}
        onPageChange={(p) => setCryptoPage(p)}
        disabled={cryptoRemoteLoading}
        aria-label="Crypto list pages"
      />

      <CryptoFearGreedModal
        open={fearGreedModalOpen}
        onClose={() => setFearGreedModalOpen(false)}
        latestValue={fearGreed?.value ?? null}
        latestLabel={fearGreed?.classification ?? "—"}
      />
    </div>
  );
}

function EtfsTabBody({ etfsRows: rawEtfsRows }: { etfsRows: EtfTableRow[] }) {
  // JSON tab payloads turn NaN into null — normalize so missing values stay "-" (never 0).
  const etfsRows = useMemo(() => normalizeEtfTableRows(rawEtfsRows), [rawEtfsRows]);
  const [etfsPage, setEtfsPage] = useState(1);
  const pageSize = SCREENER_ETFS_PAGE_SIZE;
  const totalPages = Math.max(1, Math.ceil(etfsRows.length / pageSize));
  const safePage = Math.min(totalPages, Math.max(1, etfsPage));
  const slice = useMemo(
    () => etfsRows.slice((safePage - 1) * pageSize, safePage * pageSize),
    [etfsRows, safePage, pageSize],
  );
  const equityLiveEnabled = useEquityScreenerLiveEnabled();
  // Live overlay only for the visible page (shared cached quotes; not 100 symbols per visitor).
  const equityLiveSymbols = useMemo(() => slice.map((r) => r.symbol).filter(Boolean), [slice]);
  const equityLiveQuotes = useEquityLiveQuotes(equityLiveEnabled, equityLiveSymbols);
  const liveSlice = useMemo(
    () => overlayEquityValueRows(slice, equityLiveEnabled ? equityLiveQuotes : null),
    [slice, equityLiveEnabled, equityLiveQuotes],
  );
  return (
    <div>
      <EtfsTable initialRows={liveSlice} rankOffset={(safePage - 1) * pageSize} />
      {totalPages > 1 ? (
        <ScreenerPagination
          page={safePage}
          totalPages={totalPages}
          onPageChange={(p) => setEtfsPage(p)}
          aria-label="ETFs list pages"
        />
      ) : null}
    </div>
  );
}

function CurrenciesTabBody({ currenciesRows }: { currenciesRows: CurrencyTableRow[] }) {
  return (
    <div>
      <CurrenciesTable initialRows={currenciesRows} />
    </div>
  );
}

function IndicesTabBody({ indicesRows }: { indicesRows: IndexTableRow[] }) {
  const [indicesPage, setIndicesPage] = useState(1);
  const pageSize = SCREENER_INDICES_PAGE_SIZE;
  const totalPages = Math.max(1, Math.ceil(indicesRows.length / pageSize));
  const safePage = Math.min(totalPages, Math.max(1, indicesPage));
  const slice = useMemo(
    () => indicesRows.slice((safePage - 1) * pageSize, safePage * pageSize),
    [indicesRows, safePage, pageSize],
  );
  const equityLiveEnabled = useEquityScreenerLiveEnabled();
  const equityLiveSymbols = useMemo(
    () => slice.map((r) => r.symbol).filter(Boolean),
    [slice],
  );
  const equityLiveQuotes = useEquityLiveQuotes(equityLiveEnabled, equityLiveSymbols);
  const liveSlice = useMemo(
    () => overlayEquityValueRows(slice, equityLiveEnabled ? equityLiveQuotes : null),
    [slice, equityLiveEnabled, equityLiveQuotes],
  );

  return (
    <div>
      <IndicesTable initialRows={liveSlice} rankOffset={(safePage - 1) * pageSize} />
      <ScreenerPagination
        page={safePage}
        totalPages={totalPages}
        onPageChange={(p) => setIndicesPage(p)}
        aria-label="Indices list pages"
      />
    </div>
  );
}

export function MarketsSection({
  payload,
  showTabs = true,
}: {
  payload: ScreenerPagePayload;
  /** When false, tabs chrome is rendered by {@link ScreenerMarketChrome} (slim SSR). */
  showTabs?: boolean;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const urlTab = useMemo(() => screenerMarketTabFromSearchParams(searchParams), [searchParams]);
  const tabFromPayload = screenerMarketTabLabelFromParam(payload.market);
  const [displayTab, setDisplayTab] = useState<MarketTab>(tabFromPayload);
  const [activePayload, setActivePayload] = useState<ScreenerPagePayload>(payload);
  const [tabLoading, setTabLoading] = useState(() => isEmptyScreenerMarketTabPayload(payload));
  const [, startTransition] = useTransition();

  useEffect(() => {
    setActivePayload(payload);
    if (isEmptyScreenerMarketTabPayload(payload)) {
      setTabLoading(true);
    }
  }, [payload]);

  useEffect(() => {
    setDisplayTab(urlTab);
  }, [urlTab]);

  const stocksFiltersFromUrl = useCallback(
    (params: URLSearchParams) => ({
      stocksSector: parseScreenerSectorParam(params.get(SCREENER_SECTOR_QUERY)),
      stocksIndustry: parseScreenerIndustryDrill(
        params.get(SCREENER_INDUSTRY_QUERY),
        params.get(SCREENER_INDUSTRY_SECTOR_QUERY),
      ),
    }),
    [],
  );

  const ensureMarketTabPayload = useCallback(
    async (
      market: ScreenerMarketTabParam,
      params: URLSearchParams,
      opts?: { force?: boolean; quiet?: boolean; knownSegment?: string | null },
    ) => {
      const { stocksSector, stocksIndustry } = stocksFiltersFromUrl(params);
      const cacheKey = buildScreenerMarketTabCacheKey(market, stocksSector, stocksIndustry);
      const url = buildScreenerMarketTabApiUrl(market, { stocksSector, stocksIndustry });

      if (!opts?.force && activePayload.market === market) {
        if (market !== "stocks") return;
        if (activePayload.market === "stocks") {
          const p = activePayload;
          if (
            p.stocksSectorFilter === stocksSector &&
            (p.stocksIndustryFilter?.industry ?? null) === (stocksIndustry?.industry ?? null) &&
            (p.stocksIndustryFilter?.sector ?? null) === (stocksIndustry?.sector ?? null)
          ) {
            return;
          }
        }
      }

      if (!opts?.quiet) setTabLoading(true);
      try {
        const next = await fetchScreenerMarketTabPayload(market, url, cacheKey, {
          knownSegment:
            opts?.knownSegment ?? screenerMarketTabSegmentHint(market, activePayload),
        });
        setActivePayload(next);
        const segment =
          next.market === "stocks" ? next.companiesMarketCacheSegment : next.marketCacheSegment;
        if (segment) resetScreenerMarketTabCacheIfStale(segment);
      } catch {
        /* keep prior tab content */
      } finally {
        if (!opts?.quiet) setTabLoading(false);
      }
    },
    [activePayload, stocksFiltersFromUrl],
  );

  // Cold SSR deadline shell → skeleton. Undersized page-1 (e.g. stale 20-row cache after 50/page) → quiet refetch.
  useEffect(() => {
    const params = new URLSearchParams(searchParams.toString());
    if (isEmptyScreenerMarketTabPayload(payload)) {
      void ensureMarketTabPayload(payload.market, params, {
        force: true,
        knownSegment: screenerMarketTabSegmentHint(payload.market, payload),
      });
      return;
    }
    const stocksNeedsFullPage =
      payload.market === "stocks" &&
      payload.stocksTotalCount > 0 &&
      payload.stockRows.length < Math.min(SCREENER_COMPANIES_PAGE_SIZE, payload.stocksTotalCount);
    if (stocksNeedsFullPage) {
      void ensureMarketTabPayload(payload.market, params, {
        force: true,
        quiet: true,
        knownSegment: screenerMarketTabSegmentHint(payload.market, payload),
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional mount/bootstrap
  }, [payload]);

  const displayMarket = screenerMarketTabParamFromLabel(displayTab);
  const contentReady = displayMarket === activePayload.market && !tabLoading;

  const setMarketTab = useCallback(
    (next: MarketTab) => {
      if (next === displayTab) return;
      setDisplayTab(next);
      const params = new URLSearchParams(searchParams.toString());
      if (next === "Stocks") {
        params.delete(SCREENER_MARKET_QUERY);
      } else {
        params.set(SCREENER_MARKET_QUERY, screenerMarketTabParamFromLabel(next));
      }
      if (next !== "Stocks") {
        params.delete(SCREENER_SECTOR_QUERY);
        params.delete(SCREENER_INDUSTRY_QUERY);
        params.delete(SCREENER_INDUSTRY_SECTOR_QUERY);
        params.delete(SCREENER_STOCKS_SUB_TAB_QUERY);
      }
      const q = params.toString();
      const href = q ? `${pathname}?${q}` : pathname;
      window.history.replaceState(null, "", href);
      void ensureMarketTabPayload(screenerMarketTabParamFromLabel(next), params);
    },
    [displayTab, pathname, searchParams, ensureMarketTabPayload],
  );

  useRegisterMarketsTabHost(displayTab, setMarketTab, showTabs);

  useEffect(() => {
    const onPopState = () => {
      const params = new URLSearchParams(window.location.search);
      const tab = screenerMarketTabFromSearchParams(params);
      setDisplayTab(tab);
      void ensureMarketTabPayload(screenerMarketTabParamFromLabel(tab), params);
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [ensureMarketTabPayload]);

  const urlStocksSubTab = useMemo((): StocksSubTab => {
    if (activePayload.market !== "stocks") return "Companies";
    const parsed = parseStocksSubTabParam(searchParams.get(SCREENER_STOCKS_SUB_TAB_QUERY));
    if (parsed != null) return parsed;
    if (
      parseScreenerIndustryDrill(
        searchParams.get(SCREENER_INDUSTRY_QUERY),
        searchParams.get(SCREENER_INDUSTRY_SECTOR_QUERY),
      )
    ) {
      return "Industries";
    }
    if (parseScreenerSectorParam(searchParams.get(SCREENER_SECTOR_QUERY))) {
      return "Sectors";
    }
    return "Companies";
  }, [activePayload.market, searchParams]);
  const [displayStocksSubTab, setDisplayStocksSubTab] = useState<StocksSubTab>(urlStocksSubTab);
  const [, startStocksSubTabTransition] = useTransition();

  useEffect(() => {
    setDisplayStocksSubTab(urlStocksSubTab);
  }, [urlStocksSubTab]);

  const [companiesPage, setCompaniesPage] = useState(1);
  const [fetchedCompanyPages, setFetchedCompanyPages] = useState<Record<number, ScreenerTableRow[]>>({});
  const [companiesRemoteLoading, setCompaniesRemoteLoading] = useState(false);
  const [gainersLosers, setGainersLosers] = useState<{
    gainers: ScreenerTableRow[];
    losers: ScreenerTableRow[];
  } | null>(null);
  const [gainersLosersLoading, setGainersLosersLoading] = useState(false);
  const [sectorsRows, setSectorsRows] = useState<ScreenerSectorRow[] | null>(null);
  const [sectorsLoading, setSectorsLoading] = useState(false);
  const [industriesRows, setIndustriesRows] = useState<ScreenerIndustryRow[] | null>(null);
  const [industriesLoading, setIndustriesLoading] = useState(false);
  const [cryptoPage, setCryptoPage] = useState(1);
  const [fetchedCryptoPages, setFetchedCryptoPages] = useState<Record<number, CryptoTop10Row[]>>({});
  const [cryptoRemoteLoading, setCryptoRemoteLoading] = useState(false);
  const [cryptoTotalCountOverride, setCryptoTotalCountOverride] = useState<number | null>(null);

  const stockRows = activePayload.market === "stocks" ? activePayload.stockRows : [];
  const companiesMarketCacheSegment =
    activePayload.market === "stocks" ? activePayload.companiesMarketCacheSegment : "";
  const stocksTotalCount = activePayload.market === "stocks" ? activePayload.stocksTotalCount : 0;
  const cryptoRows = activePayload.market === "crypto" ? activePayload.cryptoRows : [];
  const cryptoTotalCount =
    activePayload.market === "crypto"
      ? (cryptoTotalCountOverride ?? activePayload.cryptoTotalCount)
      : 0;

  const stocksSectorFilter = useMemo((): ScreenerCanonicalSector | null => {
    if (activePayload.market !== "stocks") return null;
    return parseScreenerSectorParam(searchParams.get(SCREENER_SECTOR_QUERY));
  }, [activePayload.market, searchParams]);

  const stocksIndustryFilter = useMemo((): ScreenerIndustryDrill | null => {
    if (activePayload.market !== "stocks") return null;
    return parseScreenerIndustryDrill(
      searchParams.get(SCREENER_INDUSTRY_QUERY),
      searchParams.get(SCREENER_INDUSTRY_SECTOR_QUERY),
    );
  }, [activePayload.market, searchParams]);

  const clearCompaniesSectorFilter = useCallback(() => {
    const params = new URLSearchParams(searchParams.toString());
    params.delete(SCREENER_SECTOR_QUERY);
    const q = params.toString();
    router.replace(q ? `${pathname}?${q}` : pathname, { scroll: false });
  }, [pathname, router, searchParams]);

  const clearCompaniesIndustryFilter = useCallback(() => {
    const params = new URLSearchParams(searchParams.toString());
    params.delete(SCREENER_INDUSTRY_QUERY);
    params.delete(SCREENER_INDUSTRY_SECTOR_QUERY);
    const q = params.toString();
    router.replace(q ? `${pathname}?${q}` : pathname, { scroll: false });
  }, [pathname, router, searchParams]);

  const setStocksSubTabWithUrl = useCallback(
    (next: StocksSubTab) => {
      if (next === displayStocksSubTab) return;
      setDisplayStocksSubTab(next);
      startStocksSubTabTransition(() => {
        const params = new URLSearchParams(searchParams.toString());
        if (next === "Companies") {
          params.delete(SCREENER_STOCKS_SUB_TAB_QUERY);
          params.delete(SCREENER_INDUSTRY_QUERY);
          params.delete(SCREENER_INDUSTRY_SECTOR_QUERY);
        } else {
          params.set(SCREENER_STOCKS_SUB_TAB_QUERY, next);
          if (next === "Sectors") {
            params.delete(SCREENER_INDUSTRY_QUERY);
            params.delete(SCREENER_INDUSTRY_SECTOR_QUERY);
          }
          if (next === "Industries") {
            params.delete(SCREENER_SECTOR_QUERY);
          }
          if (next === "Gainers & Losers") {
            params.delete(SCREENER_SECTOR_QUERY);
            params.delete(SCREENER_INDUSTRY_QUERY);
            params.delete(SCREENER_INDUSTRY_SECTOR_QUERY);
          }
        }
        const q = params.toString();
        router.replace(q ? `${pathname}?${q}` : pathname, { scroll: false });
      });
    },
    [displayStocksSubTab, pathname, router, searchParams],
  );

  const companiesListKey = useMemo(
    () => buildScreenerCompaniesListKey(stocksSectorFilter, stocksIndustryFilter),
    [stocksSectorFilter, stocksIndustryFilter],
  );

  useEffect(() => {
    if (activePayload.market !== "stocks" || !companiesMarketCacheSegment) return;
    resetScreenerCompaniesPageCacheIfStale(companiesMarketCacheSegment, companiesListKey);
    resetScreenerStocksSubtabCacheIfStale(companiesMarketCacheSegment);
    if (stockRows.length) {
      writeScreenerCompaniesPageCache(
        companiesMarketCacheSegment,
        companiesListKey,
        1,
        SCREENER_COMPANIES_PAGE_SIZE,
        stockRows,
      );
    }
  }, [activePayload.market, companiesMarketCacheSegment, companiesListKey, stockRows]);

  useEffect(() => {
    if (activePayload.market !== "stocks") return;
    setCompaniesPage(1);
    setFetchedCompanyPages({});
  }, [activePayload.market, stocksSectorFilter, stocksIndustryFilter]);

  useEffect(() => {
    const id = requestAnimationFrame(() => {
      setCompaniesPage(1);
      setFetchedCompanyPages({});
      setGainersLosers(null);
      setSectorsRows(null);
      setIndustriesRows(null);
      setCryptoPage(1);
      setFetchedCryptoPages({});
      setCryptoTotalCountOverride(null);
    });
    return () => cancelAnimationFrame(id);
  }, [activePayload.market]);

  const companiesRowsForTable = useMemo(() => {
    if (activePayload.market !== "stocks") return [];
    if (companiesPage <= 1) return stockRows;
    return fetchedCompanyPages[companiesPage] ?? [];
  }, [activePayload.market, companiesPage, stockRows, fetchedCompanyPages]);

  const isSectorsDrill = urlStocksSubTab === "Sectors" && stocksSectorFilter != null;
  const isIndustriesDrill = urlStocksSubTab === "Industries" && stocksIndustryFilter != null;
  const isStocksDrill = isSectorsDrill || isIndustriesDrill;
  const companiesListPaginationActive =
    displayStocksSubTab === "Companies" || isSectorsDrill || isIndustriesDrill;

  const awaitingRemoteCompanies =
    activePayload.market === "stocks" &&
    companiesListPaginationActive &&
    companiesPage > 1 &&
    fetchedCompanyPages[companiesPage] === undefined;

  useEffect(() => {
    if (activePayload.market !== "stocks" || !companiesMarketCacheSegment) return;
    if (!companiesListPaginationActive) return;
    if (companiesPage <= 1) return;
    const cached = readScreenerCompaniesPageCache(
      companiesMarketCacheSegment,
      companiesListKey,
      companiesPage,
      SCREENER_COMPANIES_PAGE_SIZE,
    );
    if (cached) {
      setFetchedCompanyPages((m) =>
        m[companiesPage] !== undefined ? m : { ...m, [companiesPage]: cached },
      );
      return;
    }
    if (fetchedCompanyPages[companiesPage] !== undefined) return;

    let cancelled = false;
    const loadId = requestAnimationFrame(() => {
      if (!cancelled) setCompaniesRemoteLoading(true);
    });
    const sectorQs =
      stocksSectorFilter != null
        ? `&sector=${encodeURIComponent(stocksSectorFilter)}`
        : "";
    const industryQs =
      stocksIndustryFilter != null
        ? `&${SCREENER_INDUSTRY_SECTOR_QUERY}=${encodeURIComponent(stocksIndustryFilter.sector)}&${SCREENER_INDUSTRY_QUERY}=${encodeURIComponent(stocksIndustryFilter.industry)}`
        : "";
    const url = `/api/screener/companies?page=${companiesPage}&pageSize=${SCREENER_COMPANIES_PAGE_SIZE}${sectorQs}${industryQs}`;
    const cacheKey = buildScreenerCompaniesPageCacheKey(
      companiesMarketCacheSegment,
      companiesListKey,
      companiesPage,
      SCREENER_COMPANIES_PAGE_SIZE,
    );
    fetchScreenerCompaniesPageCached(
      cacheKey,
      companiesMarketCacheSegment,
      companiesListKey,
      companiesPage,
      SCREENER_COMPANIES_PAGE_SIZE,
      url,
    )
      .then((rows) => {
        if (cancelled) return;
        setFetchedCompanyPages((m) => ({ ...m, [companiesPage]: rows }));
      })
      .catch(() => {
        if (!cancelled) setFetchedCompanyPages((m) => ({ ...m, [companiesPage]: [] }));
      })
      .finally(() => {
        // Always clear — cancel must not leave the page-1→N skeleton stuck.
        setCompaniesRemoteLoading(false);
      });
    return () => {
      cancelled = true;
      cancelAnimationFrame(loadId);
    };
  }, [
    activePayload.market,
    companiesListPaginationActive,
    companiesPage,
    fetchedCompanyPages,
    stocksSectorFilter,
    stocksIndustryFilter,
    companiesMarketCacheSegment,
    companiesListKey,
  ]);

  useEffect(() => {
    if (activePayload.market !== "stocks" || !companiesMarketCacheSegment) return;
    if (displayStocksSubTab !== "Gainers & Losers") return;

    const cached = readScreenerGainersLosersCache(companiesMarketCacheSegment);
    if (cached) {
      setGainersLosers((prev) => prev ?? cached);
      return;
    }
    if (gainersLosers) return;

    let cancelled = false;
    const loadId = requestAnimationFrame(() => {
      if (!cancelled) setGainersLosersLoading(true);
    });
    const cacheKey = `${companiesMarketCacheSegment}|gainers-losers`;
    fetchScreenerGainersLosersCached(companiesMarketCacheSegment, cacheKey)
      .then((data) => {
        if (cancelled) return;
        setGainersLosers(data);
        mergeScreenerCompanyIdentities([...data.gainers, ...data.losers]);
      })
      .catch(() => {
        if (!cancelled) setGainersLosers({ gainers: [], losers: [] });
      })
      .finally(() => {
        setGainersLosersLoading(false);
      });
    return () => {
      cancelled = true;
      cancelAnimationFrame(loadId);
    };
  }, [activePayload.market, displayStocksSubTab, companiesMarketCacheSegment, gainersLosers]);

  useEffect(() => {
    if (activePayload.market !== "stocks" || !companiesMarketCacheSegment) return;
    if (displayStocksSubTab !== "Sectors" || stocksSectorFilter != null) return;

    const cached = readScreenerSectorsCache(companiesMarketCacheSegment);
    if (cached) {
      setSectorsRows((prev) => prev ?? cached);
      return;
    }
    if (sectorsRows) return;

    let cancelled = false;
    const loadId = requestAnimationFrame(() => {
      if (!cancelled) setSectorsLoading(true);
    });
    const cacheKey = `${companiesMarketCacheSegment}|sectors`;
    fetchScreenerSectorsCached(companiesMarketCacheSegment, cacheKey)
      .then((rows) => {
        if (cancelled) return;
        setSectorsRows(rows);
      })
      .catch(() => {
        if (!cancelled) setSectorsRows([]);
      })
      .finally(() => {
        setSectorsLoading(false);
      });
    return () => {
      cancelled = true;
      cancelAnimationFrame(loadId);
    };
  }, [activePayload.market, displayStocksSubTab, companiesMarketCacheSegment, stocksSectorFilter, sectorsRows]);

  useEffect(() => {
    if (activePayload.market !== "stocks" || !companiesMarketCacheSegment) return;
    if (displayStocksSubTab !== "Industries" || stocksIndustryFilter != null) return;

    const cached = readScreenerIndustriesCache(companiesMarketCacheSegment);
    if (cached) {
      setIndustriesRows((prev) => prev ?? cached);
      return;
    }
    if (industriesRows) return;

    let cancelled = false;
    const loadId = requestAnimationFrame(() => {
      if (!cancelled) setIndustriesLoading(true);
    });
    const cacheKey = `${companiesMarketCacheSegment}|industries`;
    fetchScreenerIndustriesCached(companiesMarketCacheSegment, cacheKey)
      .then((rows) => {
        if (cancelled) return;
        setIndustriesRows(rows);
      })
      .catch(() => {
        if (!cancelled) setIndustriesRows([]);
      })
      .finally(() => {
        setIndustriesLoading(false);
      });
    return () => {
      cancelled = true;
      cancelAnimationFrame(loadId);
    };
  }, [activePayload.market, displayStocksSubTab, companiesMarketCacheSegment, stocksIndustryFilter, industriesRows]);

  const cryptoRowsForTable = useMemo(() => {
    if (activePayload.market !== "crypto") return [];
    if (cryptoPage <= 1) return fetchedCryptoPages[1] ?? cryptoRows;
    return fetchedCryptoPages[cryptoPage] ?? [];
  }, [activePayload.market, cryptoPage, cryptoRows, fetchedCryptoPages]);

  const awaitingRemoteCrypto =
    activePayload.market === "crypto" &&
    cryptoPage > 1 &&
    fetchedCryptoPages[cryptoPage] === undefined;

  useEffect(() => {
    if (activePayload.market !== "crypto") return;
    // Always refresh page 1 from API — weekend/frozen SSR mem can stick with a stale universe.
    if (cryptoPage !== 1) return;

    let cancelled = false;
    const loadId = requestAnimationFrame(() => {
      if (!cancelled) setCryptoRemoteLoading(true);
    });
    fetch(`/api/screener/crypto-rows?page=1&pageSize=${SCREENER_CRYPTO_PAGE_SIZE}`, {
      credentials: "include",
    })
      .then((r) => r.json())
      .then((data: { rows?: CryptoTop10Row[]; total?: number }) => {
        if (cancelled) return;
        const rows = Array.isArray(data.rows) ? data.rows : [];
        if (rows.length > 0) {
          setFetchedCryptoPages((m) => ({ ...m, 1: rows }));
        }
        if (typeof data.total === "number" && Number.isFinite(data.total) && data.total > 0) {
          setCryptoTotalCountOverride(data.total);
        }
      })
      .finally(() => {
        if (!cancelled) setCryptoRemoteLoading(false);
      });
    return () => {
      cancelled = true;
      cancelAnimationFrame(loadId);
    };
  }, [activePayload.market, cryptoPage]);

  useEffect(() => {
    if (activePayload.market !== "crypto") return;
    if (cryptoPage <= 1) return;
    if (fetchedCryptoPages[cryptoPage] !== undefined) return;

    let cancelled = false;
    const loadId = requestAnimationFrame(() => {
      if (!cancelled) setCryptoRemoteLoading(true);
    });
    fetch(`/api/screener/crypto-rows?page=${cryptoPage}&pageSize=${SCREENER_CRYPTO_PAGE_SIZE}`, {
      credentials: "include",
    })
      .then((r) => r.json())
      .then((data: { rows?: CryptoTop10Row[] }) => {
        if (cancelled) return;
        setFetchedCryptoPages((m) => ({ ...m, [cryptoPage]: data.rows ?? [] }));
      })
      .finally(() => {
        if (!cancelled) setCryptoRemoteLoading(false);
      });
    return () => {
      cancelled = true;
      cancelAnimationFrame(loadId);
    };
  }, [activePayload.market, cryptoPage, fetchedCryptoPages]);

  const companiesRowsResolved = useMemo(() => {
    if (activePayload.market !== "stocks") return [];
    if (displayStocksSubTab === "Gainers & Losers") {
      if (!gainersLosers) return [];
      return [...gainersLosers.gainers, ...gainersLosers.losers];
    }
    return companiesRowsForTable;
  }, [activePayload.market, displayStocksSubTab, gainersLosers, companiesRowsForTable]);

  const companiesTickerKey = useMemo(
    () => companiesRowsResolved.map((r) => r.ticker.trim().toUpperCase()).join("\u001f"),
    [companiesRowsResolved],
  );

  useEffect(() => {
    if (activePayload.market !== "stocks" || !companiesRowsResolved.length) return;
    mergeScreenerCompanyIdentities(companiesRowsResolved);
  }, [activePayload.market, companiesTickerKey, companiesRowsResolved]);

  const companiesLoadingActive = awaitingRemoteCompanies || companiesRemoteLoading;
  const cryptoLoadingActive = awaitingRemoteCrypto || cryptoRemoteLoading;

  const useMobileStocksSubTabCard = !isStocksDrill;

  return (
    <div className="min-w-0 w-full max-w-full">
      {showTabs ? (
        <MarketTabs
          active={displayTab}
          onChange={setMarketTab}
          trailing={
            <UsMarketsSessionLabel
              className="hidden md:inline-flex"
              market={displayTab === "Crypto" ? "crypto" : "us-equity"}
            />
          }
        />
      ) : null}

      {!contentReady ? (
        <ScreenerMarketTabSkeleton tab={displayTab} />
      ) : displayTab === "Stocks" && activePayload.market === "stocks" ? (
        <>
          <UsMarketsSessionLabel className="mb-4 flex md:hidden" />
          <IndexCards
            initialCards={activePayload.indexCards}
            marketCacheSegment={activePayload.companiesMarketCacheSegment}
          />
          {!isStocksDrill ? <TopRatedStocksStrip /> : null}
          {!isStocksDrill ? (
            <div className="mb-5 min-w-0 w-full max-w-full max-md:mb-4">
              <ScreenerTabs active={displayStocksSubTab} onChange={setStocksSubTabWithUrl} />
            </div>
          ) : null}
          {isStocksDrill ? (
            <div className="mb-5 flex min-w-0 items-center gap-2">
              <button
                type="button"
                onClick={isIndustriesDrill ? clearCompaniesIndustryFilter : clearCompaniesSectorFilter}
                title={isIndustriesDrill ? "Back to all industries" : "Back to all sectors"}
                aria-label={isIndustriesDrill ? "Back to all industries" : "Back to all sectors"}
                className={topbarSquircleIconClass}
              >
                <ChevronLeft className="h-5 w-5 shrink-0" aria-hidden />
              </button>
              <h2
                className={cn(
                  STOCK_OVERVIEW_SECTION_HEADING_CLASS,
                  "min-w-0 truncate",
                )}
              >
                {isIndustriesDrill && stocksIndustryFilter
                  ? stocksIndustryFilter.industry
                  : stocksSectorFilter}
              </h2>
            </div>
          ) : null}
          <StocksTabBody
            stocksTotalCount={stocksTotalCount}
            companiesRows={companiesRowsResolved}
            companiesRemoteLoading={companiesLoadingActive}
            stocksSubTab={displayStocksSubTab}
            gainersLosers={gainersLosers}
            gainersLosersLoading={gainersLosersLoading}
            companiesPage={companiesPage}
            setCompaniesPage={setCompaniesPage}
            sectorsRows={sectorsRows}
            sectorsLoading={sectorsLoading}
            industriesRows={industriesRows}
            industriesLoading={industriesLoading}
            companiesSectorFilter={stocksSectorFilter}
            companiesIndustryFilter={stocksIndustryFilter}
            onClearCompaniesSector={clearCompaniesSectorFilter}
            useMobileStocksSubTabCard={useMobileStocksSubTabCard}
          />
        </>
      ) : displayTab === "Crypto" && activePayload.market === "crypto" ? (
        <CryptoTabBody
          cryptoTotalCount={cryptoTotalCount}
          cryptoPage={cryptoPage}
          setCryptoPage={setCryptoPage}
          cryptoRowsResolved={cryptoRowsForTable}
          cryptoMoverRows={activePayload.cryptoMoverRows ?? []}
          cryptoRemoteLoading={cryptoLoadingActive}
          fearGreed={activePayload.fearGreed}
        />
      ) : displayTab === "Indices" && activePayload.market === "indices" ? (
        <IndicesTabBody indicesRows={activePayload.indicesRows} />
      ) : displayTab === "ETF's" && activePayload.market === "etfs" ? (
        <EtfsTabBody etfsRows={activePayload.etfsRows} />
      ) : displayTab === "Currencies" && activePayload.market === "currencies" ? (
        <CurrenciesTabBody currenciesRows={activePayload.currenciesRows} />
      ) : null}
    </div>
  );
}
