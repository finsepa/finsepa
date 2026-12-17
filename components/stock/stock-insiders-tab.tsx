"use client";

import { format, parseISO, subMonths } from "date-fns";
import { UserRound } from "@/lib/icons";
import { Spinner } from "@/components/ui/spinner";
import { useCallback, useEffect, useMemo, useState } from "react";

import { MOBILE_PANEL_CARD_CLASS, STOCK_OVERVIEW_SECTION_HEADING_CLASS } from "@/components/design-system/card-surface-styles";
import type { HoldingsTradeMarker, HoldingsTradeTooltipItem } from "@/components/chart/PriceChart";
import { PriceChart } from "@/components/chart/PriceChart";
import { SegmentedControl } from "@/components/design-system";
import {
  SCREENER_TABLE_DATA_ROW_CLASS,
  SCREENER_TABLE_HEADER_STICKY_CLASS,
  SCREENER_TABLE_HEADER_STROKE_HOVER_CLASS,
  SCREENER_TABLE_ROUNDED_HEADER_CLASS,
  SCREENER_TABLE_ROW_HOVER_PAD_CLASS,
  SCREENER_TABLE_ROW_HOVER_SURFACE_CLASS,
  SCREENER_TABLE_STROKE_INSET_CLASS,
  ScreenerTableScroll,
  TABLE_END_ALIGNED_PAD_CLASS,
  TABLE_START_ALIGNED_PAD_CLASS,
} from "@/components/screener/screener-table-scroll";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { TABLE_PAGE_SIZE, TablePaginationBar, tablePageCount } from "@/components/ui/table-pagination";
import { SkeletonBox, TextSkeleton } from "@/components/markets/skeleton";
import type { InsiderTransactionKind, InsiderTransactionRow } from "@/lib/market/insider-transactions-types";
import {
  fetchStockInsiderTransactionsClient,
  peekStockInsiderTransactionsClient,
} from "@/lib/market/stock-insiders-tab-client";
import type { StockChartRange } from "@/lib/market/stock-chart-types";
import { cn } from "@/lib/utils";

/** Column layout aligned with screener tables: `gap-x-2`, fixed date + flexible rights.
 * Horizontal inset comes from {@link SCREENER_TABLE_ROW_HOVER_PAD_CLASS} (8px desktop).
 */
const INSIDER_GRID =
  "grid min-w-[900px] grid-cols-[148px_minmax(0,1.1fr)_minmax(0,1.1fr)_minmax(0,0.95fr)_minmax(0,1.05fr)_minmax(0,0.8fr)_minmax(0,0.9fr)] gap-x-2";

const INSIDERS_CHART_RANGES = ["1Y", "5Y"] as const satisfies readonly StockChartRange[];

function formatDisplayDate(ymd: string): string {
  try {
    return format(parseISO(ymd), "MMM d, yyyy");
  } catch {
    return ymd;
  }
}

function formatCompactUsd(n: number): string {
  const sign = n < 0 ? "-" : "";
  const v = Math.abs(n);
  if (v >= 1_000_000_000) return `${sign}$${(v / 1_000_000_000).toFixed(1)}B`;
  if (v >= 1_000_000) return `${sign}$${(v / 1_000_000).toFixed(1)}M`;
  if (v >= 1_000) return `${sign}$${Math.round(v / 1_000)}K`;
  return `${sign}$${v.toFixed(2)}`;
}

function formatCardUsd(n: number): string {
  if (!Number.isFinite(n) || n === 0) return "$0.00";
  return formatCompactUsd(n);
}

type PeriodAgg = { sellCount: number; buyCount: number; sellValue: number; buyValue: number };

function aggregateInsiderWindow(
  rows: readonly InsiderTransactionRow[],
  anchorYmd: string,
  lookbackMonths: number,
): PeriodAgg {
  let sellCount = 0;
  let buyCount = 0;
  let sellValue = 0;
  let buyValue = 0;
  const anchor = parseISO(`${anchorYmd}T12:00:00`);
  const fromStr = format(subMonths(anchor, lookbackMonths), "yyyy-MM-dd");
  const toStr = anchorYmd;

  for (const r of rows) {
    if (r.transactionDate < fromStr || r.transactionDate > toStr) continue;
    const v = r.value != null && Number.isFinite(r.value) ? Math.abs(r.value) : 0;
    if (r.kind === "purchase") {
      buyCount += 1;
      buyValue += v;
    } else if (r.kind === "sale" || r.kind === "planned_sale") {
      sellCount += 1;
      sellValue += v;
    }
  }
  return { sellCount, buyCount, sellValue, buyValue };
}

function InsiderPeriodCard({
  title,
  agg,
}: {
  title: string;
  agg: PeriodAgg;
}) {
  const total = agg.sellCount + agg.buyCount;
  const sellPct = total > 0 ? (agg.sellCount / total) * 100 : 0;
  const buyPct = total > 0 ? (agg.buyCount / total) * 100 : 0;

  return (
    <div className={cn(MOBILE_PANEL_CARD_CLASS, "p-4")}>
      <p className="mb-3 text-[13px] font-semibold leading-5 text-fg-muted">{title}</p>
      <div className="mb-4 flex h-2 w-full overflow-hidden rounded-full bg-surface-muted">
        {total === 0 ? (
          <div className="h-full w-full bg-stroke" />
        ) : (
          <>
            {sellPct > 0 ? (
              <div className="h-full shrink-0 bg-down" style={{ width: `${sellPct}%` }} title="Sells" />
            ) : null}
            {buyPct > 0 ? (
              <div className="h-full shrink-0 bg-up" style={{ width: `${buyPct}%` }} title="Buys" />
            ) : null}
          </>
        )}
      </div>
      <div className="mb-2 flex items-center justify-between text-[14px] font-medium leading-5 text-fg">
        <span>
          {agg.sellCount} {agg.sellCount === 1 ? "Sell" : "Sells"}
        </span>
        <span>
          {agg.buyCount} {agg.buyCount === 1 ? "Buy" : "Buys"}
        </span>
      </div>
      <div className="flex items-center justify-between text-[14px] font-normal leading-5 text-fg-muted">
        <span className="tabular-nums">{formatCardUsd(agg.sellValue)}</span>
        <span className="tabular-nums">{formatCardUsd(agg.buyValue)}</span>
      </div>
    </div>
  );
}

function InsiderSummaryCardsSkeleton() {
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
      {Array.from({ length: 3 }).map((_, i) => (
        <div key={i} className={cn(MOBILE_PANEL_CARD_CLASS, "p-4")}>
          <SkeletonBox className="mb-3 h-4 w-28 rounded" />
          <SkeletonBox className="mb-4 h-2 w-full rounded-full" />
          <div className="mb-2 flex justify-between">
            <SkeletonBox className="h-4 w-16 rounded" />
            <SkeletonBox className="h-4 w-14 rounded" />
          </div>
          <div className="flex justify-between">
            <SkeletonBox className="h-4 w-12 rounded" />
            <SkeletonBox className="h-4 w-12 rounded" />
          </div>
        </div>
      ))}
    </div>
  );
}

function sharesFmt(n: number): string {
  return new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 }).format(n);
}

function insiderKindLabel(kind: InsiderTransactionKind): string {
  if (kind === "purchase") return "Purchase";
  if (kind === "planned_sale") return "Planned sale";
  if (kind === "sale") return "Sale";
  return "Other";
}

function insiderMarkerSide(kind: InsiderTransactionKind): "buy" | "sell" | null {
  if (kind === "purchase") return "buy";
  if (kind === "sale" || kind === "planned_sale") return "sell";
  return null;
}

function TransactionBadge({ kind }: { kind: InsiderTransactionKind }) {
  if (kind === "purchase") {
    return (
      <span className="inline-flex rounded-lg bg-up-soft px-2 py-0.5 text-[12px] font-normal leading-4 text-up">
        Purchase
      </span>
    );
  }
  if (kind === "planned_sale") {
    return (
      <span className="inline-flex rounded-lg bg-down-soft px-2 py-0.5 text-[12px] font-normal leading-4 text-down">
        Planned sale
      </span>
    );
  }
  if (kind === "sale") {
    return (
      <span className="inline-flex rounded-lg bg-down-soft px-2 py-0.5 text-[12px] font-normal leading-4 text-down">
        Sale
      </span>
    );
  }
  return (
    <span className="inline-flex rounded-lg bg-surface-muted px-2 py-0.5 text-[12px] font-normal leading-4 text-fg-muted">
      Other
    </span>
  );
}

function InsidersTableSkeleton({ rows }: { rows: number }) {
  return (
    <ScreenerTableScroll mobileScroll>
      <div
        className={cn(
          SCREENER_TABLE_HEADER_STICKY_CLASS,
          SCREENER_TABLE_ROUNDED_HEADER_CLASS,
          SCREENER_TABLE_HEADER_STROKE_HOVER_CLASS,
          "md:border-b-0",
        )}
      >
        <div className={SCREENER_TABLE_ROW_HOVER_PAD_CLASS}>
          <div className={cn(INSIDER_GRID, "min-h-[44px] items-center py-0")}>
            <div className={cn("flex items-center justify-start gap-1", TABLE_START_ALIGNED_PAD_CLASS)}>
              <SkeletonBox className="h-3.5 w-10 rounded" />
            </div>
            {Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className="flex justify-end">
                <SkeletonBox className="h-3 w-16 rounded" />
              </div>
            ))}
          </div>
        </div>
        <div className={SCREENER_TABLE_STROKE_INSET_CLASS} aria-hidden />
      </div>
      {Array.from({ length: rows }).map((_, ri) => (
        <div key={ri} className={SCREENER_TABLE_DATA_ROW_CLASS}>
          <div className={SCREENER_TABLE_ROW_HOVER_PAD_CLASS}>
            <div
              className={cn(
                INSIDER_GRID,
                "h-[60px] max-h-[60px] items-center",
                SCREENER_TABLE_ROW_HOVER_SURFACE_CLASS,
              )}
            >
              <div className={cn("flex justify-start", TABLE_START_ALIGNED_PAD_CLASS)}>
                <TextSkeleton wClass="w-24" />
              </div>
              <div className="flex min-w-0 justify-end">
                <TextSkeleton wClass="w-[70%] max-w-[140px]" />
              </div>
              <div className="flex min-w-0 justify-end">
                <TextSkeleton wClass="w-[80%] max-w-[120px]" />
              </div>
              <div className="flex justify-end">
                <SkeletonBox className="h-5 w-16 rounded-lg" />
              </div>
              <div className="flex justify-end">
                <TextSkeleton wClass="w-20" />
              </div>
              <div className="flex justify-end">
                <TextSkeleton wClass="w-14" />
              </div>
              <div className="flex justify-end">
                <TextSkeleton wClass="w-12" />
              </div>
            </div>
          </div>
          {ri < rows - 1 ? <div className={SCREENER_TABLE_STROKE_INSET_CLASS} aria-hidden /> : null}
        </div>
      ))}
    </ScreenerTableScroll>
  );
}

function InsiderRow({
  row,
  showDivider,
}: {
  row: InsiderTransactionRow;
  showDivider: boolean;
}) {
  const isBuy = row.kind === "purchase";
  const isSellSide = row.kind === "sale" || row.kind === "planned_sale";
  const shareColor =
    row.shares == null ? "text-fg-muted" : isBuy ? "text-up" : isSellSide ? "text-down" : "text-fg";
  const pctColor = shareColor;

  const sharesText =
    row.shares != null && Number.isFinite(row.shares)
      ? `${row.shares < 0 ? "" : "+"}${sharesFmt(row.shares)}`
      : "-";
  const pctText =
    row.positionChangePct != null && Number.isFinite(row.positionChangePct)
      ? `${row.positionChangePct > 0 ? "+" : ""}${row.positionChangePct.toFixed(1)}%`
      : null;

  return (
    <div className={SCREENER_TABLE_DATA_ROW_CLASS}>
      <div className={SCREENER_TABLE_ROW_HOVER_PAD_CLASS}>
        <div
          className={cn(
            INSIDER_GRID,
            "h-[60px] max-h-[60px] items-center text-[14px] font-normal leading-5",
            SCREENER_TABLE_ROW_HOVER_SURFACE_CLASS,
          )}
        >
          <div className={cn("text-left font-medium tabular-nums text-fg", TABLE_START_ALIGNED_PAD_CLASS)}>
            {formatDisplayDate(row.transactionDate)}
          </div>
          <div className="min-w-0 truncate text-right text-fg" title={row.ownerName}>
            {row.ownerName}
          </div>
          <div className="min-w-0 truncate text-right text-fg" title={row.ownerTitle ?? undefined}>
            {row.ownerTitle?.trim() ? row.ownerTitle : "-"}
          </div>
          <div className="flex min-w-0 justify-end">
            <TransactionBadge kind={row.kind} />
          </div>
          <div className={`min-w-0 w-full text-right tabular-nums ${shareColor}`}>
            <span>{sharesText}</span>
            {pctText ? <span className={`ml-2 ${pctColor}`}>{pctText}</span> : null}
          </div>
          <div className="min-w-0 w-full text-right font-['Inter'] font-normal tabular-nums text-fg">
            {row.price != null && Number.isFinite(row.price) ? `$${row.price.toFixed(2)}` : "-"}
          </div>
          <div
            className={cn(
              "min-w-0 w-full text-right font-['Inter'] font-normal tabular-nums text-fg",
              TABLE_END_ALIGNED_PAD_CLASS,
            )}
          >
            {row.value != null && Number.isFinite(row.value) ? formatCompactUsd(row.value) : "-"}
          </div>
        </div>
      </div>
      {showDivider ? <div className={SCREENER_TABLE_STROKE_INSET_CLASS} aria-hidden /> : null}
    </div>
  );
}

export function StockInsidersTab({ ticker }: { ticker: string }) {
  const sym = ticker.trim().toUpperCase();
  const prefetched = peekStockInsiderTransactionsClient(sym);
  const [rows, setRows] = useState<InsiderTransactionRow[] | null>(() => prefetched?.rows ?? null);
  const [windowTo, setWindowTo] = useState<string | null>(() => prefetched?.windowTo ?? null);
  const [loading, setLoading] = useState(() => !prefetched);
  const [error, setError] = useState<string | null>(null);
  const [insidersChartRange, setInsidersChartRange] = useState<StockChartRange>("1Y");
  const [page, setPage] = useState(1);

  const load = useCallback(async () => {
    const warm = peekStockInsiderTransactionsClient(sym);
    if (warm) {
      setRows(warm.rows);
      setWindowTo(warm.windowTo ?? null);
      setLoading(false);
      setError(null);
      setPage(1);
    } else {
      setLoading(true);
      setError(null);
      setPage(1);
    }
    try {
      const payload = await fetchStockInsiderTransactionsClient(sym);
      if (!payload) {
        if (!warm) {
          setRows([]);
          setWindowTo(null);
          setError("Could not load insider transactions.");
        }
        return;
      }
      setRows(payload.rows);
      setWindowTo(payload.windowTo ?? null);
      setError(null);
    } catch {
      if (!warm) {
        setRows([]);
        setWindowTo(null);
        setError("Could not load insider transactions.");
      }
    } finally {
      setLoading(false);
    }
  }, [sym]);

  useEffect(() => {
    void load();
  }, [load]);

  const anchorYmd = windowTo ?? format(new Date(), "yyyy-MM-dd");
  const summary = useMemo(() => {
    const list = rows ?? [];
    return {
      m3: aggregateInsiderWindow(list, anchorYmd, 3),
      m6: aggregateInsiderWindow(list, anchorYmd, 6),
      m12: aggregateInsiderWindow(list, anchorYmd, 12),
    };
  }, [rows, anchorYmd]);

  const totalPages = tablePageCount(rows?.length ?? 0);
  const safePage = Math.min(Math.max(1, page), totalPages);
  const pagedRows = useMemo(() => {
    const list = rows ?? [];
    const start = (safePage - 1) * TABLE_PAGE_SIZE;
    return list.slice(start, start + TABLE_PAGE_SIZE);
  }, [rows, safePage]);

  useEffect(() => {
    if (page !== safePage) setPage(safePage);
  }, [page, safePage]);

  const insiderTradeMarkers = useMemo((): readonly HoldingsTradeMarker[] => {
    const list = rows ?? [];
    // Chart only needs one disc per day+side; tooltips still list every filing.
    const byDaySide = new Map<string, HoldingsTradeMarker>();
    for (const r of list) {
      const side = insiderMarkerSide(r.kind);
      if (!side) continue;
      const date = r.transactionDate;
      const key = `${date}|${side}`;
      if (!byDaySide.has(key)) byDaySide.set(key, { date, side });
    }
    return [...byDaySide.values()].sort((a, b) => a.date.localeCompare(b.date));
  }, [rows]);

  const insiderTradeTooltipItems = useMemo((): HoldingsTradeTooltipItem[] => {
    const list = rows ?? [];
    const byDate = new Map<string, string[]>();
    for (const r of list) {
      const sideLabel = r.kind === "purchase" ? "Buy" : "Sell";
      const kindLabel = insiderKindLabel(r.kind);
      const sharesPart =
        r.shares != null && Number.isFinite(r.shares)
          ? `${r.shares < 0 ? "" : r.kind === "purchase" && r.shares > 0 ? "+" : ""}${sharesFmt(r.shares)} sh`
          : null;
      const pricePart = r.price != null && Number.isFinite(r.price) ? `$${r.price.toFixed(2)}` : null;
      const valuePart = r.value != null && Number.isFinite(r.value) ? formatCompactUsd(r.value) : null;
      const detail =
        r.kind === "purchase"
          ? [r.ownerName, sharesPart, pricePart, valuePart].filter(Boolean).join(" · ")
          : [kindLabel, r.ownerName, sharesPart, pricePart, valuePart].filter(Boolean).join(" · ");
      const line = `${sideLabel} · ${detail}`;
      const lines = byDate.get(r.transactionDate) ?? [];
      lines.push(line);
      byDate.set(r.transactionDate, lines);
    }
    return [...byDate.entries()].map(([date, lines]) => ({ date, lines }));
  }, [rows]);

  return (
    <div className="space-y-5">
      <div className="space-y-5 [--fs-chart-plot-bg:var(--fs-panel)]">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className={STOCK_OVERVIEW_SECTION_HEADING_CLASS}>Insiders</h2>
          <SegmentedControl
            className="shrink-0"
            options={INSIDERS_CHART_RANGES.map((r) => ({ value: r, label: r }))}
            value={insidersChartRange}
            onChange={setInsidersChartRange}
            size="sm"
            aria-label="Insiders chart range"
          />
        </div>

        <div className="overflow-visible">
          <PriceChart
            kind="stock"
            symbol={sym}
            range={insidersChartRange}
            holdingsStyle
            tradeMarkers={insiderTradeMarkers}
            tradeTooltipItems={insiderTradeTooltipItems}
          />
        </div>
      </div>

      {loading ? (
        <InsiderSummaryCardsSkeleton />
      ) : error ? null : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <InsiderPeriodCard title="Last 3 Months" agg={summary.m3} />
          <InsiderPeriodCard title="Last 6 Months" agg={summary.m6} />
          <InsiderPeriodCard title="Last 12 Months" agg={summary.m12} />
        </div>
      )}

      <h2 className={STOCK_OVERVIEW_SECTION_HEADING_CLASS}>Latest transactions</h2>

      {loading ? (
        <div className="space-y-3">
          <InsidersTableSkeleton rows={8} />
          <div className="flex items-center justify-center gap-2 py-4 text-[14px] text-accent">
            <Spinner className="size-4 text-accent" />
            <span>Loading…</span>
          </div>
        </div>
      ) : error ? (
        <p className="py-8 text-center text-[14px] leading-6 text-down">{error}</p>
      ) : !rows?.length ? (
        <Empty variant="card" className="min-h-[min(40vh,360px)]">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <UserRound className="h-6 w-6" strokeWidth={1.75} aria-hidden />
            </EmptyMedia>
            <EmptyTitle>No insider transactions</EmptyTitle>
            <EmptyDescription>
              We don&apos;t have insider buy or sell filings for this symbol in our data feed yet.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="min-w-0 space-y-0">
          <ScreenerTableScroll mobileScroll>
            <div
              className={cn(
                SCREENER_TABLE_HEADER_STICKY_CLASS,
                SCREENER_TABLE_ROUNDED_HEADER_CLASS,
                SCREENER_TABLE_HEADER_STROKE_HOVER_CLASS,
                "md:border-b-0",
              )}
            >
              <div className={SCREENER_TABLE_ROW_HOVER_PAD_CLASS}>
                <div
                  className={cn(
                    INSIDER_GRID,
                    "min-h-[44px] items-center py-0 text-[14px] font-medium leading-5 text-fg-muted",
                  )}
                >
                  <div className={cn("text-left", TABLE_START_ALIGNED_PAD_CLASS)}>Date</div>
                  <div className="min-w-0 w-full text-right">Insider</div>
                  <div className="min-w-0 w-full text-right">Position</div>
                  <div className="min-w-0 w-full text-right">Transaction type</div>
                  <div className="min-w-0 w-full text-right">Number of shares</div>
                  <div className="min-w-0 w-full text-right">Price</div>
                  <div className={cn("min-w-0 w-full text-right", TABLE_END_ALIGNED_PAD_CLASS)}>Value</div>
                </div>
              </div>
              <div className={SCREENER_TABLE_STROKE_INSET_CLASS} aria-hidden />
            </div>
            {pagedRows.map((row, i) => (
              <InsiderRow
                key={`${row.transactionDate}-${row.ownerName}-${row.transactionCode}-${(safePage - 1) * TABLE_PAGE_SIZE + i}`}
                row={row}
                showDivider={i < pagedRows.length - 1}
              />
            ))}
          </ScreenerTableScroll>
          <TablePaginationBar
            page={safePage}
            totalItems={rows.length}
            onPageChange={setPage}
          />
        </div>
      )}
    </div>
  );
}
