/**
 * `GET /api/stocks/top-rated` request handling, independent of Next/Supabase so access is testable.
 * Same gate as the per-stock Rating API: signed-in only, plan resolved before any rating data is
 * read; Free viewers only ever receive their sample tickers, Pro viewers every covered stock.
 */

import { isFreeRatingTicker } from "@/lib/finsepa-rating/access";
import { RATING_RESPONSE_HEADERS } from "@/lib/finsepa-rating/handler";
import { selectTopRated, type TopRatedItem, type TopRatedSelectOptions, type TopRatedSummary } from "@/lib/finsepa-rating/top-rated";

export type TopRatedHandlerDeps = {
  resolveViewer: () => Promise<{ userId: string } | null>;
  resolveIsPro: (userId: string) => Promise<boolean>;
  /** One compact batch read: the summary plus coverage / latest-close lookups (no per-stock reads). */
  loadSummary: () => Promise<{ summary: TopRatedSummary | null } & Pick<TopRatedSelectOptions, "isCovered" | "latestClose">>;
};

export type TopRatedResponse = {
  access: "full" | "free";
  /** Latest close among the served scores; null when nothing qualifies. */
  asOf: string | null;
  items: TopRatedItem[];
};

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...RATING_RESPONSE_HEADERS },
  });
}

export async function handleTopRatedRequest(deps: TopRatedHandlerDeps): Promise<Response> {
  const viewer = await deps.resolveViewer();
  if (!viewer) return json({ error: "Unauthorized" }, 401);
  const isPro = await deps.resolveIsPro(viewer.userId);

  let loaded: Awaited<ReturnType<TopRatedHandlerDeps["loadSummary"]>>;
  try {
    loaded = await deps.loadSummary();
  } catch {
    return json({ error: "Top rated unavailable" }, 503);
  }
  const items = selectTopRated(loaded.summary, {
    isCovered: loaded.isCovered,
    latestClose: loaded.latestClose,
    allow: isPro ? undefined : isFreeRatingTicker,
  });
  const asOf = items.reduce<string | null>((m, it) => (m == null || it.asOf > m ? it.asOf : m), null);
  return json({ access: isPro ? "full" : "free", asOf, items } satisfies TopRatedResponse, 200);
}
