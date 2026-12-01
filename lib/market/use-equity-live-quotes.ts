"use client";

import { useEffect, useSyncExternalStore } from "react";

import {
  equityLiveQuotesFromPayload,
  type EquityLiveQuote,
  type EquityLiveQuotesPayload,
} from "@/lib/market/equity-live-quotes-shared";

/** Align with tip TTL / crypto poll cadence. */
export const EQUITY_LIVE_QUOTES_POLL_MS = 15_000;

type Snapshot = Record<string, EquityLiveQuote> | null;

let snapshot: Snapshot = null;
let lastFetchedAtMs = 0;
let inflight: Promise<void> | null = null;
let timer: number | null = null;
let subscriberCount = 0;
let symbolsQuery = "";
const listeners = new Set<() => void>();

function emit() {
  for (const l of listeners) l();
}

function buildUrl(): string {
  if (!symbolsQuery) return "/api/equities/live-quotes";
  return `/api/equities/live-quotes?symbols=${encodeURIComponent(symbolsQuery)}`;
}

function fetchNow(): Promise<void> {
  if (inflight) return inflight;
  const url = buildUrl();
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
  void fetchNow();
}

function onVisibility() {
  if (!document.hidden && Date.now() - lastFetchedAtMs >= EQUITY_LIVE_QUOTES_POLL_MS) void fetchNow();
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

/**
 * Shared tip poller for Markets. Pass visible screener tickers so live updates
 * cover the current page (merged server-side with index cards / mega-cap seed).
 */
export function useEquityLiveQuotes(
  enabled = true,
  symbols?: readonly string[],
): Snapshot {
  const key = normalizeSymbolsKey(symbols);

  useEffect(() => {
    if (!enabled) return;
    const prev = symbolsQuery;
    symbolsQuery = key;
    retain();
    if (key !== prev) {
      lastFetchedAtMs = 0;
      void fetchNow();
    }
    return () => {
      release();
    };
  }, [enabled, key]);

  const quotes = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  return enabled ? quotes : null;
}
