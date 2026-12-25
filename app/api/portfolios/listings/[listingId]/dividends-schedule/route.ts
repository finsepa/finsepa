import { NextResponse } from "next/server";

import { CACHE_CONTROL_PRIVATE_DIVIDENDS_SCHEDULE, CACHE_CONTROL_PRIVATE_NO_STORE } from "@/lib/data/cache-policy";
import { buildPortfolioDividendsSchedule } from "@/lib/portfolio/portfolio-dividends-schedule-server";
import {
  loadPublicListingBooks,
  PublicListingSourceUnavailableError,
} from "@/lib/portfolio/public-listing-live-source.server";
import { requireAuthUserFromRequest, AuthRequiredError } from "@/lib/watchlist/api-auth";

type RouteCtx = { params: Promise<{ listingId: string }> };

const NO_STORE = { "Cache-Control": CACHE_CONTROL_PRIVATE_NO_STORE };

/** Dividend schedule for the owner's current holdings (same book as the listing detail).
 * 404 when revoked, 503 when current sharing cannot be verified.
 * Auth: Bearer or cookie via `requireAuthUserFromRequest` (native iOS clients).
 */
export async function GET(request: Request, ctx: RouteCtx) {
  try {
    const { listingId } = await ctx.params;
    const id = listingId?.trim();
    if (!id) {
      return NextResponse.json({ error: "listingId is required." }, { status: 400 });
    }

    await requireAuthUserFromRequest(request);

    const [entry] = await loadPublicListingBooks({ id });
    if (!entry) {
      return NextResponse.json({ error: "Portfolio not found." }, { status: 404, headers: NO_STORE });
    }
    const { book } = entry;
    if (book.status === "revoked") {
      return NextResponse.json(
        { error: "Portfolio not found.", code: "LISTING_REVOKED" },
        { status: 404, headers: NO_STORE },
      );
    }
    if (book.status === "unavailable") throw new PublicListingSourceUnavailableError(book.reason);

    const payload = await buildPortfolioDividendsSchedule(
      book.holdings.map((h) => ({ symbol: h.symbol, shares: h.shares })),
    );

    return NextResponse.json(payload, {
      headers: { "Cache-Control": CACHE_CONTROL_PRIVATE_DIVIDENDS_SCHEDULE },
    });
  } catch (e) {
    if (e instanceof AuthRequiredError) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    if (e instanceof PublicListingSourceUnavailableError) {
      console.error("[portfolios/listings dividends-schedule]", e.message);
      return NextResponse.json(
        { error: "Portfolio temporarily unavailable.", code: "SOURCE_UNAVAILABLE" },
        { status: 503, headers: { ...NO_STORE, "Retry-After": "30" } },
      );
    }
    const message = e instanceof Error ? e.message : "Server error";
    console.error("[portfolios/listings dividends-schedule]", message);
    return NextResponse.json({ error: message }, { status: 500, headers: NO_STORE });
  }
}
