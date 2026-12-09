"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";

import { MOBILE_CARD_SURFACE_CLASS } from "@/components/design-system/card-surface-styles";
import { cn } from "@/lib/utils";

/** Column label row — sticky while `<main>` (desktop) / page (mobile) scrolls.
 * Opaque `bg-surface` so rows don’t show through. Mobile offsets under the fixed topbar. */
export const SCREENER_TABLE_HEADER_STICKY_CLASS =
  "sticky z-30 isolate bg-surface top-[var(--mobile-topbar-offset,0px)] border-b border-solid border-table-row-stroke md:top-0";

/** Top corners for the header inside a 16px-radius screener table card (pairs with card `overflow-clip`). */
export const SCREENER_TABLE_ROUNDED_HEADER_CLASS = "rounded-t-2xl";

/**
 * Sticky header inside an overflow scroller (e.g. Financials viewport table).
 * Opaque cells + isolation keep body values from painting through on scroll.
 */
export const SCREENER_TABLE_HEADER_STICKY_SCROLLPORT_CLASS =
  "sticky top-0 z-30 isolate bg-surface border-b border-solid border-table-row-stroke";

/** Row separators (keep header outside this so the header/rule line is exactly 1px on desktop). */
export const SCREENER_TABLE_BODY_DIVIDE_CLASS =
  "md:divide-y md:divide-solid md:divide-table-row-stroke";

/** Bottom rule on individual rows (e.g. industries drill). */
export const SCREENER_TABLE_ROW_BORDER_B_CLASS =
  "md:border-b md:border-solid md:border-table-row-stroke";

/** Companies table desktop: hover fill inset 8px from the card. */
export const SCREENER_TABLE_DATA_ROW_CLASS = cn(
  "screener-data-row group/row relative bg-surface max-md:hover:bg-table-row-hover",
  // Tables keep only the rule under the column labels — no separators between data rows.
  "[&_.screener-row-stroke]:hidden",
);

/**
 * Desktop row inset from the card edge — **8px** (`md:px-2`), matching Companies screener.
 * End-aligned metric cells may add another 12px ({@link TABLE_END_ALIGNED_PAD_CLASS}) → 20px total on the right.
 * Non-screener tables also pad the first left cell with {@link TABLE_START_ALIGNED_PAD_CLASS} (12px).
 * Mobile keeps 16px (`max-md:px-4`).
 */
export const SCREENER_TABLE_ROW_HOVER_PAD_CLASS = "max-md:px-4 md:px-2";

/**
 * End-only row pad for wide sticky tables — start inset lives on the sticky label cell
 * (not the scrollport). Scrollport start padding lets year columns paint beside sticky
 * labels while scrolled.
 */
export const SCREENER_TABLE_ROW_HOVER_PAD_END_CLASS = "max-md:pr-4 md:pr-2";

/**
 * @deprecated Prefer start pad on sticky label cells. Kept for non-sticky scroll tables.
 * Scrollport start inset matching {@link SCREENER_TABLE_ROW_HOVER_PAD_CLASS}.
 */
export const SCREENER_TABLE_SCROLL_PAD_START_CLASS = "max-md:pl-4 md:pl-2";

/**
 * Vertical rule after the sticky label column (Financials / Selected) — solid divider instead of a
 * leading scroll fade.
 */
export const SCREENER_TABLE_STICKY_LABEL_RULE_CLASS =
  "border-r border-table-row-stroke shadow-[1px_0_0_0_var(--fs-table-row-stroke)]";

/**
 * Alias of {@link SCREENER_TABLE_ROW_HOVER_PAD_CLASS} — same 8px desktop inset for all data tables
 * (portfolio, charting, news, earnings reports, etc.).
 */
export const DEFAULT_TABLE_ROW_HOVER_PAD_CLASS = SCREENER_TABLE_ROW_HOVER_PAD_CLASS;

export {
  TABLE_END_ALIGNED_PAD_CLASS,
  TABLE_START_ALIGNED_PAD_CLASS,
} from "@/components/screener/screener-table-pad";

export const SCREENER_TABLE_ROW_HOVER_SURFACE_CLASS =
  "md:rounded-[10px] md:transition-colors md:duration-75 md:group-hover/row:bg-table-row-hover";

/**
 * Row separator — same `table-row-stroke` as desktop.
 * Mobile: 16px side inset (matches row pad). Desktop: 20px (`mx-5`) so the rule sits inside the hover wash.
 */
export const SCREENER_TABLE_STROKE_INSET_CLASS =
  "screener-row-stroke mx-4 border-b border-solid border-table-row-stroke transition-opacity duration-75 md:mx-5";

/** Hide header rule when the first data row is hovered. */
export const SCREENER_TABLE_HEADER_STROKE_HOVER_CLASS =
  "has-[+*_.screener-data-row:first-child:hover]:[&_.screener-row-stroke]:opacity-0";

/** Full frame — same stroke as web cards on mobile and desktop. */
export const SCREENER_TABLE_OUTER_BORDER_CLASS =
  "border border-solid border-stroke-subtle";

/** 16px rounded surface + shared card chrome (stroke + shadow).
 * Prefer `overflow-clip` (not `hidden`) so corners stay rounded without creating a
 * scrollport that would break sticky headers against `<main>` / page scroll. */
export const SCREENER_TABLE_MOBILE_SURFACE_CLASS = cn(
  "overflow-clip rounded-2xl bg-surface",
  MOBILE_CARD_SURFACE_CLASS,
);

/**
 * Always-visible classic scrollbars (both axes) for Financials viewport scroll.
 * Styled webkit bars avoid macOS overlay auto-hide so the horizontal track stays put.
 */
export const FINANCIALS_TABLE_VIEWPORT_SCROLLBAR_CLASS =
  "financials-table-viewport-scroll [scrollbar-width:thin] [scrollbar-color:var(--fs-fg-subtle)_var(--fs-surface-muted)]";

const MIN_VIEWPORT_SCROLL_H_PX = 240;

/** Bottom inset inside the window for the financials scrollport (shell padding + a little air). */
function financialsBottomInsetPx(): number {
  if (typeof window === "undefined") return 16;
  const rootStyle = getComputedStyle(document.documentElement);
  const shellPad = Number.parseFloat(rootStyle.getPropertyValue("--shell-desktop-padding-bottom")) || 8;
  const mobileClearance =
    window.matchMedia("(max-width: 767px)").matches ?
      Number.parseFloat(rootStyle.getPropertyValue("--mobile-bottom-nav-main-clearance")) || 0
    : 0;
  return shellPad + mobileClearance + 8;
}

/**
 * Caps height to the remaining viewport so both scrollbars sit on the visible frame
 * (horizontal at the bottom, vertical on the right) — not below the fold of a tall table.
 *
 * Outer shell owns border / radius / shadow so the scroll-fade mask never clips the
 * container stroke. Inner port scrolls, fades, and shows classic scrollbars.
 */
function FinancialsViewportScrollFrame({
  children,
  className,
  embeddedInMobileCard,
  scrollAlignEnd = false,
  scrollAlignKey,
}: {
  children: ReactNode;
  className?: string;
  embeddedInMobileCard: boolean;
  scrollAlignEnd?: boolean;
  scrollAlignKey?: string | number;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [maxHeightPx, setMaxHeightPx] = useState<number | null>(null);
  const [canScrollX, setCanScrollX] = useState(false);

  const pinScrollEnd = useCallback(() => {
    const el = rootRef.current;
    if (!el) return;
    el.scrollLeft = Math.max(0, el.scrollWidth - el.clientWidth);
  }, []);

  const measure = useCallback(() => {
    const root = rootRef.current;
    if (!root || root.getClientRects().length === 0) return;
    const top = root.getBoundingClientRect().top;
    const available = Math.floor(window.innerHeight - top - financialsBottomInsetPx());
    setMaxHeightPx(Math.max(MIN_VIEWPORT_SCROLL_H_PX, available));
    setCanScrollX(root.scrollWidth > root.clientWidth + 1);
  }, []);

  useLayoutEffect(() => {
    measure();
  }, [measure, children]);

  useLayoutEffect(() => {
    if (!scrollAlignEnd) return;
    pinScrollEnd();
    const raf1 = requestAnimationFrame(() => {
      pinScrollEnd();
      requestAnimationFrame(() => {
        pinScrollEnd();
        measure();
      });
    });
    return () => cancelAnimationFrame(raf1);
  }, [scrollAlignEnd, scrollAlignKey, pinScrollEnd, measure, children]);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;

    window.addEventListener("resize", measure);
    window.visualViewport?.addEventListener("resize", measure);
    const ro = new ResizeObserver(() => {
      measure();
      if (!scrollAlignEnd) return;
      const max = Math.max(0, root.scrollWidth - root.clientWidth);
      if (root.scrollLeft >= max - 2) pinScrollEnd();
    });
    ro.observe(root);
    const first = root.firstElementChild;
    if (first) ro.observe(first);
    // Remeasure when the Financials tab becomes visible (panel uses `hidden`).
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          measure();
          if (scrollAlignEnd) pinScrollEnd();
        }
      },
      { threshold: 0 },
    );
    io.observe(root);

    return () => {
      window.removeEventListener("resize", measure);
      window.visualViewport?.removeEventListener("resize", measure);
      ro.disconnect();
      io.disconnect();
    };
  }, [measure, scrollAlignEnd, pinScrollEnd]);

  return (
    <div
      className={cn(
        // Border / radius / shadow live outside the scroll mask so the right stroke stays visible.
        "w-full min-w-0 max-w-full rounded-2xl bg-surface",
        SCREENER_TABLE_OUTER_BORDER_CLASS,
        "md:border-transparent md:shadow-card",
        MOBILE_CARD_SURFACE_CLASS,
        embeddedInMobileCard &&
          "max-md:rounded-none max-md:border-0 max-md:bg-transparent max-md:shadow-none",
        className,
      )}
    >
      <div
        ref={rootRef}
        className={cn(
          "w-full min-w-0 overflow-auto overscroll-contain rounded-2xl [-webkit-overflow-scrolling:touch]",
          FINANCIALS_TABLE_VIEWPORT_SCROLLBAR_CLASS,
          // No start pad — sticky label cells own the inset (avoids year bleed beside labels).
          // Trailing fade only — leading edge uses the sticky label column rule.
          canScrollX &&
            "scroll-fade-effect-x-end [--mask-width:2.5rem] [--scroll-buffer:1.5rem]",
          embeddedInMobileCard && "max-md:rounded-none",
        )}
        style={{
          maxHeight: maxHeightPx ?? "var(--financials-table-max-h)",
        }}
      >
        {children}
      </div>
    </div>
  );
}

/**
 * Wraps screener tables. Below `md`, content fits the viewport (no 720px horizontal strip).
 * Pass `mobileScroll` for wide grids (e.g. income statement) that need pan on small screens.
 * Pass `viewportScroll` with `mobileScroll` on tall wide tables (Financials) so the horizontal
 * scrollbar stays at the bottom of the visible viewport while rows scroll inside.
 */
export function ScreenerTableScroll({
  children,
  className,
  minWidthClassName = "min-w-0",
  mobileScroll = false,
  viewportScroll = false,
  /** When set, inner table keeps this width so extra columns scroll instead of squashing. */
  tableMinWidthPx,
  /** Parent {@link ScreenerStocksSubTabMobileCard} already provides mobile card chrome. */
  embeddedInMobileCard = false,
  /** Pin horizontal scroll to the end (latest / forecast columns) on mount and content change. */
  scrollAlignEnd = false,
  /** Remount/pin key — e.g. period mode or column count. */
  scrollAlignKey,
  /** Min inner width on small screens only — keeps columns from squashing when `scrollAlignEnd`. */
  mobileTableMinWidthPx,
}: {
  children: ReactNode;
  className?: string;
  minWidthClassName?: string;
  mobileScroll?: boolean;
  viewportScroll?: boolean;
  tableMinWidthPx?: number;
  embeddedInMobileCard?: boolean;
  scrollAlignEnd?: boolean;
  scrollAlignKey?: string | number;
  mobileTableMinWidthPx?: number;
}) {
  const scrollWide = mobileScroll || (tableMinWidthPx != null && tableMinWidthPx > 0);
  const useViewportScroll = viewportScroll && scrollWide;
  /** Horizontal pan on small screens only — avoid `overflow-x` on desktop so sticky headers work in `<main>`. */
  const mobileHorizontalPan = mobileScroll && tableMinWidthPx == null;
  /** Wide min-width tables (Financials / Selected / Earnings) need overflow-x on all breakpoints. */
  const desktopHorizontalPan = tableMinWidthPx != null && tableMinWidthPx > 0;
  const needsDesktopXScroll = scrollAlignEnd || desktopHorizontalPan;
  const scrollRef = useRef<HTMLDivElement>(null);
  const [canScrollX, setCanScrollX] = useState(false);

  const pinScrollEnd = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollLeft = Math.max(0, el.scrollWidth - el.clientWidth);
  }, []);

  const measureScrollX = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    setCanScrollX(el.scrollWidth > el.clientWidth + 1);
  }, []);

  useLayoutEffect(() => {
    if (!scrollAlignEnd || useViewportScroll) return;
    pinScrollEnd();
    const raf1 = requestAnimationFrame(() => {
      pinScrollEnd();
      requestAnimationFrame(() => {
        pinScrollEnd();
        measureScrollX();
      });
    });
    return () => cancelAnimationFrame(raf1);
  }, [scrollAlignEnd, scrollAlignKey, useViewportScroll, pinScrollEnd, measureScrollX, children]);

  useEffect(() => {
    if (!scrollAlignEnd || useViewportScroll) return;
    const el = scrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      // Keep the end pinned while the table is still at (or beyond) the previous end —
      // avoids fighting the user after they scroll left to older columns.
      const max = Math.max(0, el.scrollWidth - el.clientWidth);
      if (el.scrollLeft >= max - 2) pinScrollEnd();
      measureScrollX();
    });
    ro.observe(el);
    const first = el.firstElementChild;
    if (first) ro.observe(first);
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          pinScrollEnd();
          measureScrollX();
        }
      },
      { threshold: 0 },
    );
    io.observe(el);
    return () => {
      ro.disconnect();
      io.disconnect();
    };
  }, [scrollAlignEnd, scrollAlignKey, useViewportScroll, pinScrollEnd, measureScrollX, children]);

  useLayoutEffect(() => {
    if (useViewportScroll || !needsDesktopXScroll) return;
    measureScrollX();
  }, [useViewportScroll, needsDesktopXScroll, measureScrollX, children, scrollAlignKey]);

  useEffect(() => {
    if (useViewportScroll || !needsDesktopXScroll) return;
    const el = scrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver(measureScrollX);
    ro.observe(el);
    const first = el.firstElementChild;
    if (first) ro.observe(first);
    window.addEventListener("resize", measureScrollX);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", measureScrollX);
    };
  }, [useViewportScroll, needsDesktopXScroll, measureScrollX, children, scrollAlignKey]);

  /** Hover + wheel → horizontal pan when the table overflows (trackpad δx still works natively). */
  useEffect(() => {
    if (useViewportScroll || !needsDesktopXScroll) return;
    const el = scrollRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      const max = el.scrollWidth - el.clientWidth;
      if (max <= 1) return;
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
      if (e.deltaY === 0) return;
      const next = Math.min(max, Math.max(0, el.scrollLeft + e.deltaY));
      if (next === el.scrollLeft) return;
      e.preventDefault();
      el.scrollLeft = next;
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [useViewportScroll, needsDesktopXScroll, scrollAlignKey, children]);

  const innerStyle =
    tableMinWidthPx != null || mobileTableMinWidthPx != null
      ? ({
          ...(tableMinWidthPx != null ? { minWidth: tableMinWidthPx } : undefined),
          ...(mobileTableMinWidthPx != null
            ? { "--stock-table-mobile-min-w": `${mobileTableMinWidthPx}px` }
            : undefined),
        } as CSSProperties)
      : undefined;

  const inner = (
    <div
      className={cn(
        "w-full",
        tableMinWidthPx == null && mobileTableMinWidthPx == null && "min-w-0 max-w-full",
        mobileScroll &&
          tableMinWidthPx == null &&
          mobileTableMinWidthPx == null &&
          "max-md:min-w-[720px]",
        mobileTableMinWidthPx != null && "max-md:min-w-[var(--stock-table-mobile-min-w)]",
        minWidthClassName,
      )}
      style={innerStyle}
    >
      {children}
    </div>
  );

  if (useViewportScroll) {
    return (
      <FinancialsViewportScrollFrame
        className={className}
        embeddedInMobileCard={embeddedInMobileCard}
        scrollAlignEnd={scrollAlignEnd}
        scrollAlignKey={scrollAlignKey}
      >
        {inner}
      </FinancialsViewportScrollFrame>
    );
  }

  // Wide tables: outer owns border/radius so scroll-fade mask never clips the card stroke.
  if (needsDesktopXScroll) {
    return (
      <div
        className={cn(
          // Same chrome as {@link FinancialsViewportScrollFrame}: stroke on mobile,
          // desktop uses transparent border + shadow-card only (avoids double top rim light).
          "w-full min-w-0 max-w-full rounded-2xl bg-surface",
          SCREENER_TABLE_OUTER_BORDER_CLASS,
          "md:border-transparent md:shadow-card",
          MOBILE_CARD_SURFACE_CLASS,
          embeddedInMobileCard &&
            "max-md:rounded-none max-md:border-0 max-md:bg-transparent max-md:shadow-none",
          className,
        )}
      >
        <div
          ref={scrollRef}
          className={cn(
            "w-full min-w-0 overflow-x-auto overflow-y-hidden overscroll-x-contain rounded-2xl [-webkit-overflow-scrolling:touch]",
            "[scrollbar-width:thin] [scrollbar-color:#A1A1AA_transparent]",
            "max-md:[-ms-overflow-style:none] max-md:[scrollbar-width:none]",
            // No start pad — sticky label cells own the inset (avoids year bleed beside labels).
            embeddedInMobileCard && "max-md:rounded-none",
            // Trailing fade only — leading edge uses the sticky label column rule.
            canScrollX &&
              "scroll-fade-effect-x-end [--mask-width:2.5rem] [--scroll-buffer:1.5rem]",
          )}
        >
          {inner}
        </div>
      </div>
    );
  }

  return (
    <div
      ref={scrollRef}
      className={cn(
        "w-full min-w-0 max-w-full",
        SCREENER_TABLE_OUTER_BORDER_CLASS,
        SCREENER_TABLE_MOBILE_SURFACE_CLASS,
        embeddedInMobileCard &&
          "max-md:rounded-none max-md:border-0 max-md:bg-transparent max-md:shadow-none",
        mobileHorizontalPan ? "mobile-scroll-x" : undefined,
        className,
      )}
    >
      {inner}
    </div>
  );
}
