import {
  equityLiveChangePct,
  findEquityLiveQuote,
  type EquityLiveQuote,
} from "@/lib/market/equity-live-quotes-shared";
import { getUsEquityMarketSession } from "@/lib/market/us-equity-market-session";
import type { ScreenerTableRow } from "@/lib/screener/screener-static";

/**
 * Infer prior close from the snapshot row so live tip can refresh 1D % without
 * trusting Yahoo `chartPreviousClose`.
 */
function priorCloseFromPricePct(price: number | null | undefined, pct: number | null | undefined): number | null {
  if (price == null || !Number.isFinite(price) || price <= 0) return null;
  if (pct == null || !Number.isFinite(pct) || pct <= -100) return null;
  const prior = price / (1 + pct / 100);
  return Number.isFinite(prior) && prior > 0 ? prior : null;
}

function priorCloseFromRow(row: ScreenerTableRow): number | null {
  return priorCloseFromPricePct(row.price, row.change1D);
}

function clearExtFields(row: ScreenerTableRow): ScreenerTableRow {
  if (row.extSession == null && row.extChangePct == null) return row;
  return { ...row, extSession: null, extChangePct: null };
}

function withFlatExt(row: ScreenerTableRow, session: "pre" | "post"): ScreenerTableRow {
  return { ...row, extSession: session, extChangePct: 0 };
}

/**
 * Pre / post / overnight closed (not live RTH):
 * - Price = last regular close (tip previousClose) — do not follow the EH print
 * - 1D % = last close session day move (snapshot) — never (EH − close)
 * - Sun/moon subline = EH % (0.00 when no tip / flat vs close)
 */
function overlayOutsideRegular(
  row: ScreenerTableRow,
  q: EquityLiveQuote,
  session: "pre" | "post",
): ScreenerTableRow {
  const close = q.previousClose;
  if (close == null || !Number.isFinite(close) || close <= 0) {
    return withFlatExt(row, session);
  }
  const tip = q.price;
  const hasMove = Number.isFinite(tip) && tip > 0 && Math.abs(tip - close) >= 0.0001;
  const extPct = hasMove ? ((tip - close) / close) * 100 : 0;

  // If snapshot price was already the EH print, keep day % only when it isn't just EH%.
  let dayPct = row.change1D;
  if (
    dayPct != null &&
    Number.isFinite(dayPct) &&
    hasMove &&
    row.price != null &&
    Math.abs(row.price - tip) < 0.02 &&
    Math.abs(dayPct - extPct) < 0.05
  ) {
    dayPct = null;
  }

  return {
    ...row,
    price: close,
    change1D: dayPct,
    extSession: session,
    extChangePct: Number.isFinite(extPct) ? extPct : 0,
  };
}

/**
 * Screener live overlay:
 * - RTH open → live tip price + live 1D %, no pre/AH subline
 * - Pre / post / closed → last close + last-close 1D %; sun/moon + EH % (0.00 if unknown/flat)
 */
export function overlayEquityScreenerRows(
  rows: ScreenerTableRow[],
  quotes: Record<string, EquityLiveQuote> | null,
  now: Date = new Date(),
): ScreenerTableRow[] {
  if (rows.length === 0) return rows;
  // `null` = overlay off (SSR / pre-hydration). Do not invent sun/moon here — that
  // mismatched client HTML and remounted the table. Pass `{}` after mount for 0.00%.
  if (quotes == null) return rows.map(clearExtFields);

  const wall = getUsEquityMarketSession(now);
  const extSession: "pre" | "post" | null =
    wall === "regular" ? null : wall === "pre" ? "pre" : "post";

  return rows.map((row) => {
    const q = findEquityLiveQuote(quotes, row.ticker);

    // Live regular session: current price, live 1D %, no sun/moon.
    if (wall === "regular") {
      if (!q || q.stale) return clearExtFields(row);
      const prior = q.previousClose ?? priorCloseFromRow(row);
      const pct = equityLiveChangePct(q.price, prior);
      return {
        ...row,
        price: q.price,
        change1D: pct ?? row.change1D,
        extSession: null,
        extChangePct: null,
      };
    }

    const session = extSession!;
    // Missing / stale tip (ANT, SPCX, …) → keep close from snapshot, show 0.00 EH %.
    if (!q || q.stale) return withFlatExt(row, session);

    return overlayOutsideRegular(row, q, session);
  });
}

/** ETF / index tables use `value` + `change1D` instead of `price`. */
export function overlayEquityValueRows<T extends { symbol: string; value: number; change1D: number | null }>(
  rows: T[],
  quotes: Record<string, EquityLiveQuote> | null,
): T[] {
  if (!quotes || rows.length === 0) return rows;
  return rows.map((row) => {
    const q = findEquityLiveQuote(quotes, row.symbol);
    if (!q || q.stale) return row;
    const prior = q.previousClose ?? priorCloseFromPricePct(row.value, row.change1D);
    const pct = equityLiveChangePct(q.price, prior);
    return {
      ...row,
      value: q.price,
      change1D: pct ?? row.change1D,
    };
  });
}
