import { isRatingDevHarnessEnabled, parseHarnessTier } from "@/lib/finsepa-rating/dev-harness";
import { handleRatingCoverageRequest, handleRatingRequest, ratingLoadOptions, type RatingHandlerDeps } from "@/lib/finsepa-rating/handler";
import { previewRequestDeps } from "@/lib/finsepa-rating/preview-requests.server";
import { isRatingCovered, loadRatingPayload, loadRatingPayloadWithHistory } from "@/lib/finsepa-rating/store.server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Ctx = { params: Promise<{ ticker: string }> };

/** Local-only harness: same handler + plan rule as the real route, with a simulated viewer tier. */
export async function GET(request: Request, { params }: Ctx) {
  if (!isRatingDevHarnessEnabled(request.headers.get("host"))) {
    return new Response("Not found", { status: 404 });
  }
  const { ticker } = await params;
  return handleRatingRequest(decodeURIComponent(ticker), harnessDeps(request), ratingLoadOptions(request.url));
}

/** Harness on-demand Preview request (same handler and Pro rule as the real route). */
export async function POST(request: Request, { params }: Ctx) {
  if (!isRatingDevHarnessEnabled(request.headers.get("host"))) {
    return new Response("Not found", { status: 404 });
  }
  const { ticker } = await params;
  return handleRatingCoverageRequest(decodeURIComponent(ticker), harnessDeps(request), request.headers);
}

function harnessDeps(request: Request): RatingHandlerDeps {
  const tier = parseHarnessTier(new URL(request.url).searchParams.get("tier"));
  return {
    resolveViewer: async () => (tier === "anon" ? null : { userId: "local-harness" }),
    resolveIsPro: async () => tier === "pro",
    isCovered: isRatingCovered,
    loadPayload: async (t, opts) => (opts.history ? loadRatingPayloadWithHistory(t) : loadRatingPayload(t)),
    previewRequests: previewRequestDeps(),
  };
}
