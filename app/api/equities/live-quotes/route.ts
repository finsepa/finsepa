import { NextResponse } from "next/server";

import {
  getEquityLiveQuotesBatch,
  parseEquityLiveQuoteSymbolsParam,
} from "@/lib/market/equity-live-quotes";
import { equityLiveQuotesToPayload } from "@/lib/market/equity-live-quotes-shared";

/**
 * Batched live tips for screener / mobile index cards (crypto-style).
 * Optional `?symbols=AAPL,MSFT` adds visible-row tips (still capped).
 * Short CDN TTL so many viewers share one upstream Yahoo/Massive pass.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const extra = parseEquityLiveQuoteSymbolsParam(url.searchParams.get("symbols"));
  // hubs=0 — markets chrome inactive; free hub slots for fair-rotated extras (Phase 2.6.2).
  const includeIndexHubs = url.searchParams.get("hubs") !== "0";
  const { quotes, asOfSec } = await getEquityLiveQuotesBatch(extra, { includeIndexHubs });
  return NextResponse.json(equityLiveQuotesToPayload(quotes, asOfSec), {
    headers: { "Cache-Control": "public, max-age=0, s-maxage=15, stale-while-revalidate=30" },
  });
}
