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
  const { quotes, asOfSec } = await getEquityLiveQuotesBatch(extra);
  return NextResponse.json(equityLiveQuotesToPayload(quotes, asOfSec), {
    headers: { "Cache-Control": "public, max-age=0, s-maxage=15, stale-while-revalidate=30" },
  });
}
