"use client";

import { memo, useRef, type UIEvent } from "react";
import type { ScreenerTableRow } from "@/lib/screener/screener-static";
import type { WatchlistCollection } from "@/lib/watchlist/collections";
import { WatchlistStarToggle } from "@/components/watchlist/watchlist-star-button";
import { IntentPrefetchLink } from "@/components/layout/intent-prefetch-link";
import { ChangePct, formatSignedChangePct, ChangeCaretIcon } from "@/components/screener/change-pct";
import { LiveDigitFlashText } from "@/components/chart/live-digit-flash-text";
import { PreMarketEarningsIcon } from "@/components/stock/pre-market-earnings-icon";
import { PostMarketEarningsIcon } from "@/components/stock/post-market-earnings-icon";
import { formatPercentNumberGrouped2dp, formatUsdPrice } from "@/lib/market/key-stats-basic-format";
import { CompanyLogo } from "./company-logo";
import { TABLE_END_ALIGNED_PAD_CLASS } from "@/components/screener/screener-table-pad";
import {
  SCREENER_TABLE_HEADER_STICKY_CLASS,
  SCREENER_TABLE_OUTER_BORDER_CLASS,
  SCREENER_TABLE_MOBILE_SURFACE_CLASS,
  SCREENER_TABLE_ROUNDED_HEADER_CLASS,
  SCREENER_TABLE_DATA_ROW_CLASS,
  SCREENER_TABLE_HEADER_STROKE_HOVER_CLASS,
  SCREENER_TABLE_ROW_HOVER_PAD_CLASS,
  SCREENER_TABLE_ROW_HOVER_SURFACE_CLASS,
  SCREENER_TABLE_STROKE_INSET_CLASS,
  ScreenerTableScroll,
} from "@/components/screener/screener-table-scroll";
import { useWatchlist } from "@/lib/watchlist/use-watchlist-client";
import { cn } from "@/lib/utils";

/** Keep header/body columns aligned when the table is wider than the viewport. */
function useSyncedHorizontalScroll() {
  const headerRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const lock = useRef(false);

  const onHeaderScroll = (e: UIEvent<HTMLDivElement>) => {
    if (lock.current) return;
    lock.current = true;
    const left = e.currentTarget.scrollLeft;
    const peer = bodyRef.current;
    if (peer && peer.scrollLeft !== left) peer.scrollLeft = left;
    lock.current = false;
  };

  const onBodyScroll = (e: UIEvent<HTMLDivElement>) => {
    if (lock.current) return;
    lock.current = true;
    const left = e.currentTarget.scrollLeft;
    const peer = headerRef.current;
    if (peer && peer.scrollLeft !== left) peer.scrollLeft = left;
    lock.current = false;
  };

  return { headerRef, bodyRef, onHeaderScroll, onBodyScroll };
}

const screenerTableWideHorizontalScrollClass =
  "overflow-x-auto overscroll-x-contain [-webkit-overflow-scrolling:touch]";
const screenerTableWideHeaderScrollClass =
  "overflow-x-auto overscroll-x-contain [-webkit-overflow-scrolling:touch] [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden";

function ChangeCell({ value }: { value: number | null }) {
  return <ChangePct value={value} />;
}

/** Pre/AH % only — e.g. `+4.21%` / `-1.05%` (no price). */
function formatExtChangePct(value: number): string {
  const sign = value > 0 ? "+" : value < 0 ? "-" : "";
  return `${sign}${formatPercentNumberGrouped2dp(Math.abs(value))}%`;
}

function ExtHoursPctLine({
  session,
  pct,
}: {
  session: "pre" | "post";
  pct: number;
}) {
  const flat = Math.abs(pct) < 0.00005;
  const positive = pct > 0;
  return (
    <div
      className={cn(
        "mt-0.5 inline-flex min-w-0 w-full items-center justify-end gap-1 text-[12px] font-medium leading-4 tabular-nums",
        flat ? "text-fg-muted" : positive ? "text-up" : "text-down",
      )}
    >
      {session === "pre" ? (
        <PreMarketEarningsIcon size={12} />
      ) : (
        <PostMarketEarningsIcon size={12} />
      )}
      <span className="min-w-0 truncate">{flat ? "0.00%" : formatExtChangePct(pct)}</span>
    </div>
  );
}

function PriceAndChangeCell({
  price,
  change1D,
  extSession,
  extChangePct,
  resetKey,
}: {
  price: number | null;
  change1D: number | null;
  extSession?: "pre" | "post" | null;
  extChangePct?: number | null;
  resetKey: string;
}) {
  const hasPrice = price != null && Number.isFinite(price);
  const hasExt =
    (extSession === "pre" || extSession === "post") &&
    extChangePct != null &&
    Number.isFinite(extChangePct);
  const hasChange = change1D != null && Number.isFinite(change1D);
  const positive = (change1D ?? 0) >= 0;
  const dayPctLine = (
    <div
      className={cn(
        "mt-0.5 inline-flex min-w-0 w-full items-center justify-end gap-1 text-[12px] font-medium leading-4 tabular-nums",
        !hasChange ? "text-fg-muted" : positive ? "text-up" : "text-down",
      )}
    >
      {hasChange ? (
        <>
          <ChangeCaretIcon direction={positive ? "up" : "down"} />
          <span className="min-w-0 truncate">{formatSignedChangePct(change1D!)}</span>
        </>
      ) : (
        "-"
      )}
    </div>
  );
  return (
    <div className={cn("min-w-0 w-full text-right", TABLE_END_ALIGNED_PAD_CLASS)}>
      <div className="min-w-0 w-full font-['Inter'] text-[14px] font-semibold leading-5 tabular-nums text-fg">
        {hasPrice ? (
          <LiveDigitFlashText
            value={price}
            text={formatUsdPrice(price!)}
            resetKey={resetKey}
            animate
          />
        ) : (
          "-"
        )}
      </div>
      {/* Mobile: keep last-close 1D %; EH sun/moon is an extra line when present. */}
      {hasExt ? (
        <>
          {dayPctLine}
          <ExtHoursPctLine session={extSession!} pct={extChangePct!} />
        </>
      ) : (
        dayPctLine
      )}
    </div>
  );
}

function DesktopPriceCell({
  price,
  extSession,
  extChangePct,
  resetKey,
  className,
}: {
  price: number | null;
  extSession?: "pre" | "post" | null;
  extChangePct?: number | null;
  resetKey: string;
  className: string;
}) {
  const hasPrice = price != null && Number.isFinite(price);
  const hasExt =
    (extSession === "pre" || extSession === "post") &&
    extChangePct != null &&
    Number.isFinite(extChangePct);
  // Template string (not `cn`/`twMerge`): `font-['Inter']` + `font-normal` get collapsed by
  // tailwind-merge and caused a server/client className hydration mismatch → laggy remount.
  return (
    <div
      className={`${className} font-['Inter'] text-[14px] font-normal leading-5 tabular-nums text-fg`}
    >
      {hasPrice ? (
        <LiveDigitFlashText
          value={price!}
          text={formatUsdPrice(price!)}
          resetKey={resetKey}
          animate
        />
      ) : (
        "-"
      )}
      {hasExt ? <ExtHoursPctLine session={extSession!} pct={extChangePct!} /> : null}
    </div>
  );
}

/**
 * Static Tailwind strings only (no matchMedia / no conditional inline styles on hydrate).
 * Star sits outside this grid. Mobile = 3 cols; `sm+` = rank + company + 6 metrics.
 * Extra key-stat columns use a pre-baked `sm:grid-cols` class from {@link rowLinkGridClass}.
 */
const ROW_LINK_GRID_MOBILE =
  "grid w-full min-w-0 flex-1 grid-cols-[22px_minmax(0,1fr)_minmax(4.5rem,5.5rem)] gap-x-1.5 max-md:gap-x-1.5 sm:gap-x-2";

/** Pre-baked desktop track lists so Tailwind JIT always sees full class strings. */
const DESKTOP_SM_GRID_BY_KEY_STAT_COUNT = [
  "sm:grid-cols-[48px_2fr_1fr_1fr_1fr_1fr_1fr_1fr]",
  "sm:grid-cols-[48px_2fr_1fr_1fr_1fr_1fr_1fr_1fr_96px]",
  "sm:grid-cols-[48px_2fr_1fr_1fr_1fr_1fr_1fr_1fr_96px_96px]",
  "sm:grid-cols-[48px_2fr_1fr_1fr_1fr_1fr_1fr_1fr_96px_96px_96px]",
  "sm:grid-cols-[48px_2fr_1fr_1fr_1fr_1fr_1fr_1fr_96px_96px_96px_96px]",
  "sm:grid-cols-[48px_2fr_1fr_1fr_1fr_1fr_1fr_1fr_96px_96px_96px_96px_96px]",
  "sm:grid-cols-[48px_2fr_1fr_1fr_1fr_1fr_1fr_1fr_96px_96px_96px_96px_96px_96px]",
  "sm:grid-cols-[48px_2fr_1fr_1fr_1fr_1fr_1fr_1fr_96px_96px_96px_96px_96px_96px_96px]",
  "sm:grid-cols-[48px_2fr_1fr_1fr_1fr_1fr_1fr_1fr_96px_96px_96px_96px_96px_96px_96px_96px]",
] as const;

function rowLinkGridClass(keyStatCount: number): string {
  const capped = Math.max(0, Math.min(keyStatCount, DESKTOP_SM_GRID_BY_KEY_STAT_COUNT.length - 1));
  return cn(ROW_LINK_GRID_MOBILE, DESKTOP_SM_GRID_BY_KEY_STAT_COUNT[capped]);
}

/** Base desktop width before custom key-stat columns (rank + company + 6 core metrics). */
const SCREENER_TABLE_DESKTOP_BASE_MIN_WIDTH_PX = 688;
const SCREENER_TABLE_KEY_STAT_COL_MIN_WIDTH_PX = 96;

export function screenerTableMinWidthPx(keyStatCount: number): number | undefined {
  if (keyStatCount <= 0) return undefined;
  return SCREENER_TABLE_DESKTOP_BASE_MIN_WIDTH_PX + keyStatCount * SCREENER_TABLE_KEY_STAT_COL_MIN_WIDTH_PX;
}

const mobileRankCellClass = "max-md:-ml-0.5 text-center text-[14px] font-semibold leading-5 tabular-nums text-fg-muted";

const desktopNumericCellFluidClass = cn(
  "hidden min-w-0 w-full text-right sm:block",
  TABLE_END_ALIGNED_PAD_CLASS,
);
const desktopNumericCellFixedClass = cn(
  "hidden w-full min-w-[4.5rem] max-w-[8rem] shrink-0 text-right sm:block",
  TABLE_END_ALIGNED_PAD_CLASS,
);
const desktopKeyStatCellClass = cn(
  "hidden w-full min-w-[5.5rem] max-w-[8rem] shrink-0 truncate text-right sm:block",
  TABLE_END_ALIGNED_PAD_CLASS,
);

function screenerDesktopNumericCellClass(fluid: boolean): string {
  return fluid ? desktopNumericCellFluidClass : desktopNumericCellFixedClass;
}

export type ScreenerTableKeyStatColumn = {
  header: string;
  valuesByTicker: Record<string, string>;
  loading: boolean;
};

type RowProps = {
  item: ScreenerTableRow;
  rank: number;
  watched: Set<string>;
  watchlists: WatchlistCollection[];
  activeWatchlistId: string;
  loaded: boolean;
  storageHydrated: boolean;
  toggleTicker: (ticker: string, watchlistId?: string) => void;
  keyStatColumns: ScreenerTableKeyStatColumn[];
  gridClassName: string;
  desktopNumericCellClass: string;
  /** Desktop inset rule under the row (omit on the last row). */
  showDivider?: boolean;
};

const ScreenerDataRow = memo(function ScreenerDataRow({
  item,
  rank,
  watched,
  watchlists,
  activeWatchlistId,
  loaded,
  storageHydrated,
  toggleTicker,
  keyStatColumns,
  gridClassName,
  desktopNumericCellClass,
  showDivider = true,
}: RowProps) {
  const tickerKey = item.ticker.trim().toUpperCase();
  const keyStatDisplays = keyStatColumns.map((col) =>
    col.loading ? "…" : (col.valuesByTicker[tickerKey] ?? col.valuesByTicker[item.ticker] ?? "—"),
  );

  return (
    <div className={SCREENER_TABLE_DATA_ROW_CLASS}>
      <div className={SCREENER_TABLE_ROW_HOVER_PAD_CLASS}>
        <div
          className={cn(
            "flex min-h-[60px] min-w-0 w-full items-center gap-x-1.5 max-md:gap-x-1.5 sm:gap-x-2",
            SCREENER_TABLE_ROW_HOVER_SURFACE_CLASS,
          )}
        >
        <WatchlistStarToggle
          className="hidden w-6 shrink-0 items-center justify-center px-1 sm:flex sm:w-10 sm:px-3"
          storageKey={item.ticker}
          label={item.ticker}
          watched={watched}
          loaded={loaded}
          storageHydrated={storageHydrated}
          toggleTicker={toggleTicker}
          watchlists={watchlists}
          activeWatchlistId={activeWatchlistId}
        />

        <IntentPrefetchLink
          href={`/stock/${encodeURIComponent(item.ticker)}`}
          prefetch={false}
          pendingAsset={{
            kind: "stock",
            symbol: item.ticker,
            name: item.name,
            price: item.price,
            changePct: item.change1D,
            logoUrl: item.logoUrl,
            screenerRank: rank,
            exchange: item.exchange ?? null,
            // Companies screener is US listings; flag is safe even before exchange is known.
            countryIso: "US",
          }}
          className={cn(
            gridClassName,
            "min-h-[56px] cursor-pointer items-center justify-items-stretch no-underline text-fg visited:text-fg sm:min-h-[60px]",
          )}
          aria-label={`Open ${item.name} (${item.ticker})`}
        >
          <div className={mobileRankCellClass}>{rank}</div>

          <div className="flex min-w-0 items-center justify-start gap-[12px] pr-0 text-left sm:pr-4">
            <CompanyLogo name={item.name} logoUrl={item.logoUrl} symbol={item.ticker} />
            <div className="min-w-0">
              <div className="truncate text-[14px] font-semibold leading-5 text-fg underline-offset-2 decoration-fg-muted group-hover/row:underline">
                {item.ticker}
              </div>
              <div className="truncate text-[12px] font-normal leading-4 text-fg-muted">
                <span>{item.name}</span>
                <span className="sm:hidden">
                  {typeof item.marketCap === "string" && item.marketCap.trim() && item.marketCap.trim() !== "-" ?
                    ` · ${item.marketCap.trim()}`
                  : ""}
                </span>
              </div>
            </div>
          </div>

          <div className="block sm:hidden">
            <PriceAndChangeCell
              price={item.price}
              change1D={item.change1D}
              extSession={item.extSession}
              extChangePct={item.extChangePct}
              resetKey={tickerKey}
            />
          </div>
          <DesktopPriceCell
            price={item.price}
            extSession={item.extSession}
            extChangePct={item.extChangePct}
            resetKey={tickerKey}
            className={desktopNumericCellClass}
          />

          <div className={desktopNumericCellClass}>
            <ChangeCell value={item.change1D} />
          </div>
          <div className={desktopNumericCellClass}>
            <ChangeCell value={item.change1M} />
          </div>
          <div className={desktopNumericCellClass}>
            <ChangeCell value={item.changeYTD} />
          </div>

          <div
            className={`${desktopNumericCellClass} font-['Inter'] text-[14px] font-normal leading-5 tabular-nums text-fg`}
          >
            {item.marketCap}
          </div>

          <div
            className={`${desktopNumericCellClass} font-['Inter'] text-[14px] font-normal leading-5 tabular-nums text-fg`}
          >
            {item.pe}
          </div>

          {keyStatColumns.map((col, i) => (
            <div
              key={col.header}
              className={`${desktopKeyStatCellClass} font-['Inter'] text-[14px] font-normal leading-5 tabular-nums ${
                col.loading ? "text-fg-muted" : "text-fg"
              }`}
              title={keyStatDisplays[i]}
            >
              {keyStatDisplays[i]}
            </div>
          ))}
        </IntentPrefetchLink>
        </div>
      </div>
      {showDivider ? <div className={SCREENER_TABLE_STROKE_INSET_CLASS} aria-hidden /> : null}
    </div>
  );
});

export function ScreenerTable({
  rows,
  rankOffset = 0,
  keyStatColumns = [],
  hideMobileHeader = false,
  embeddedInMobileCard = false,
}: {
  rows: ScreenerTableRow[];
  rankOffset?: number;
  keyStatColumns?: ScreenerTableKeyStatColumn[];
  /** Hides # / Company / Price header row below `md`. */
  hideMobileHeader?: boolean;
  /** Renders without mobile card chrome when inside {@link ScreenerStocksSubTabMobileCard}. */
  embeddedInMobileCard?: boolean;
}) {
  const { watchedUnion, loaded, storageHydrated, toggleTicker, watchlists, activeWatchlistId } =
    useWatchlist();
  const keyStatCount = keyStatColumns.length;
  const useFluidDesktopColumns = keyStatCount === 0;
  const gridClassName = rowLinkGridClass(keyStatCount);
  const tableMinWidthPx = screenerTableMinWidthPx(keyStatCount);
  const desktopNumericCellClass = screenerDesktopNumericCellClass(useFluidDesktopColumns);
  const { headerRef, bodyRef, onHeaderScroll, onBodyScroll } = useSyncedHorizontalScroll();

  const headerRow = (
    <div className={SCREENER_TABLE_ROW_HOVER_PAD_CLASS}>
      <div
        className={`flex min-h-[44px] min-w-0 w-full items-center gap-x-1.5 py-0 text-[14px] font-medium leading-5 text-fg-muted max-md:gap-x-1.5 sm:gap-x-2`}
      >
        <div className="hidden w-6 shrink-0 sm:block sm:w-10" aria-hidden />
        <div
          className={cn(
            gridClassName,
            "min-h-[44px] items-center text-[14px] font-medium leading-5 text-fg-muted",
          )}
        >
          <div className={cn(mobileRankCellClass, "text-[14px] font-medium")}>#</div>
          <div className="text-left">Company</div>
          <div className={cn("min-w-0 w-full text-right", TABLE_END_ALIGNED_PAD_CLASS, !useFluidDesktopColumns && "sm:shrink-0 sm:max-w-[8rem] sm:min-w-[5.25rem]")}>
            Price
          </div>
          <div className={cn(desktopNumericCellClass, "truncate")}>1D %</div>
          <div className={cn(desktopNumericCellClass, "truncate")}>1M %</div>
          <div className={cn(desktopNumericCellClass, "truncate")}>YTD %</div>
          <div className={cn(desktopNumericCellClass, "truncate")}>M Cap</div>
          <div className={cn(desktopNumericCellClass, "truncate")}>PE</div>
          {keyStatColumns.map((col) => (
            <div
              key={col.header}
              className={cn(desktopKeyStatCellClass, "truncate")}
              title={col.header}
            >
              {col.header}
            </div>
          ))}
        </div>
      </div>
    </div>
  );

  const bodyRows = (
    <div>
      {rows.map((item, index) => (
        <ScreenerDataRow
          key={item.ticker}
          item={item}
          rank={rankOffset + index + 1}
          watched={watchedUnion}
          watchlists={watchlists}
          activeWatchlistId={activeWatchlistId}
          loaded={loaded}
          storageHydrated={storageHydrated}
          toggleTicker={toggleTicker}
          keyStatColumns={keyStatColumns}
          gridClassName={gridClassName}
          desktopNumericCellClass={desktopNumericCellClass}
          showDivider={index < rows.length - 1}
        />
      ))}
    </div>
  );

  const headerSection = (
    <div
      className={cn(
        SCREENER_TABLE_HEADER_STICKY_CLASS,
        SCREENER_TABLE_ROUNDED_HEADER_CLASS,
        SCREENER_TABLE_HEADER_STROKE_HOVER_CLASS,
        "md:border-b-0",
        hideMobileHeader && "max-md:hidden",
      )}
    >
      {headerRow}
      <div className={SCREENER_TABLE_STROKE_INSET_CLASS} aria-hidden />
    </div>
  );

  if (tableMinWidthPx != null) {
    return (
      <div
        className={cn(
          "w-full min-w-0 max-w-full bg-surface",
          SCREENER_TABLE_OUTER_BORDER_CLASS,
          SCREENER_TABLE_MOBILE_SURFACE_CLASS,
          embeddedInMobileCard &&
            "max-md:rounded-none max-md:border-0 max-md:bg-transparent max-md:shadow-none",
        )}
      >
        <div
          className={cn(
            SCREENER_TABLE_HEADER_STICKY_CLASS,
            SCREENER_TABLE_ROUNDED_HEADER_CLASS,
            SCREENER_TABLE_HEADER_STROKE_HOVER_CLASS,
            "md:border-b-0",
            hideMobileHeader && "max-md:hidden",
          )}
        >
          <div
            ref={headerRef}
            onScroll={onHeaderScroll}
            className={screenerTableWideHeaderScrollClass}
          >
            <div style={{ minWidth: tableMinWidthPx }}>{headerRow}</div>
          </div>
          <div className={SCREENER_TABLE_STROKE_INSET_CLASS} aria-hidden />
        </div>
        <div ref={bodyRef} onScroll={onBodyScroll} className={screenerTableWideHorizontalScrollClass}>
          <div style={{ minWidth: tableMinWidthPx }}>{bodyRows}</div>
        </div>
      </div>
    );
  }

  return (
    <ScreenerTableScroll embeddedInMobileCard={embeddedInMobileCard}>
      <div className="bg-surface">
        {headerSection}
        {bodyRows}
      </div>
    </ScreenerTableScroll>
  );
}
