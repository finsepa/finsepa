"use client";

import { useEffect, useId, useState, useSyncExternalStore, type RefObject } from "react";

import {
  equityLiveQuotesFromPayload,
  type EquityLiveQuote,
  type EquityLiveQuotesPayload,
} from "@/lib/market/equity-live-quotes-shared";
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

type SubscriberState = {
  symbolsKey: string;
  /** False when the mounting surface is off-screen — still registered, but not polled. */
  active: boolean;
};

let snapshot: Snapshot = null;
let lastFetchedAtMs = 0;
let inflight: Promise<void> | null = null;
let timer: number | null = null;
let subscriberCount = 0;
const subscriberState = new Map<string, SubscriberState>();
let mergedSymbolsQuery = "";
const listeners = new Set<() => void>();

function emit() {
  for (const l of listeners) l();
}

function rebuildMergedSymbolsQuery(): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const sub of subscriberState.values()) {
    if (!sub.active || !sub.symbolsKey) continue;
    for (const part of sub.symbolsKey.split(",")) {
      const s = part.trim().toUpperCase();
      if (!s || seen.has(s)) continue;
      seen.add(s);
      out.push(s);
    }
  }
  out.sort();
  return out.join(",");
}

function anyActiveSubscriber(): boolean {
  for (const sub of subscriberState.values()) {
    if (sub.active) return true;
  }
  return false;
}

function buildUrl(symbolsQuery: string): string {
  if (!symbolsQuery) return "/api/equities/live-quotes";
  return `/api/equities/live-quotes?symbols=${encodeURIComponent(symbolsQuery)}`;
}

function fetchNow(): Promise<void> {
  if (inflight) return inflight;
  if (typeof document !== "undefined" && document.hidden) {
    return Promise.resolve();
  }
  if (!anyActiveSubscriber()) return Promise.resolve();

  const url = buildUrl(mergedSymbolsQuery);
  inflight = fetch(url)
    .then(async (res) => {
      if (!res.ok) return;
      const payload = (await res.json()) as EquityLiveQuotesPayload;
      const next = equityLiveQuotesFromPayload(payload);
      if (Object.keys(next).length) {
        snapshot = next;
        lastFetchedAtMs = Date.now();
        emit();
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
  opts?: { surfaceActive?: boolean },
): Snapshot {
  const subscriberId = useId();
  const key = normalizeSymbolsKey(symbols);
  const surfaceActive = opts?.surfaceActive ?? true;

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
    subscriberState.set(subscriberId, { symbolsKey: key, active: surfaceActive });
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
  }, [enabled, key, subscriberId, surfaceActive]);

  const quotes = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  return enabled ? quotes : null;
}
