"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { applyWatchlistScreenerIdentity, persistWatchlistStockIdentities } from "@/lib/watchlist/apply-watchlist-identity";
import { WATCHLIST_MUTATED_EVENT } from "@/lib/watchlist/constants";
import { logWatchlistEnrich } from "@/lib/watchlist/enrich-debug";
import type { WatchlistEnrichedItem } from "@/lib/watchlist/enriched-types";
import { fetchWatchlistEnriched } from "@/lib/watchlist/fetch-watchlist-enriched";
import { buildWatchlistShellItems } from "@/lib/watchlist/watchlist-shell-items";
import { clearWatchlistEnrichedCache, readLastWatchlistEnrichedMarketSegment, readWatchlistEnrichedCache, readWatchlistEnrichedSessionCache } from "@/lib/watchlist/watchlist-enriched-cache";
import { buildWatchlistMembershipKey } from "@/lib/watchlist/watchlist-membership-key";
import { sortEnrichedItemsByTickerOrder } from "@/lib/watchlist/sort-enriched-items";
import { isWatchlistTickerWatched } from "@/lib/watchlist/normalize-storage-key";
import { useWatchlist } from "@/lib/watchlist/use-watchlist-client";
import { findCryptoLiveQuote, overlayCryptoLiveQuote } from "@/lib/market/crypto-live-quotes-shared";
import { useCryptoLiveQuotes } from "@/lib/market/use-crypto-live-quotes";
import {
  equityLiveChangePct,
  findEquityLiveQuote,
  type EquityLiveQuote,
} from "@/lib/market/equity-live-quotes-shared";
import { useEquityLiveQuotes } from "@/lib/market/use-equity-live-quotes";
import { getUsEquityMarketSession } from "@/lib/market/us-equity-market-session";

function itemStillWatched(item: WatchlistEnrichedItem, watched: Set<string>): boolean {
  return isWatchlistTickerWatched(watched, item.storageKey);
}

/** Infer prior close from enrich 1D % so live tip can refresh without Yahoo chartPreviousClose. */
function priorCloseFromWatchlistRow(row: WatchlistEnrichedItem): number | null {
  const price = row.price;
  const pct = row.pct1d;
  if (price == null || !Number.isFinite(price) || price <= 0) return null;
  if (pct == null || !Number.isFinite(pct) || pct <= -100) return null;
  const prior = price / (1 + pct / 100);
  return Number.isFinite(prior) && prior > 0 ? prior : null;
}

function overlayEquityWatchlistQuote(
  row: WatchlistEnrichedItem,
  quote: EquityLiveQuote | null,
): WatchlistEnrichedItem {
  // Never present stale last-good as a live watchlist print.
  if (!quote || quote.stale) return row;
  const prior = quote.previousClose ?? priorCloseFromWatchlistRow(row);
  const pct = equityLiveChangePct(quote.price, prior);
  return {
    ...row,
    price: quote.price,
    pct1d: pct ?? row.pct1d,
  };
}

function mergeWatchlistQuotes(
  prev: WatchlistEnrichedItem[],
  next: WatchlistEnrichedItem[],
): WatchlistEnrichedItem[] {
  const prevByKey = new Map(prev.map((r) => [r.storageKey.trim().toUpperCase(), r]));
  return next.map((row) => {
    const old = prevByKey.get(row.storageKey.trim().toUpperCase());
    if (old && row.price == null && old.price != null) {
      return { ...row, price: old.price, pct1d: row.pct1d ?? old.pct1d };
    }
    return row;
  });
}

function groupsToItems(groups: {
  stocks: WatchlistEnrichedItem[];
  crypto: WatchlistEnrichedItem[];
  indices: WatchlistEnrichedItem[];
}): WatchlistEnrichedItem[] {
  return [...groups.stocks, ...groups.crypto, ...groups.indices];
}

export type UseWatchlistEnrichedItemsOptions = {
  /** When false, no enrich HTTP until the user opens the watchlist (e.g. expands the rail). */
  enabled?: boolean;
};

/** Skip re-fetch when collapsing/expanding the rail within this window (same membership). */
const WATCHLIST_ENRICH_TTL_MS = 180_000;

function primeItemsFromCacheOrShell(tickers: string[], membershipKey: string): WatchlistEnrichedItem[] {
  const watchedSet = new Set(tickers);

  const memory = readWatchlistEnrichedCache(membershipKey);
  if (memory?.length) {
    return sortEnrichedItemsByTickerOrder(
      applyWatchlistScreenerIdentity(memory).filter((row) => itemStillWatched(row, watchedSet)),
      tickers,
    );
  }

  const segment = readLastWatchlistEnrichedMarketSegment();
  if (segment) {
    const session = readWatchlistEnrichedSessionCache(segment, membershipKey);
    if (session?.length) {
      return sortEnrichedItemsByTickerOrder(
        applyWatchlistScreenerIdentity(session).filter((row) => itemStillWatched(row, watchedSet)),
        tickers,
      );
    }
  }

  return sortEnrichedItemsByTickerOrder(buildWatchlistShellItems(tickers), tickers);
}

export function useWatchlistEnrichedItems(options: UseWatchlistEnrichedItemsOptions = {}) {
  const { enabled = true } = options;
  const { watchedTickers, storageHydrated } = useWatchlist();
  const membershipKey = useMemo(() => buildWatchlistMembershipKey(watchedTickers), [watchedTickers]);

  const [items, setItems] = useState<WatchlistEnrichedItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const everHadRowsRef = useRef(false);
  const watchedRef = useRef(watchedTickers);
  watchedRef.current = watchedTickers;
  const loadGenRef = useRef(0);
  const lastLoadedMembershipKeyRef = useRef("");
  const lastLoadedAtRef = useRef(0);

  const load = useCallback(async () => {
    const tickers = [...watchedRef.current];
    if (tickers.length === 0) return;

    const keyForLoad = buildWatchlistMembershipKey(tickers);
    logWatchlistEnrich("enrichment_load_trigger");

    const gen = ++loadGenRef.current;
    const hadItems = everHadRowsRef.current;

    if (hadItems) {
      setLoading(true);
    }
    setError(null);
    try {
      const { stocks, crypto, indices } = await fetchWatchlistEnriched(keyForLoad, tickers);
      if (gen !== loadGenRef.current) return;
      if (buildWatchlistMembershipKey(watchedRef.current) !== keyForLoad) return;

      const merged = sortEnrichedItemsByTickerOrder(
        applyWatchlistScreenerIdentity(groupsToItems({ stocks, crypto, indices })),
        watchedRef.current,
      );
      setItems((prev) => {
        const next = sortEnrichedItemsByTickerOrder(
          mergeWatchlistQuotes(prev, merged).filter((row) =>
            itemStillWatched(row, new Set(watchedRef.current)),
          ),
          watchedRef.current,
        );
        persistWatchlistStockIdentities(next);
        return next;
      });
      everHadRowsRef.current = merged.length > 0;
      lastLoadedMembershipKeyRef.current = keyForLoad;
      lastLoadedAtRef.current = Date.now();
      setError(null);
    } catch {
      if (gen !== loadGenRef.current) return;
      if (buildWatchlistMembershipKey(watchedRef.current) !== keyForLoad) return;
      setError("Could not load watchlist.");
      if (!hadItems) {
        setItems([]);
        everHadRowsRef.current = false;
        clearWatchlistEnrichedCache();
      }
    } finally {
      if (gen === loadGenRef.current) {
        setLoading(false);
        setReady(true);
      }
    }
  }, []);

  useEffect(() => {
    if (!storageHydrated || !enabled) return;
    if (!membershipKey) {
      loadGenRef.current += 1;
      everHadRowsRef.current = false;
      lastLoadedMembershipKeyRef.current = "";
      lastLoadedAtRef.current = 0;
      clearWatchlistEnrichedCache();
      setItems([]);
      setLoading(false);
      setReady(true);
      setError(null);
      return;
    }

    loadGenRef.current += 1;
    setError(null);

    const primed = primeItemsFromCacheOrShell(watchedRef.current, membershipKey);
    setItems(primed);
    setReady(primed.length > 0);
    everHadRowsRef.current = primed.length > 0;

    const freshSameMembership =
      lastLoadedMembershipKeyRef.current === membershipKey &&
      lastLoadedAtRef.current > 0 &&
      Date.now() - lastLoadedAtRef.current < WATCHLIST_ENRICH_TTL_MS;
    if (freshSameMembership) {
      setReady(true);
      return;
    }

    void load();
  }, [storageHydrated, membershipKey, load, enabled]);

  useEffect(() => {
    if (!enabled) return;
    const onMutated = () => {
      if (watchedRef.current.length === 0) return;
      const key = buildWatchlistMembershipKey(watchedRef.current);
      if (key === lastLoadedMembershipKeyRef.current) {
        logWatchlistEnrich("enrichment_skipped_layout_only");
        return;
      }
      void load();
    };
    window.addEventListener(WATCHLIST_MUTATED_EVENT, onMutated);
    return () => window.removeEventListener(WATCHLIST_MUTATED_EVENT, onMutated);
  }, [load, enabled]);

  const showSkeleton =
    enabled && storageHydrated && watchedTickers.length > 0 && items.length === 0 && !ready && !error;
  const pricesLoading = enabled && loading && items.length > 0;

  const hasCrypto = useMemo(() => items.some((r) => r.kind === "crypto"), [items]);
  const liveQuotes = useCryptoLiveQuotes(enabled && hasCrypto);

  const [equityLiveEnabled, setEquityLiveEnabled] = useState(
    () => getUsEquityMarketSession(new Date()) !== "closed",
  );
  useEffect(() => {
    if (!enabled) return;
    const tick = () => setEquityLiveEnabled(getUsEquityMarketSession(new Date()) !== "closed");
    tick();
    const id = window.setInterval(tick, 30_000);
    return () => window.clearInterval(id);
  }, [enabled]);

  const equityLiveSymbols = useMemo(() => {
    const out: string[] = [];
    for (const r of items) {
      if (r.kind !== "stock" && r.kind !== "index") continue;
      const sym = (r.symbol || r.storageKey).trim().toUpperCase();
      if (sym) out.push(sym);
    }
    return out;
  }, [items]);
  const equityLiveQuotes = useEquityLiveQuotes(
    enabled && equityLiveEnabled && equityLiveSymbols.length > 0,
    equityLiveSymbols,
  );

  const liveItems = useMemo(() => {
    return items.map((r) => {
      if (r.kind === "crypto") {
        return liveQuotes
          ? overlayCryptoLiveQuote(r, findCryptoLiveQuote(liveQuotes, r.storageKey || r.symbol), "pct1d")
          : r;
      }
      if (!equityLiveEnabled || !equityLiveQuotes) return r;
      if (r.kind !== "stock" && r.kind !== "index") return r;
      return overlayEquityWatchlistQuote(r, findEquityLiveQuote(equityLiveQuotes, r.symbol || r.storageKey));
    });
  }, [items, liveQuotes, equityLiveEnabled, equityLiveQuotes]);

  const stocks = useMemo(
    () => sortEnrichedItemsByTickerOrder(liveItems.filter((r) => r.kind === "stock"), watchedTickers),
    [liveItems, watchedTickers],
  );
  const crypto = useMemo(
    () => sortEnrichedItemsByTickerOrder(liveItems.filter((r) => r.kind === "crypto"), watchedTickers),
    [liveItems, watchedTickers],
  );
  const indices = useMemo(
    () =>
      sortEnrichedItemsByTickerOrder(
        liveItems.filter((r) => r.kind === "index" || r.kind === "forex"),
        watchedTickers,
      ),
    [liveItems, watchedTickers],
  );

  return {
    items: liveItems,
    stocks,
    crypto,
    indices,
    loading,
    pricesLoading,
    ready,
    error,
    empty: storageHydrated && watchedTickers.length === 0,
    showSkeleton,
    watchedCount: watchedTickers.length,
  };
}
