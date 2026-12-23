/**
 * Rating API request handling, independent of Next/Supabase so access rules are testable.
 * The plan gate runs before any rating data is read; non-full responses carry no rating data.
 */

import { decideRatingAccess, FREE_RATING_TICKERS } from "@/lib/finsepa-rating/access";
import { normalizeRatingTicker } from "@/lib/finsepa-rating/record";
import type { RatingFullPayload, RatingLockedPayload, RatingNotCoveredPayload } from "@/lib/finsepa-rating/types";

export const RATING_RESPONSE_HEADERS: Record<string, string> = {
  "Cache-Control": "private, no-store, max-age=0",
  Vary: "Cookie, Authorization",
  "X-Content-Type-Options": "nosniff",
};

export type RatingHandlerDeps = {
  resolveViewer: () => Promise<{ userId: string } | null>;
  resolveIsPro: (userId: string) => Promise<boolean>;
  isCovered: (ticker: string) => boolean | Promise<boolean>;
  loadPayload: (ticker: string, opts: RatingLoadOptions) => Promise<RatingFullPayload | null>;
  /** Present only where Preview generation runs (local dev scheduler). */
  previewRequests?: {
    status: (ticker: string) => "queued" | "unavailable" | null;
    enqueue: (ticker: string) => "queued" | "already_queued" | "daily_limit" | "queue_full";
  };
};

/** `history`: include price-only sessions before the rating window (Rating chart 10Y / All). */
export type RatingLoadOptions = { history: boolean };

/** Parses request options from the query string (`?history=1`). */
export function ratingLoadOptions(url: string): RatingLoadOptions {
  return { history: new URL(url, "http://local").searchParams.get("history") === "1" };
}

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...RATING_RESPONSE_HEADERS },
  });
}

const TICKER_RE = /^[A-Z0-9][A-Z0-9\-]{0,9}$/;

export async function handleRatingRequest(
  rawTicker: string,
  deps: RatingHandlerDeps,
  opts: RatingLoadOptions = { history: false },
): Promise<Response> {
  const viewer = await deps.resolveViewer();
  if (!viewer) return json({ error: "Unauthorized" }, 401);

  const ticker = normalizeRatingTicker(rawTicker);
  if (!TICKER_RE.test(ticker)) return json({ error: "Invalid ticker" }, 400);

  const covered = await deps.isCovered(ticker);
  const isPro = covered ? await deps.resolveIsPro(viewer.userId) : false;
  const access = decideRatingAccess({ signedIn: true, isPro, ticker, covered });
  const samples = [...FREE_RATING_TICKERS];

  if (access === "not_covered") {
    const body: RatingNotCoveredPayload = { access: "not_covered", ticker, samples };
    if (deps.previewRequests && (await deps.resolveIsPro(viewer.userId))) {
      body.request = { status: deps.previewRequests.status(ticker) ?? "available" };
    }
    return json(body, 200);
  }
  if (access === "locked") {
    const body: RatingLockedPayload = { access: "locked", ticker, samples };
    return json(body, 403);
  }

  const payload = await deps.loadPayload(ticker, opts);
  if (!payload) {
    const body: RatingNotCoveredPayload = { access: "not_covered", ticker, samples };
    return json(body, 200);
  }
  return json(payload, 200);
}

export type RatingRequestResponse = {
  ticker: string;
  status: "covered" | "queued" | "already_queued" | "daily_limit" | "queue_full";
};

/**
 * Pro-only on-demand Preview request for an uncovered US listing. Queues the ticker (bounded per
 * day); the local scheduler validates and generates it. No provider call happens here.
 */
export async function handleRatingCoverageRequest(
  rawTicker: string,
  deps: RatingHandlerDeps,
  headers?: Headers,
): Promise<Response> {
  if (headers && !isSameOriginRequest(headers)) return json({ error: "Forbidden" }, 403);
  const viewer = await deps.resolveViewer();
  if (!viewer) return json({ error: "Unauthorized" }, 401);
  const ticker = normalizeRatingTicker(rawTicker);
  if (!TICKER_RE.test(ticker)) return json({ error: "Invalid ticker" }, 400);
  if (!deps.previewRequests) return json({ error: "Requests unavailable" }, 404);
  if (!(await deps.resolveIsPro(viewer.userId))) return json({ error: "Pro required" }, 403);
  if (await deps.isCovered(ticker)) return json({ ticker, status: "covered" } satisfies RatingRequestResponse, 200);
  const status = deps.previewRequests.enqueue(ticker);
  const code = status === "queued" || status === "already_queued" ? 202 : 429;
  return json({ ticker, status } satisfies RatingRequestResponse, code);
}

/** Rejects cross-site state-changing requests (cookie sessions). */
export function isSameOriginRequest(headers: Headers): boolean {
  if (headers.get("sec-fetch-site") === "cross-site") return false;
  const origin = headers.get("origin");
  if (!origin) return true;
  try {
    return new URL(origin).host === (headers.get("x-forwarded-host") ?? headers.get("host"));
  } catch {
    return false;
  }
}
