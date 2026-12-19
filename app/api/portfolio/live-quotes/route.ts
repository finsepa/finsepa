import { NextResponse } from "next/server";

import { CACHE_CONTROL_PRIVATE_NO_STORE } from "@/lib/data/cache-policy";
import { portfolioMarkToWire, type PortfolioMarkWire } from "@/lib/portfolio/portfolio-live-marks";
import { fetchPortfolioLiveMarksUsd } from "@/lib/portfolio/portfolio-live-quotes-server";
import { requireAuthUserFromRequest, AuthRequiredError } from "@/lib/watchlist/api-auth";

type Body = { symbols?: unknown };

export async function POST(request: Request) {
  try {
    await requireAuthUserFromRequest(request);

    let body: Body;
    try {
      body = (await request.json()) as Body;
    } catch {
      return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
    }

    const raw = Array.isArray(body.symbols) ? body.symbols.filter((s): s is string => typeof s === "string") : [];
    const symbols = [...new Set(raw.map((s) => s.trim().toUpperCase()).filter(Boolean))];

    const marks = await fetchPortfolioLiveMarksUsd(symbols);
    const prices: Record<string, number | null> = {};
    const markWire: Record<string, PortfolioMarkWire> = {};
    for (const [sym, m] of Object.entries(marks)) {
      prices[sym] = m?.price ?? null;
      if (m) markWire[sym] = portfolioMarkToWire(m);
    }

    return NextResponse.json(
      { prices, marks: markWire },
      { headers: { "Cache-Control": CACHE_CONTROL_PRIVATE_NO_STORE } },
    );
  } catch (e) {
    if (e instanceof AuthRequiredError) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const message = e instanceof Error ? e.message : "Server error";
    console.error("[portfolio live-quotes]", message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
