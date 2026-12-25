import { NextResponse } from "next/server";

import { CACHE_CONTROL_PRIVATE_NO_STORE } from "@/lib/data/cache-policy";
import { requireAuthUserFromRequest, AuthRequiredError } from "@/lib/watchlist/api-auth";
import {
  loadPublicListingBooks,
  PublicListingSourceUnavailableError,
  publicListingEtag,
  publicListingPayload,
  requestMatchesEtag,
} from "@/lib/portfolio/public-listing-live-source.server";

type RouteCtx = { params: Promise<{ listingId: string }> };

const NO_STORE = { "Cache-Control": CACHE_CONTROL_PRIVATE_NO_STORE };

/** Single community listing for `/portfolios/[listingId]`, read from the owner's current ledger.
 * 404 once the owner unpublishes, sets the portfolio Private, or deletes it; 503 when current
 * sharing cannot be verified (never a stored copy). `If-None-Match` with the last `ETag` → 304
 * when the ledger is unchanged (marks are not re-quoted).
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
    const { row, book } = entry;
    if (book.status === "revoked") {
      return NextResponse.json(
        { error: "Portfolio not found.", code: "LISTING_REVOKED" },
        { status: 404, headers: NO_STORE },
      );
    }
    if (book.status === "unavailable") throw new PublicListingSourceUnavailableError(book.reason);

    const etag = publicListingEtag(book.version);
    if (requestMatchesEtag(request, etag)) {
      return new NextResponse(null, { status: 304, headers: { ...NO_STORE, ETag: etag } });
    }

    const { holdings, ...payload } = await publicListingPayload(row, book, {
      includeSnapshotInMetrics: false,
    });
    return NextResponse.json(
      { ...payload, snapshot: { holdings, transactions: book.transactions } },
      { headers: { ...NO_STORE, ETag: etag } },
    );
  } catch (e) {
    if (e instanceof AuthRequiredError) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    if (e instanceof PublicListingSourceUnavailableError) {
      console.error("[portfolios/listings GET one]", e.message);
      return NextResponse.json(
        { error: "Portfolio temporarily unavailable.", code: "SOURCE_UNAVAILABLE" },
        { status: 503, headers: { ...NO_STORE, "Retry-After": "30" } },
      );
    }
    const message = e instanceof Error ? e.message : "Server error";
    return NextResponse.json({ error: message }, { status: 500, headers: NO_STORE });
  }
}
