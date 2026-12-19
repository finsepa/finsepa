"use client";

import {
  memo,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";

import { usePortfolioWorkspace } from "@/components/portfolio/portfolio-workspace-context";
import {
  PortfolioPendingMarksNote,
  usePortfolioPendingMarks,
} from "@/components/portfolio/portfolio-pending-marks";

import { MOBILE_ELEVATED_CARD_CLASS } from "@/components/design-system/card-surface-styles";
import { tooltipSurfaceClassName } from "@/components/design-system/tooltip-surface-styles";
import type { PortfolioHolding, PortfolioTransaction } from "@/components/portfolio/portfolio-types";
import { ChangeCaretIcon } from "@/components/screener/change-pct";
import {
  lifetimeEquityProfitPct,
  netCashUsd,
  normalizeUsdForDisplay,
  totalCostBasisInvested,
  totalNetWorth,
  unrealizedProfitUsd,
} from "@/lib/portfolio/overview-metrics";
import { inceptionTimeWeightedReturnPct } from "@/lib/portfolio/public-listing-metrics";
import { portfolioDividendIncome } from "@/lib/portfolio/portfolio-dividend-income";
import {
  cumulativeRealizedGainUsd,
  lifetimeEquityProfitUsd,
  tradeSymbolsFromHistory,
} from "@/lib/portfolio/realized-pnl-from-trades";
import type { StockPerformance } from "@/lib/market/stock-performance-types";
import { cn } from "@/lib/utils";
import { LiveDigitFlashText } from "@/components/chart/live-digit-flash-text";
import { cryptoRouteBase } from "@/lib/crypto/crypto-symbol-base";
import { findCryptoLiveQuote } from "@/lib/market/crypto-live-quotes-shared";
import { findEquityLiveQuote } from "@/lib/market/equity-live-quotes-shared";
import { getCryptoLiveQuotesSnapshot } from "@/lib/market/use-crypto-live-quotes";
import { getEquityLiveQuotesSnapshot } from "@/lib/market/use-equity-live-quotes";
import { isPortfolioCryptoSymbol } from "@/lib/portfolio/portfolio-crypto-symbol";
import {
  portfolioMarkFromPerformance,
  type PortfolioMark,
} from "@/lib/portfolio/portfolio-live-marks";

const SPY_BENCHMARK = "SPY";

const usd = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const pctFmt = new Intl.NumberFormat("en-US", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/** Body / “on cost” line (~14px). */
const OVERVIEW_PCT_CARET_SM = 14;
/** Primary `text-2xl` metric line. */
const OVERVIEW_PCT_CARET_LG = 18;

function PctWithCaret({
  value,
  className,
  caretSize = OVERVIEW_PCT_CARET_SM,
}: {
  value: number;
  className?: string;
  caretSize?: number;
}) {
  const positive = value >= 0;
  // Already text-up / text-down — no LiveDigitFlashText (that flash returns to --fs-fg).
  return (
    <span
      className={cn(
        "inline-flex items-baseline gap-0.5 tabular-nums",
        positive ? "text-up" : "text-down",
        className,
      )}
    >
      <ChangeCaretIcon
        direction={positive ? "up" : "down"}
        size={caretSize}
        className="self-center"
      />
      <span className="whitespace-nowrap">{`${pctFmt.format(Math.abs(value))}%`}</span>
    </span>
  );
}
/** Matches elevated card chrome; 16px inset (denser than 20px multichart panels). */
const OVERVIEW_METRIC_CARD_CLASS = cn(
  "flex flex-col items-start gap-1 overflow-hidden p-4",
  MOBILE_ELEVATED_CARD_CLASS,
);

function totalProfitTooltipPosition(trigger: HTMLElement) {
  const rect = trigger.getBoundingClientRect();
  const maxWidth = Math.min(window.innerWidth - 16, 280);
  const left = Math.min(Math.max(8, rect.left), window.innerWidth - maxWidth - 8);
  return { left, top: rect.bottom + 8, maxWidth };
}

function TradingProfitBreakdownTooltip({
  tooltipId,
  realizedLifetimeUsd,
  unrealizedLifetimeUsd,
  children,
}: {
  tooltipId: string;
  realizedLifetimeUsd: number;
  unrealizedLifetimeUsd: number;
  children: ReactNode;
}) {
  const triggerRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [pos, setPos] = useState({ left: 0, top: 0, maxWidth: 280 });

  useEffect(() => setMounted(true), []);

  const reposition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    setPos(totalProfitTooltipPosition(trigger));
  }, []);

  const show = useCallback(() => {
    reposition();
    setOpen(true);
  }, [reposition]);

  const hide = useCallback(() => setOpen(false), []);

  useEffect(() => {
    if (!open) return;
    reposition();
    window.addEventListener("scroll", reposition, true);
    window.addEventListener("resize", reposition);
    return () => {
      window.removeEventListener("scroll", reposition, true);
      window.removeEventListener("resize", reposition);
    };
  }, [open, reposition]);

  const tooltip =
    open && mounted ? (
      <div
        id={tooltipId}
        role="tooltip"
        className={cn(
          "pointer-events-none fixed z-[200] w-max min-w-[220px] px-3 py-2.5 text-left text-xs",
          tooltipSurfaceClassName,
        )}
        style={{ left: pos.left, top: pos.top, maxWidth: pos.maxWidth }}
      >
        <div className="mb-2 border-b border-surface-muted pb-2">
          <p className="text-[12px] font-semibold leading-4 text-fg">Trading P&amp;L</p>
          <p className="mt-1 text-[11px] font-medium leading-4 text-fg-muted">
            What you’ve made on buys and sells so far—closed trades plus what’s still open. The %
            is profit vs what you paid, not a timed return.
          </p>
        </div>
        <div className="flex items-baseline justify-between gap-4">
          <span className="shrink-0 text-fg-muted">Realized (sold)</span>
          <span
            className={cn(
              "tabular-nums font-semibold",
              normalizeUsdForDisplay(realizedLifetimeUsd) >= 0 ? "text-up" : "text-down",
            )}
          >
            {`${normalizeUsdForDisplay(realizedLifetimeUsd) >= 0 ? "+" : ""}${usd.format(normalizeUsdForDisplay(realizedLifetimeUsd))}`}
          </span>
        </div>
        <div className="mt-2 flex items-baseline justify-between gap-4">
          <span className="shrink-0 text-fg-muted">Unrealized (not sold yet)</span>
          <span
            className={cn(
              "tabular-nums font-semibold",
              normalizeUsdForDisplay(unrealizedLifetimeUsd) >= 0 ? "text-up" : "text-down",
            )}
          >
            {`${normalizeUsdForDisplay(unrealizedLifetimeUsd) >= 0 ? "+" : ""}${usd.format(normalizeUsdForDisplay(unrealizedLifetimeUsd))}`}
          </span>
        </div>
      </div>
    ) : null;

  return (
    <>
      <div
        ref={triggerRef}
        className="w-full outline-none"
        tabIndex={0}
        aria-describedby={open ? tooltipId : undefined}
        onMouseEnter={show}
        onMouseLeave={hide}
        onFocus={show}
        onBlur={(event) => {
          if (!triggerRef.current?.contains(event.relatedTarget as Node | null)) hide();
        }}
      >
        {children}
      </div>
      {mounted && tooltip ? createPortal(tooltip, document.body) : null}
    </>
  );
}

function PortfolioOverviewCardsInner({
  holdings,
  transactions,
  mobileToolbarActions,
}: {
  holdings: PortfolioHolding[];
  transactions: PortfolioTransaction[];
  mobileToolbarActions?: ReactNode;
}) {
  const cash = useMemo(() => netCashUsd(transactions), [transactions]);
  const netWorth = useMemo(() => totalNetWorth(holdings, cash), [holdings, cash]);
  const invested = useMemo(() => totalCostBasisInvested(holdings), [holdings]);
  const tradingProfitUsd = useMemo(
    () => lifetimeEquityProfitUsd(holdings, transactions),
    [holdings, transactions],
  );
  /** Simple return on historical equity cost — Trading profit %. */
  const tradingProfitPct = useMemo(() => {
    const pct = lifetimeEquityProfitPct(holdings, transactions);
    if (pct != null) return pct;
    if (tradingProfitUsd === 0) return 0;
    return null;
  }, [holdings, transactions, tradingProfitUsd]);
  const realizedLifetimeUsd = useMemo(
    () => cumulativeRealizedGainUsd(transactions),
    [transactions],
  );
  const unrealizedLifetimeUsd = useMemo(() => unrealizedProfitUsd(holdings), [holdings]);

  const hasTradeHistory = useMemo(
    () => tradeSymbolsFromHistory(transactions).length > 0,
    [transactions],
  );

  const { ingestPortfolioMarks, holdingsLiveMarked } = usePortfolioWorkspace();
  const pendingMarks = usePortfolioPendingMarks(holdings);

  /**
   * Fill / provisional marks understate (or distort) lifetime %. Hold last live metrics
   * across requotes; skeleton only before the first live mark pass (same idea as /home).
   */
  const marksReady = holdingsLiveMarked || holdings.length === 0;
  const lastLiveMetricsRef = useRef<{
    netWorth: number;
    invested: number;
    tradingProfitUsd: number;
    tradingProfitPct: number | null;
    realizedLifetimeUsd: number;
    unrealizedLifetimeUsd: number;
    timeWeightedReturnPct: number | null;
    aheadOfSpyPct: number | null;
  } | null>(null);

  /** False until overview-market finishes when any symbols need a quote. */
  const [overviewReady, setOverviewReady] = useState(false);
  const lastOverviewLoadKeyRef = useRef("");
  const lastOverviewLoadStateRef = useRef<"idle" | "inflight" | "done" | "error">("idle");
  const overviewLoadGenRef = useRef(0);
  /** Retained from overview-market payload (benchmark path). */
  const [, setPerfBySymbol] = useState<Record<string, StockPerformance | null>>({});
  const [, setSpyPerf] = useState<StockPerformance | null>(null);
  const [yieldBySymbol, setYieldBySymbol] = useState<Record<string, number | null>>({});
  const [benchmarkCompare, setBenchmarkCompare] = useState<{
    portfolioPct: number | null;
    benchmarkPct: number | null;
    aheadPct: number | null;
  } | null>(null);
  /** True while first benchmark-compare is in flight (no prior values to show). */
  const [benchmarkLoading, setBenchmarkLoading] = useState(true);
  const hasBenchmarkCompareRef = useRef(false);

  const symbolsKey = useMemo(() => {
    const fromHoldings = [...new Set(holdings.map((h) => h.symbol.toUpperCase()))];
    const syms = fromHoldings.length > 0 ? fromHoldings : tradeSymbolsFromHistory(transactions);
    return syms
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean)
      .sort()
      .join(",");
  }, [holdings, transactions]);

  const symbols = useMemo(() => (symbolsKey ? symbolsKey.split(",") : []), [symbolsKey]);

  const applyOverviewPerformanceMarks = useCallback(
    (performanceBySymbol: Record<string, StockPerformance | null>) => {
      const marks: Record<string, PortfolioMark> = {};
      const liveCrypto = getCryptoLiveQuotesSnapshot();
      const liveEquity = getEquityLiveQuotesSnapshot();
      for (const [sym, perf] of Object.entries(performanceBySymbol)) {
        const upper = sym.trim().toUpperCase();
        // Cached overview can be minutes old — never override a fresh live tip.
        if (isPortfolioCryptoSymbol(upper) && findCryptoLiveQuote(liveCrypto, cryptoRouteBase(upper))) {
          continue;
        }
        const equityTip = findEquityLiveQuote(liveEquity, upper);
        if (equityTip && !equityTip.stale) continue;
        const mark = portfolioMarkFromPerformance(upper, perf);
        if (mark) marks[upper] = mark;
      }
      if (Object.keys(marks).length) ingestPortfolioMarks(marks);
    },
    [ingestPortfolioMarks],
  );

  const loadMarket = useCallback(async () => {
    if (symbols.length === 0) {
      setPerfBySymbol({});
      setSpyPerf(null);
      setYieldBySymbol({});
      setOverviewReady(true);
      return;
    }

    const loadKey = symbols.join(",");
    if (loadKey === lastOverviewLoadKeyRef.current && lastOverviewLoadStateRef.current !== "error") {
      return;
    }
    lastOverviewLoadKeyRef.current = loadKey;

    const sessionKey = `finsepa.portfolio.overviewMarket.v2.${loadKey}`;
    const OVERVIEW_SESSION_TTL_MS = 5 * 60_000;
    try {
      const raw = sessionStorage.getItem(sessionKey);
      if (raw) {
        const parsed = JSON.parse(raw) as
          | {
              at: number;
              data: {
                spy: StockPerformance | null;
                performanceBySymbol: Record<string, StockPerformance | null>;
                yieldBySymbol: Record<string, number | null>;
              };
            }
          | null;
        if (parsed && typeof parsed.at === "number" && Date.now() - parsed.at < OVERVIEW_SESSION_TTL_MS) {
          const data = parsed.data;
          setSpyPerf(data.spy ?? null);
          setPerfBySymbol(data.performanceBySymbol ?? {});
          setYieldBySymbol(data.yieldBySymbol ?? {});
          applyOverviewPerformanceMarks(data.performanceBySymbol ?? {});
          lastOverviewLoadStateRef.current = "done";
          setOverviewReady(true);
          return;
        }
      }
    } catch {
      // ignore
    }

    const gen = ++overviewLoadGenRef.current;
    lastOverviewLoadStateRef.current = "inflight";
    setOverviewReady(false);
    try {
      const res = await fetch("/api/portfolio/overview-market", {
        method: "POST",
        credentials: "include",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          symbols,
          inceptionYmd: null,
          inceptionPriceTickers: [],
        }),
      });

      if (!res.ok) {
        throw new Error("overview-market failed");
      }

      if (gen !== overviewLoadGenRef.current) return;

      const data = (await res.json()) as {
        spy: StockPerformance | null;
        performanceBySymbol: Record<string, StockPerformance | null>;
        yieldBySymbol: Record<string, number | null>;
      };

      setSpyPerf(data.spy ?? null);
      setPerfBySymbol(data.performanceBySymbol ?? {});
      setYieldBySymbol(data.yieldBySymbol ?? {});
      applyOverviewPerformanceMarks(data.performanceBySymbol ?? {});

      lastOverviewLoadStateRef.current = "done";
      try {
        sessionStorage.setItem(sessionKey, JSON.stringify({ at: Date.now(), data }));
      } catch {
        // ignore
      }
    } catch {
      if (gen !== overviewLoadGenRef.current) return;
      lastOverviewLoadStateRef.current = "error";
    } finally {
      if (gen === overviewLoadGenRef.current) {
        setOverviewReady(true);
      }
    }
  }, [symbols, applyOverviewPerformanceMarks]);

  useEffect(() => {
    void loadMarket();
  }, [loadMarket]);

  /** Contribution-model Dietz vs Dietz (time-weighted return / Ahead of S&P). */
  useEffect(() => {
    if (transactions.length === 0) {
      setBenchmarkCompare(null);
      hasBenchmarkCompareRef.current = false;
      setBenchmarkLoading(false);
      return;
    }
    let cancelled = false;
    if (!hasBenchmarkCompareRef.current) setBenchmarkLoading(true);
    const run = async (attempt: number) => {
      try {
        const res = await fetch("/api/portfolio/benchmark-compare", {
          method: "POST",
          credentials: "include",
          cache: "no-store",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            transactions,
            benchmark: SPY_BENCHMARK,
          }),
        });
        if (cancelled) return;
        if (!res.ok) {
          if (attempt < 1) {
            await new Promise((r) => setTimeout(r, 400));
            if (!cancelled) void run(attempt + 1);
            return;
          }
          if (!cancelled) setBenchmarkLoading(false);
          return;
        }
        const data = (await res.json()) as {
          portfolioPct: number | null;
          benchmarkPct: number | null;
          aheadPct: number | null;
        };
        if (cancelled) return;
        if (data.benchmarkPct == null && data.portfolioPct == null && attempt < 1) {
          await new Promise((r) => setTimeout(r, 400));
          if (!cancelled) void run(attempt + 1);
          return;
        }
        setBenchmarkCompare({
          portfolioPct: data.portfolioPct,
          benchmarkPct: data.benchmarkPct,
          aheadPct: data.aheadPct,
        });
        hasBenchmarkCompareRef.current = true;
        setBenchmarkLoading(false);
      } catch {
        if (cancelled) return;
        if (attempt < 1) {
          await new Promise((r) => setTimeout(r, 400));
          if (!cancelled) void run(attempt + 1);
          return;
        }
        setBenchmarkLoading(false);
      }
    };
    void run(0);
    return () => {
      cancelled = true;
    };
  }, [transactions]);

  /**
   * Live Dietz from ledger + tip-marked NAV. Prefer this over the one-shot
   * benchmark-compare portfolioPct so Value ticks also move TWR / Ahead of S&P.
   * S&P return stays from the API (doesn’t change on equity tip polls).
   */
  const timeWeightedReturnPct = useMemo(() => {
    const live = inceptionTimeWeightedReturnPct(transactions, netWorth);
    if (live != null && Number.isFinite(live)) return live;
    const fromApi = benchmarkCompare?.portfolioPct;
    return fromApi != null && Number.isFinite(fromApi) ? fromApi : null;
  }, [transactions, netWorth, benchmarkCompare?.portfolioPct]);
  const aheadOfSpyPct = useMemo(() => {
    const bench = benchmarkCompare?.benchmarkPct;
    if (
      timeWeightedReturnPct != null &&
      Number.isFinite(timeWeightedReturnPct) &&
      bench != null &&
      Number.isFinite(bench)
    ) {
      return timeWeightedReturnPct - bench;
    }
    return benchmarkCompare?.aheadPct ?? null;
  }, [timeWeightedReturnPct, benchmarkCompare?.benchmarkPct, benchmarkCompare?.aheadPct]);

  if (marksReady) {
    lastLiveMetricsRef.current = {
      netWorth,
      invested,
      tradingProfitUsd,
      tradingProfitPct,
      realizedLifetimeUsd,
      unrealizedLifetimeUsd,
      timeWeightedReturnPct,
      aheadOfSpyPct,
    };
  }
  const sticky = lastLiveMetricsRef.current;
  const showMarksSkeleton = !marksReady && sticky == null;
  const displayNetWorth = marksReady ? netWorth : (sticky?.netWorth ?? netWorth);
  const displayInvested = marksReady ? invested : (sticky?.invested ?? invested);
  const displayTradingProfitUsd = marksReady
    ? tradingProfitUsd
    : (sticky?.tradingProfitUsd ?? tradingProfitUsd);
  const displayTradingProfitPct = marksReady
    ? tradingProfitPct
    : (sticky?.tradingProfitPct ?? tradingProfitPct);
  const displayRealizedLifetimeUsd = marksReady
    ? realizedLifetimeUsd
    : (sticky?.realizedLifetimeUsd ?? realizedLifetimeUsd);
  const displayUnrealizedLifetimeUsd = marksReady
    ? unrealizedLifetimeUsd
    : (sticky?.unrealizedLifetimeUsd ?? unrealizedLifetimeUsd);
  const displayTimeWeightedReturnPct = marksReady
    ? timeWeightedReturnPct
    : (sticky?.timeWeightedReturnPct ?? timeWeightedReturnPct);
  const displayAheadOfSpyPct = marksReady
    ? aheadOfSpyPct
    : (sticky?.aheadOfSpyPct ?? aheadOfSpyPct);

  const { annualUsd: dividendAnnualUsd, yieldPct: dividendWeightedYield } = useMemo(
    () => portfolioDividendIncome(holdings, yieldBySymbol),
    [holdings, yieldBySymbol],
  );

  const isEmptyOverview = holdings.length === 0;
  const showEmptyPortfolioMetrics = isEmptyOverview && !hasTradeHistory;
  const showDividendsSkeleton = symbols.length > 0 && !overviewReady;
  /** Only skeleton when we have neither API nor local Dietz yet (e.g. still hydrating txs). */
  const showTimeWeightedSkeleton =
    !showEmptyPortfolioMetrics &&
    (showMarksSkeleton ||
      (transactions.length > 0 &&
        benchmarkLoading &&
        displayTimeWeightedReturnPct == null &&
        displayAheadOfSpyPct == null));

  const totalProfitBreakdownId = useId();

  const mobileProfitUsdLabel = useMemo(() => {
    if (showEmptyPortfolioMetrics) return `+${usd.format(0)}`;
    if (!Number.isFinite(displayTradingProfitUsd)) return "—";
    return `${displayTradingProfitUsd >= 0 ? "+" : ""}${usd.format(displayTradingProfitUsd)}`;
  }, [showEmptyPortfolioMetrics, displayTradingProfitUsd]);

  const mobileDividendsRight = useMemo(() => {
    if (showEmptyPortfolioMetrics) return `${usd.format(0)} · ${pctFmt.format(0)}%`;
    if (showDividendsSkeleton) return null;
    const y = dividendWeightedYield;
    const a = dividendAnnualUsd;
    if (y == null || !Number.isFinite(y) || a == null || !Number.isFinite(a)) return "—";
    return `${usd.format(a)} · ${pctFmt.format(y)}%`;
  }, [showEmptyPortfolioMetrics, showDividendsSkeleton, dividendWeightedYield, dividendAnnualUsd]);

  return (
    <div className="w-full min-w-0 max-md:mb-2 sm:mb-5">
      <div className="sm:hidden">
        <div className="w-full min-w-0">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <p className="text-xs font-medium text-fg-muted">Value</p>
              {showMarksSkeleton && !showEmptyPortfolioMetrics ? (
                <>
                  <div className="mt-1 h-8 w-[min(100%,9rem)] animate-pulse rounded-md bg-skeleton" aria-hidden />
                  <div className="mt-1 h-4 w-28 animate-pulse rounded bg-skeleton" aria-hidden />
                </>
              ) : (
                <>
                  <p className="mt-1 text-2xl font-semibold tabular-nums tracking-tight text-fg">
                    <LiveDigitFlashText
                      value={normalizeUsdForDisplay(displayNetWorth)}
                      text={usd.format(normalizeUsdForDisplay(displayNetWorth))}
                      animate
                    />
                  </p>
                  <p
                    className={cn(
                      "mt-1 text-sm font-normal tabular-nums",
                      displayTradingProfitUsd >= 0 ? "text-up" : "text-down",
                    )}
                  >
                    {mobileProfitUsdLabel}
                    {showEmptyPortfolioMetrics ||
                    (displayTradingProfitPct != null && Number.isFinite(displayTradingProfitPct)) ? (
                      <>
                        {" "}
                        (
                        <PctWithCaret
                          value={showEmptyPortfolioMetrics ? 0 : (displayTradingProfitPct as number)}
                        />{" "}
                        <span className="text-fg-muted">on cost</span>)
                      </>
                    ) : null}
                  </p>
                  {showEmptyPortfolioMetrics ? null : (
                    <PortfolioPendingMarksNote pending={pendingMarks} className="mt-1" />
                  )}
                </>
              )}
            </div>
            {mobileToolbarActions ? (
              <div className="flex shrink-0 items-center gap-2">{mobileToolbarActions}</div>
            ) : null}
          </div>

          <div className="max-md:mt-2 sm:mt-4 space-y-0">
            <div className="flex items-center justify-between gap-4 max-md:py-2 sm:py-3">
              <span className="text-[14px] font-medium leading-5 text-fg-muted">Time-weighted return</span>
              {showEmptyPortfolioMetrics ? (
                <PctWithCaret value={0} className="text-[14px] font-medium leading-5" />
              ) : showTimeWeightedSkeleton ? (
                <div className="h-4 w-14 animate-pulse rounded bg-skeleton" aria-hidden />
              ) : displayTimeWeightedReturnPct == null ||
                !Number.isFinite(displayTimeWeightedReturnPct) ? (
                <span className="text-[14px] font-medium leading-5 tabular-nums text-fg">—</span>
              ) : (
                <PctWithCaret
                  value={displayTimeWeightedReturnPct}
                  className="text-[14px] font-medium leading-5"
                />
              )}
            </div>
            <div className="flex items-center justify-between gap-4 pb-0.5">
              <span className="text-[14px] font-medium leading-5 text-fg-muted">Dividends</span>
              {showDividendsSkeleton || mobileDividendsRight == null ? (
                <div className="h-4 w-28 animate-pulse rounded bg-skeleton" aria-hidden />
              ) : showEmptyPortfolioMetrics ? (
                <span className="text-[14px] font-medium leading-5 tabular-nums text-fg">
                  {mobileDividendsRight}
                </span>
              ) : dividendWeightedYield != null && dividendAnnualUsd != null ? (
                <span className="text-[14px] font-medium leading-5 tabular-nums text-fg">
                  <LiveDigitFlashText
                    value={dividendAnnualUsd}
                    text={usd.format(dividendAnnualUsd)}
                    animate
                  />
                  {" · "}
                  <LiveDigitFlashText
                    value={dividendWeightedYield}
                    text={`${pctFmt.format(dividendWeightedYield)}%`}
                    animate
                  />
                </span>
              ) : (
                <span className="text-[14px] font-medium leading-5 tabular-nums text-fg">
                  {mobileDividendsRight}
                </span>
              )}
            </div>
          </div>
        </div>
      </div>

      <div className="hidden grid-cols-2 gap-4 md:grid-cols-2 xl:grid-cols-4 [&>*]:min-w-0 sm:grid">
        <div className={OVERVIEW_METRIC_CARD_CLASS}>
          <p className="text-xs font-medium text-fg-muted">Value</p>
          {showMarksSkeleton && !showEmptyPortfolioMetrics ? (
            <>
              <div className="h-8 w-[min(100%,9rem)] max-w-full animate-pulse rounded-md bg-skeleton" aria-hidden />
              <div className="h-4 w-28 animate-pulse rounded bg-skeleton" aria-hidden />
            </>
          ) : (
            <>
              <p className="text-2xl font-semibold tabular-nums tracking-tight text-fg">
                <LiveDigitFlashText
                  value={normalizeUsdForDisplay(displayNetWorth)}
                  text={usd.format(normalizeUsdForDisplay(displayNetWorth))}
                  animate
                />
              </p>
              <p className="text-sm text-fg-muted">{usd.format(displayInvested)} invested</p>
              {showEmptyPortfolioMetrics ? null : <PortfolioPendingMarksNote pending={pendingMarks} />}
            </>
          )}
        </div>

        <div className={OVERVIEW_METRIC_CARD_CLASS}>
          <p className="text-xs font-medium text-fg-muted">Trading profit</p>
          {showEmptyPortfolioMetrics ? (
            <>
              <p className="text-2xl font-semibold tabular-nums tracking-tight text-up">
                +{usd.format(0)}
              </p>
              <p className="text-sm tabular-nums">
                <PctWithCaret value={0} /> <span className="text-fg-muted">on cost</span>
              </p>
            </>
          ) : showMarksSkeleton ? (
            <>
              <div className="h-8 w-[min(100%,7rem)] max-w-full animate-pulse rounded-md bg-skeleton" aria-hidden />
              <div className="h-4 w-28 animate-pulse rounded bg-skeleton" aria-hidden />
            </>
          ) : (
            <TradingProfitBreakdownTooltip
              tooltipId={totalProfitBreakdownId}
              realizedLifetimeUsd={displayRealizedLifetimeUsd}
              unrealizedLifetimeUsd={displayUnrealizedLifetimeUsd}
            >
              <p
                className={cn(
                  "cursor-help text-2xl font-semibold tabular-nums tracking-tight",
                  displayTradingProfitUsd >= 0 ? "text-up" : "text-down",
                )}
              >
                {`${displayTradingProfitUsd >= 0 ? "+" : ""}${usd.format(displayTradingProfitUsd)}`}
              </p>
              <p className="cursor-help text-sm tabular-nums">
                {displayTradingProfitPct != null ? (
                  <>
                    <PctWithCaret value={displayTradingProfitPct} />{" "}
                    <span className="text-fg-muted">on cost</span>
                  </>
                ) : (
                  "—"
                )}
              </p>
            </TradingProfitBreakdownTooltip>
          )}
        </div>

        <div className={OVERVIEW_METRIC_CARD_CLASS}>
          <p className="text-xs font-medium text-fg-muted">Time-weighted return</p>
          {showEmptyPortfolioMetrics ? (
            <>
              <p className="text-2xl font-semibold tabular-nums tracking-tight text-up">
                <PctWithCaret value={0} caretSize={OVERVIEW_PCT_CARET_LG} />
              </p>
              <p className="text-sm text-fg-muted">Compare to S&amp;P 500</p>
            </>
          ) : showTimeWeightedSkeleton ? (
            <>
              <div className="h-8 w-[min(100%,7rem)] max-w-full animate-pulse rounded-md bg-skeleton" aria-hidden />
              <div className="h-4 w-28 animate-pulse rounded bg-skeleton" aria-hidden />
            </>
          ) : (
            <>
              {displayTimeWeightedReturnPct != null ? (
                <p className="text-2xl font-semibold tabular-nums tracking-tight">
                  <PctWithCaret
                    value={displayTimeWeightedReturnPct}
                    caretSize={OVERVIEW_PCT_CARET_LG}
                  />
                </p>
              ) : (
                <p className="text-2xl font-semibold tabular-nums tracking-tight text-fg">—</p>
              )}
              <p className="text-sm text-fg-muted">
                {displayAheadOfSpyPct != null ? (
                  displayAheadOfSpyPct >= 0 ? (
                    <>Ahead of S&amp;P by {pctFmt.format(displayAheadOfSpyPct)}%</>
                  ) : (
                    <>Behind S&amp;P by {pctFmt.format(Math.abs(displayAheadOfSpyPct))}%</>
                  )
                ) : (
                  "—"
                )}
              </p>
            </>
          )}
        </div>

        <div className={OVERVIEW_METRIC_CARD_CLASS}>
          <p className="text-xs font-medium text-fg-muted">Dividends</p>
          {showEmptyPortfolioMetrics ? (
            <>
              <p className="text-2xl font-semibold tabular-nums tracking-tight text-fg">
                {pctFmt.format(0)}%
              </p>
              <p className="text-sm text-fg-muted">{usd.format(0)} annually</p>
            </>
          ) : showDividendsSkeleton ? (
            <>
              <div className="h-8 w-[min(100%,7rem)] max-w-full animate-pulse rounded-md bg-skeleton" aria-hidden />
              <div className="h-4 w-28 animate-pulse rounded bg-skeleton" aria-hidden />
            </>
          ) : (
            <>
              <p className="text-2xl font-semibold tabular-nums tracking-tight text-fg">
                {dividendWeightedYield != null ? (
                  <LiveDigitFlashText
                    value={dividendWeightedYield}
                    text={`${pctFmt.format(dividendWeightedYield)}%`}
                    animate
                  />
                ) : (
                  "—"
                )}
              </p>
              <p className="text-sm text-fg-muted">
                {dividendAnnualUsd != null ? (
                  <>
                    <LiveDigitFlashText
                      value={dividendAnnualUsd}
                      text={usd.format(dividendAnnualUsd)}
                      animate
                    />{" "}
                    annually
                  </>
                ) : (
                  "No dividend data"
                )}
              </p>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export const PortfolioOverviewCards = memo(PortfolioOverviewCardsInner);
