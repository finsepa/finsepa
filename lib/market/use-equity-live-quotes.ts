"use client";

import { useEffect, useId, useMemo, useState, useSyncExternalStore, type RefObject } from "react";

import {
  equityLiveQuoteMaxExtrasSlots,
} from "@/lib/market/equity-live-quotes-batch";
import {
  equityLiveQuotesFromPayload,
  findEquityLiveQuote,
  type EquityLiveQuote,
  type EquityLiveQuotesPayload,
} from "@/lib/market/equity-live-quotes-shared";
import {
  selectFairBatchExtras,
  type EquityLiveQuoteRotationTier,
} from "@/lib/market/equity-live-quotes-rotation";
import {
  acceptLiveQuote,
  acceptedFromEquityLiveQuote,
  type AcceptedLiveQuote,
  type LiveQuoteCandidate,
  type LiveQuoteChannel,
} from "@/lib/market/live-quote-acceptance";
import { getUsEquityMarketSession } from "@/lib/market/us-equity-market-session";

/** Align with tip TTL / crypto poll cadence. Active asset pages keep their own intervals. */
export const EQUITY_LIVE_QUOTES_POLL_MS = 15_000;
/** Overnight / weekend — cash close is stable; still refresh so Markets leaves stale screener %. */
export const EQUITY_LIVE_QUOTES_CLOSED_POLL_MS = 60_000;

function equityLiveQuotesPollMs(now: Date = new Date()): number {
  return getUsEquityMarketSession(now) === "closed"
    ? EQUITY_LIVE_QUOTES_CLOSED_POLL_MS
    : EQUITY_LIVE_QUOTES_POLL_MS;
}

type Snapshot = Record<string, EquityLiveQuote> | null;

/** Lower = higher priority in the shared tip batch under the 80 cap. */
export type EquityLiveQuoteSubscriberPriority = 0 | 1 | 2 | 3;

type SubscriberState = {
  symbolsKey: string;
  /** False when the mounting surface is off-screen — still registered, but not polled. */
  active: boolean;
  /** 0 active asset · 1 portfolio · 2 watchlist · 3 markets/screener fill */
  priority: EquityLiveQuoteSubscriberPriority;
};

let snapshot: Snapshot = null;
/** Channel-aware accepted quotes — regular_live is mirrored into `snapshot` for existing consumers. */
const acceptedByChannel = new Map<string, AcceptedLiveQuote>();
let lastFetchedAtMs = 0;
let inflight: Promise<void> | null = null;
let timer: number | null = null;
let subscriberCount = 0;
const subscriberState = new Map<string, SubscriberState>();
let mergedSymbolsQuery = "";
/** When false, server skips permanently reserved index hubs (no markets chrome active). */
let includeIndexHubs = true;
/** Last successful tip inclusion per symbol — drives fair extras rotation. */
const lastIncludedAtMs = new Map<string, number>();
/** Increments each poll so equal-age symbols rotate fairly. */
let rotationEpoch = 0;
const listeners = new Set<() => void>();

function channelKey(canonicalId: string, channel: LiveQuoteChannel): string {
  return `${canonicalId}|${channel}`;
}

function emit() {
  for (const l of listeners) l();
}

function mirrorRegularLiveIntoSnapshot(quote: AcceptedLiveQuote) {
  if (quote.channel !== "regular_live") return;
  const next: Record<string, EquityLiveQuote> = { ...(snapshot ?? {}) };
  next[quote.symbol] = {
    price: quote.price,
    previousClose: quote.previousClose,
    source: quote.source,
    stale: quote.stale,
    quotedAtSec: quote.quotedAtSec,
    ...(quote.quotedAtInferred ? { quotedAtInferred: true as const } : {}),
  };
  snapshot = next;
}

/**
 * Ingest a single quote (e.g. asset-page `/live-price` poll) into the shared store.
 * Returns the accepted quote when applied; null when rejected.
 */
export function ingestEquityLiveQuote(candidate: LiveQuoteCandidate): AcceptedLiveQuote | null {
  const probe = acceptLiveQuote(null, candidate);
  if (!probe.ok) return null;
  const key = channelKey(probe.quote.canonicalId, candidate.channel);
  const prior = acceptedByChannel.get(key) ?? null;
  const merged = acceptLiveQuote(prior, candidate);
  if (!merged.ok) return null;
  acceptedByChannel.set(key, merged.quote);
  mirrorRegularLiveIntoSnapshot(merged.quote);
  emit();
  return merged.quote;
}

/** Read the latest accepted quote for a symbol+channel (default regular_live). */
export function getAcceptedEquityLiveQuote(
  symbol: string,
  channel: LiveQuoteChannel = "regular_live",
): AcceptedLiveQuote | null {
  const raw = symbol.trim().toUpperCase();
  if (!raw) return null;
  for (const v of acceptedByChannel.values()) {
    if (v.channel !== channel) continue;
    if (v.symbol === raw) return v;
  }
  const fromSnap = findEquityLiveQuote(snapshot, raw);
  return fromSnap ? acceptedFromEquityLiveQuote(raw, fromSnap, { channel }) : null;
}

/** Test helper — drop accepted + snapshot state. */
export function clearEquityLiveQuotesStoreForTests() {
  snapshot = null;
  acceptedByChannel.clear();
  lastFetchedAtMs = 0;
  lastIncludedAtMs.clear();
  rotationEpoch = 0;
  includeIndexHubs = true;
  mergedSymbolsQuery = "";
  emit();
}

function anyHubConsumerActive(): boolean {
  for (const sub of subscriberState.values()) {
    if (sub.active && sub.priority === 3) return true;
  }
  return false;
}

function rebuildMergedSymbolsQuery(): string {
  const byPriority = new Map<number, string[]>();
  for (const sub of subscriberState.values()) {
    if (!sub.active || !sub.symbolsKey) continue;
    const bucket = byPriority.get(sub.priority) ?? [];
    for (const part of sub.symbolsKey.split(",")) {
      const s = part.trim().toUpperCase();
      if (!s) continue;
      bucket.push(s);
    }
    byPriority.set(sub.priority, bucket);
  }

  const tiers: EquityLiveQuoteRotationTier[] = [...byPriority.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([priority, symbols]) => ({ priority, symbols }));

  includeIndexHubs = anyHubConsumerActive();
  const maxExtras = equityLiveQuoteMaxExtrasSlots(includeIndexHubs);
  const selected = selectFairBatchExtras({
    tiers,
    lastIncludedAtMs,
    nowMs: Date.now(),
    maxExtras,
    rotationEpoch,
  });
  return selected.join(",");
}

function anyActiveSubscriber(): boolean {
  for (const sub of subscriberState.values()) {
    if (sub.active) return true;
  }
  return false;
}

function buildUrl(symbolsQuery: string): string {
  const params = new URLSearchParams();
  if (symbolsQuery) params.set("symbols", symbolsQuery);
  if (!includeIndexHubs) params.set("hubs", "0");
  const q = params.toString();
  return q ? `/api/equities/live-quotes?${q}` : "/api/equities/live-quotes";
}

function mergeBatchIntoStore(batch: Record<string, EquityLiveQuote>) {
  let changed = false;
  const nextSnap: Record<string, EquityLiveQuote> = { ...(snapshot ?? {}) };
  for (const [sym, q] of Object.entries(batch)) {
    const accepted = acceptedFromEquityLiveQuote(sym, q, { channel: "regular_live" });
    if (!accepted) continue;
    const key = channelKey(accepted.canonicalId, "regular_live");
    const prior = acceptedByChannel.get(key) ?? null;
    const decision = acceptLiveQuote(prior, {
      symbol: sym,
      assetClass: accepted.assetClass,
      channel: "regular_live",
      price: q.price,
      previousClose: q.previousClose,
      source: q.source,
      stale: q.stale,
      quotedAtSec: q.quotedAtSec,
      quotedAtInferred: q.quotedAtInferred === true,
      currency: accepted.currency,
    });
    if (!decision.ok) {
      // Keep prior in snapshot when batch print is older.
      const keep = prior ?? acceptedFromEquityLiveQuote(sym, nextSnap[sym] ?? q);
      if (keep) nextSnap[keep.symbol] = {
        price: keep.price,
        previousClose: keep.previousClose,
        source: keep.source,
        stale: keep.stale,
        quotedAtSec: keep.quotedAtSec,
        ...(keep.quotedAtInferred ? { quotedAtInferred: true as const } : {}),
      };
      continue;
    }
    acceptedByChannel.set(key, decision.quote);
    nextSnap[decision.quote.symbol] = {
      price: decision.quote.price,
      previousClose: decision.quote.previousClose,
      source: decision.quote.source,
      stale: decision.quote.stale,
      quotedAtSec: decision.quote.quotedAtSec,
      ...(decision.quote.quotedAtInferred ? { quotedAtInferred: true as const } : {}),
    };
    // Track inclusion for fair rotation — use wall clock, not quotedAtSec (data age ≠ attempt).
    lastIncludedAtMs.set(decision.quote.symbol, Date.now());
    changed = true;
  }
  if (changed || !snapshot) {
    snapshot = nextSnap;
    lastFetchedAtMs = Date.now();
    emit();
  }
}

function fetchNow(): Promise<void> {
  if (inflight) return inflight;
  if (typeof document !== "undefined" && document.hidden) {
    return Promise.resolve();
  }
  if (!anyActiveSubscriber()) return Promise.resolve();

  // Rebuild each poll so rotation advances even when subscriber sets are stable.
  mergedSymbolsQuery = rebuildMergedSymbolsQuery();
  rotationEpoch += 1;
  const url = buildUrl(mergedSymbolsQuery);
  inflight = fetch(url)
    .then(async (res) => {
      if (!res.ok) return;
      const payload = (await res.json()) as EquityLiveQuotesPayload;
      const next = equityLiveQuotesFromPayload(payload);
      if (Object.keys(next).length) {
        mergeBatchIntoStore(next);
      }
    })
    .catch(() => {})
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

function tick() {
  if (typeof document !== "undefined" && document.hidden) return;
  if (!anyActiveSubscriber()) return;
  if (Date.now() - lastFetchedAtMs < equityLiveQuotesPollMs()) return;
  void fetchNow();
}

function onVisibility() {
  if (document.hidden) return;
  // Immediate refresh when the user returns to an active page.
  lastFetchedAtMs = 0;
  void fetchNow();
}

function retain() {
  subscriberCount += 1;
  if (subscriberCount > 1) return;
  if (Date.now() - lastFetchedAtMs >= EQUITY_LIVE_QUOTES_POLL_MS) void fetchNow();
  timer = window.setInterval(tick, EQUITY_LIVE_QUOTES_POLL_MS);
  document.addEventListener("visibilitychange", onVisibility);
}

function release() {
  subscriberCount = Math.max(0, subscriberCount - 1);
  if (subscriberCount > 0) return;
  if (timer != null) window.clearInterval(timer);
  timer = null;
  document.removeEventListener("visibilitychange", onVisibility);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const getSnapshot = () => snapshot;
const getServerSnapshot = (): Snapshot => null;

/** Latest tip map for surfaces that need to skip stale overview marks (portfolio). */
export function getEquityLiveQuotesSnapshot(): Snapshot {
  return snapshot;
}

function normalizeSymbolsKey(symbols: readonly string[] | undefined): string {
  if (!symbols?.length) return "";
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of symbols) {
    const s = raw.trim().toUpperCase();
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  out.sort();
  return out.join(",");
}

/** True when `ref` intersects the viewport (section-level adaptive polling). */
export function useInViewport(ref: RefObject<Element | null>, enabled = true): boolean {
  const [inView, setInView] = useState(true);
  useEffect(() => {
    if (!enabled) return;
    const el = ref.current;
    // Without IntersectionObserver, keep the optimistic default (`true`).
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(
      (entries) => {
        const hit = entries.some((e) => e.isIntersecting);
        setInView(hit);
      },
      { root: null, rootMargin: "80px", threshold: 0.01 },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [ref, enabled]);
  return enabled ? inView : false;
}

/**
 * Shared tip poller for Markets / watchlist / portfolio.
 * - Merges per-subscriber symbol sets (no global overwrite)
 * - Pauses when tab hidden; keeps a slower overnight poll so cash-day % stays fresh
 * - Skips inactive (off-screen) subscribers
 * - Immediate fetch when the tab becomes visible again
 */
export function useEquityLiveQuotes(
  enabled = true,
  symbols?: readonly string[],
  opts?: {
    surfaceActive?: boolean;
    /** 0 active asset · 1 portfolio · 2 watchlist · 3 markets/screener (default). */
    priority?: EquityLiveQuoteSubscriberPriority;
  },
): Snapshot {
  const subscriberId = useId();
  const key = normalizeSymbolsKey(symbols);
  const surfaceActive = opts?.surfaceActive ?? true;
  const priority: EquityLiveQuoteSubscriberPriority = opts?.priority ?? 3;

  useEffect(() => {
    if (!enabled) {
      if (subscriberState.has(subscriberId)) {
        subscriberState.delete(subscriberId);
        mergedSymbolsQuery = rebuildMergedSymbolsQuery();
      }
      return;
    }
    const prevMerged = mergedSymbolsQuery;
    const prevActive = anyActiveSubscriber();
    subscriberState.set(subscriberId, { symbolsKey: key, active: surfaceActive, priority });
    mergedSymbolsQuery = rebuildMergedSymbolsQuery();
    retain();
    const becameActive = surfaceActive && !prevActive;
    if (mergedSymbolsQuery !== prevMerged || becameActive) {
      lastFetchedAtMs = 0;
      void fetchNow();
    }
    return () => {
      subscriberState.delete(subscriberId);
      mergedSymbolsQuery = rebuildMergedSymbolsQuery();
      release();
    };
  }, [enabled, key, subscriberId, surfaceActive, priority]);

  const quotes = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  return enabled ? quotes : null;
}

/**
 * Single-symbol selector over the shared equity tip store.
 * Registers the symbol with the batch poller and returns the latest accepted quote.
 */
export function useLiveEquityQuote(
  symbol: string | null | undefined,
  enabled = true,
  opts?: { surfaceActive?: boolean },
): EquityLiveQuote | null {
  const sym = symbol?.trim().toUpperCase() || "";
  const symbols = useMemo(() => (sym ? [sym] : []), [sym]);
  const quotes = useEquityLiveQuotes(enabled && Boolean(sym), symbols, {
    ...opts,
    priority: 0,
  });
  return useMemo(() => (sym ? findEquityLiveQuote(quotes, sym) : null), [quotes, sym]);
}
