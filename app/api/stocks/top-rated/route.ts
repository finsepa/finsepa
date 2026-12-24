import { getSubscriptionGateContext } from "@/lib/account/subscription-gate";
import { resolveAuthUserFromRequest } from "@/lib/auth/resolve-auth-user";
import { handleTopRatedRequest } from "@/lib/finsepa-rating/top-rated-handler";
import { loadTopRatedSummaryForApi } from "@/lib/finsepa-rating/top-rated.server";
import { getSupabaseClientForRequest } from "@/lib/supabase/request-client";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Top rated stocks (Explore): up to 20 covered stocks by latest confirmed score, Strong Buy first,
 * then Buy. Auth: Bearer or cookie session; Free → sample tickers only, Pro → all covered.
 * Served from the compact `index/top-rated.json` summary — no per-stock reads, no provider calls.
 */
export async function GET(request: Request) {
  return handleTopRatedRequest({
    resolveViewer: async () => {
      const user = await resolveAuthUserFromRequest(request);
      return user ? { userId: user.id } : null;
    },
    resolveIsPro: async (userId) => {
      const supabase = await getSupabaseClientForRequest(request);
      const gate = await getSubscriptionGateContext(supabase, userId);
      return gate.isPro;
    },
    loadSummary: loadTopRatedSummaryForApi,
  });
}
