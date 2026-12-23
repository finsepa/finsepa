import { getSubscriptionGateContext } from "@/lib/account/subscription-gate";
import { resolveAuthUserFromRequest } from "@/lib/auth/resolve-auth-user";
import {
  handleRatingCoverageRequest,
  handleRatingRequest,
  ratingLoadOptions,
  type RatingHandlerDeps,
  type RatingLoadOptions,
} from "@/lib/finsepa-rating/handler";
import { previewRequestDeps } from "@/lib/finsepa-rating/preview-requests.server";
import { ratingStorageMode } from "@/lib/finsepa-rating/object-store.server";
import { isRatingCoveredFromStorage, loadRatingPayloadFromStorage } from "@/lib/finsepa-rating/storage-jobs.server";
import { isRatingCovered, loadRatingPayload, loadRatingPayloadWithHistory } from "@/lib/finsepa-rating/store.server";
import { getSupabaseClientForRequest } from "@/lib/supabase/request-client";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Ctx = { params: Promise<{ ticker: string }> };

/**
 * Finsepa Rating for one stock. Auth: Bearer or cookie session. Plan gate (existing billing
 * entitlements) runs before any rating data is read: Free → GOOGL/META/MSFT only; Pro → all covered.
 * `?history=1` adds price-only sessions before the rating window (chart 10Y / All).
 */
export async function GET(request: Request, { params }: Ctx) {
  const routeTicker = await routeTickerParam(params);
  return handleRatingRequest(routeTicker, deps(request), ratingLoadOptions(request.url));
}

/** Pro on-demand request to generate a Preview rating for an uncovered listing (local scheduler only). */
export async function POST(request: Request, { params }: Ctx) {
  return handleRatingCoverageRequest(await routeTickerParam(params), deps(request), request.headers);
}

async function routeTickerParam(params: Ctx["params"]): Promise<string> {
  const { ticker } = await params;
  try {
    return decodeURIComponent(ticker);
  } catch {
    return ticker;
  }
}

function deps(request: Request): RatingHandlerDeps {
  return {
    resolveViewer: async () => {
      const user = await resolveAuthUserFromRequest(request);
      return user ? { userId: user.id } : null;
    },
    resolveIsPro: async (userId) => {
      const supabase = await getSupabaseClientForRequest(request);
      const gate = await getSubscriptionGateContext(supabase, userId);
      return gate.isPro;
    },
    // Production reads the private storage bucket (server-only); local dev reads the data dir.
    ...(ratingStorageMode() === "supabase"
      ? { isCovered: isRatingCoveredFromStorage, loadPayload: loadRatingPayloadFromStorage }
      : {
          isCovered: isRatingCovered,
          loadPayload: async (t: string, opts: RatingLoadOptions) => (opts.history ? loadRatingPayloadWithHistory(t) : loadRatingPayload(t)),
        }),
    previewRequests: previewRequestDeps(),
  };
}
